import { tmpdir } from "node:os";
import {
  type ContentBlock,
  type InitializeResponse,
  type PromptResponse,
  RequestError,
  type SessionConfigOption,
  type SessionNotification,
} from "@agentclientprotocol/sdk/unstable";
import type {
  AgentAdapter,
  AgentSession,
  CreateAgentSessionPayload,
  DiscoverAgentCapabilitiesPayload,
  ForkProviderSessionPayload,
  SendAgentMessagePayload,
} from "@cocurdex/agent-core";
import { AgentSteeringUnavailableError } from "@cocurdex/agent-core";
import type {
  AgentDescriptor,
  AgentMcpServerRuntime,
  AgentNegotiatedCapabilities,
  AgentPermissionMode,
  AgentProviderSessionRecord,
  AgentRateLimitsRecord,
  AgentSessionMode,
  AgentToolCallRecord,
  MessageRecord,
  SessionRecord,
} from "@cocurdex/shared";
import { hashLogValue } from "@cocurdex/shared";
import { logAdapterDiagnostic } from "../diagnostics";
import {
  additionalWorkspaceRoots,
  logOutgoingPromptForDiagnostics,
  serializeProviderSessionState,
} from "../shared";
import {
  type AcpInjectedMcpServer,
  acpSessionMcpServers,
} from "../shared/injected-mcp";
import {
  createNativeSessionRecoveryError,
  requiresNativeSessionRecovery,
} from "../shared/session-recovery";
import type { AcpConnection, AcpConnectionFactory } from "./acp-connection";
import {
  AcpDetachedReplies,
  type AcpDetachedReplyProtocol,
} from "./acp-detached-replies";
import { requestAcpElicitation } from "./acp-elicitation";
import {
  createAcpConnectionLostError,
  createAcpSignInRequiredError,
  isAcpAuthRequiredError,
} from "./acp-errors";
import {
  type AcpContextUsage,
  AcpEventMapper,
  mapSessionConfigOptions,
} from "./acp-event-mapper";
import {
  buildAcpPrompt,
  mapNegotiatedCapabilities,
  mapPermissionDecision,
  rejectPermission,
} from "./acp-mappers";
import { canForkAcpSession, forkAcpProviderSession } from "./acp-session-fork";
import {
  type AcpSessionModelState,
  type AcpSessionSelectConfig,
  baselineAcpSpeedValue,
  readAcpModelConfigOptionId,
  readAcpSessionEffortConfig,
  readAcpSessionModelState,
  readAcpSessionSpeedConfig,
  resolveAcpModelId,
  resolveAcpReasoningEffort,
  toAcpReasoningEffort,
} from "./acp-session-model";
import {
  AcpSubagentBridge,
  type AcpSubagentProtocol,
} from "./acp-subagent-bridge";
import { createSdkAcpConnection } from "./sdk-acp-connection";

export type { AcpConnection, AcpConnectionFactory } from "./acp-connection";

export interface AcpAgentAdapterOptions {
  args: string[];
  authMethodPriority?: string[];
  command: string;
  env?: Record<string, string>;
  descriptor: AgentDescriptor;
  initializeMeta?: Record<string, unknown>;
  modelProviderId?: string;
  skipAuthenticate?: boolean;
  permissionModeNotification?: {
    method: string;
    buildParams(mode: AgentPermissionMode): Record<string, unknown> | null;
  };
  rateLimitsRequest?: {
    method: string;
    mapResponse(value: unknown): AgentRateLimitsRecord | null;
  };
  contextUsageRequest?: {
    method: string;
    buildParams(providerSessionId: string): Record<string, unknown>;
    mapResponse(value: unknown): AcpContextUsage | null;
  };
  contextFromUsageUpdates?: boolean;
  mcpServersRequest?: {
    method: string;
    buildParams(providerSessionId: string): Record<string, unknown>;
    mapResponse(value: unknown): AgentMcpServerRuntime[] | null;
    changeNotifications?: string[];
  };
  planApprovalRequest?: AcpPlanApprovalRequest;
  loadSessionMeta?: Record<string, unknown>;
  sessionMeta?(
    initialized: InitializeResponse,
  ): Record<string, unknown> | undefined;
  setModelMeta?(reasoningEffort: string): Record<string, unknown>;
  steeringRequest?: {
    method: string;
    buildParams(input: {
      messageId: string;
      prompt: ContentBlock[];
      providerSessionId: string;
    }): Record<string, unknown>;
  };
  /** True when another `session/prompt` joins the running turn instead of waiting for it. */
  steersWithPrompt?(initialized: InitializeResponse): boolean;
  subagentProtocol?: AcpSubagentProtocol;
  detachedReplies?: AcpDetachedReplyProtocol;
  normalizeToolCall?(toolCall: AgentToolCallRecord): AgentToolCallRecord;
  afterInitialize?(connection: AcpConnection): Promise<void>;
  cancelTimeoutMs?: number;
}

export interface AcpPlanApprovalRequest {
  method: string;
  parseParams(params: unknown): {
    toolCallId: string;
    planContent: string | null;
  };
  inlinePlanToolTitles: string[];
}

function readResumableProviderSessionId(payload: CreateAgentSessionPayload) {
  return payload.providerSession?.resumable === false
    ? undefined
    : payload.providerSession?.providerSessionId;
}

const MCP_CHANGE_DEBOUNCE_MS = 300;
const DEFAULT_CANCEL_TIMEOUT_MS = 15_000;

function settlesWithin(promise: Promise<unknown>, timeoutMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  return Promise.race([
    promise.then(
      () => true,
      () => true,
    ),
    timeout,
  ]).finally(() => clearTimeout(timer));
}

function buildAcpInitializeRequest(
  initializeMeta: Record<string, unknown> | undefined,
  { formElicitation = false }: { formElicitation?: boolean } = {},
) {
  return {
    protocolVersion: 1,
    clientCapabilities: {
      fs: {
        readTextFile: false,
        writeTextFile: false,
      },
      terminal: false,
      ...(formElicitation ? { elicitation: { form: {} } } : {}),
    },
    clientInfo: {
      name: "Cocurdex",
      title: "Cocurdex",
      version: "0.0.0",
    },
    _meta: initializeMeta,
  };
}

function acpAdditionalDirectories(
  payload: CreateAgentSessionPayload,
  initialized: InitializeResponse,
) {
  const supported =
    initialized.agentCapabilities?.sessionCapabilities?.additionalDirectories !=
    null;
  return supported
    ? additionalWorkspaceRoots(
        payload.workspaceRootPath,
        payload.workspaceRootPaths,
      )
    : [];
}

export class AcpAgentAdapter implements AgentAdapter {
  constructor(
    private readonly options: AcpAgentAdapterOptions,
    private readonly connectionFactory: AcpConnectionFactory = createSdkAcpConnection,
  ) {}

  getDescriptor() {
    return this.options.descriptor;
  }

  async discoverSessionModes(
    _payload: DiscoverAgentCapabilitiesPayload,
  ): Promise<AgentSessionMode[]> {
    const cwd = tmpdir();
    const connection = await this.connectionFactory({
      args: this.options.args,
      command: this.options.command,
      env: this.options.env,
      cwd,
      handlers: {
        onSessionUpdate() {},
        requestPermission: async (request) => rejectPermission(request),
      },
    });

    try {
      const response = await connection.initialize(
        buildAcpInitializeRequest(this.options.initializeMeta),
      );
      await this.maybeAuthenticate(connection, response.authMethods);
      const sessionMeta = this.options.sessionMeta?.(response);
      const session = await connection.newSession({
        cwd,
        mcpServers: [],
        ...(sessionMeta ? { _meta: sessionMeta } : {}),
      });
      return (session.modes?.availableModes ?? []).map((mode) => ({
        id: mode.id,
        name: mode.name,
        description: mode.description ?? null,
      }));
    } finally {
      await connection.close();
    }
  }

  async forkProviderSession(
    payload: ForkProviderSessionPayload,
  ): Promise<AgentProviderSessionRecord | null> {
    if (!canForkAcpSession(payload)) return null;
    const connection = await this.connectionFactory({
      args: this.options.args,
      command: this.options.command,
      env: this.options.env,
      cwd: payload.workspaceRootPath,
      handlers: {
        onSessionUpdate() {},
        requestPermission: async (request) => rejectPermission(request),
      },
    });
    try {
      const initialized = await connection.initialize(
        buildAcpInitializeRequest(this.options.initializeMeta),
      );
      await this.maybeAuthenticate(connection, initialized.authMethods);
      return await forkAcpProviderSession(
        payload,
        connection,
        initialized,
        this.options.sessionMeta?.(initialized),
      );
    } finally {
      await connection.close();
    }
  }

  createSession(
    payload: CreateAgentSessionPayload,
    onEvent: Parameters<AgentAdapter["createSession"]>[1],
  ): AgentSession {
    const childMappers = new Map<string, AcpEventMapper>();
    const completedChildReplays = new Set<string>();
    const childReplayAttempts = new Map<string, number>();
    const scheduledChildReplays = new Set<string>();
    let subagentBridge: AcpSubagentBridge | null = null;
    let replayLinkedSession: (providerSessionId: string) => void = () =>
      undefined;
    const mapper = new AcpEventMapper(
      payload.session.id,
      onEvent,
      undefined,
      payload.providerSession ? null : payload.session.title,
      (toolCall) => {
        const normalized =
          this.options.normalizeToolCall?.(toolCall) ?? toolCall;
        return subagentBridge
          ? subagentBridge.transform(normalized)
          : normalized;
      },
      payload.workspaceRootPath,
      { contextFromUsageUpdates: this.options.contextFromUsageUpdates },
    );
    let continuationStartedAt = 0;
    const detachedReplies = this.options.detachedReplies
      ? new AcpDetachedReplies(this.options.detachedReplies, {
          start() {
            continuationStartedAt = Date.now();
          },
          end(outcome) {
            mapper.complete(
              outcome === "cancelled" ? "cancelled" : "end_turn",
              Date.now() - continuationStartedAt,
            );
          },
        })
      : null;
    const createChildMapper = (session: SessionRecord) => {
      const existing = childMappers.get(session.id);
      if (existing) {
        return existing;
      }
      const childMapper = new AcpEventMapper(
        session.id,
        onEvent,
        undefined,
        null,
        undefined,
        payload.workspaceRootPath,
        {
          contextFromUsageUpdates: this.options.contextFromUsageUpdates,
        },
      );
      childMappers.set(session.id, childMapper);
      return childMapper;
    };
    if (this.options.subagentProtocol) {
      subagentBridge = new AcpSubagentBridge(
        payload.session,
        this.options.subagentProtocol,
        onEvent,
        (_providerSessionId, session, notifications) => {
          const childMapper = createChildMapper(session);
          for (const notification of notifications) {
            childMapper.handle(notification);
          }
        },
        (providerSessionId) => {
          const childSession =
            subagentBridge?.getChildSession(providerSessionId);
          if (childSession) {
            const childMapper = createChildMapper(childSession);
            if (childMapper.hasPendingTurn()) {
              completedChildReplays.add(providerSessionId);
              childMapper.complete("end_turn", 0);
              return;
            }
          }
          replayLinkedSession(providerSessionId);
        },
      );
    }
    let disposed = false;
    let mcpRefreshTimer: ReturnType<typeof setTimeout> | undefined;
    const planApprovalRequest = payload.requestPlanApproval
      ? this.options.planApprovalRequest
      : undefined;
    const requestPlanApproval = payload.requestPlanApproval;
    const mcpChangeNotificationMethods =
      this.options.mcpServersRequest?.changeNotifications ?? [];
    const buildInitializeRequest = () =>
      buildAcpInitializeRequest(this.options.initializeMeta, {
        formElicitation: payload.requestQuestion !== undefined,
      });
    let pendingInteractions = 0;
    const trackInteraction = async <T>(interaction: Promise<T>) => {
      pendingInteractions += 1;
      try {
        return await interaction;
      } finally {
        pendingInteractions -= 1;
      }
    };
    let suppressSessionUpdates = false;
    const mapperForProviderSession = (providerSessionId: string) => {
      const childSession = subagentBridge?.getChildSession(providerSessionId);
      return childSession ? createChildMapper(childSession) : mapper;
    };
    const routeSessionUpdate = (notification: SessionNotification) => {
      if (suppressSessionUpdates) {
        return;
      }
      const childSession = subagentBridge?.getChildSession(
        notification.sessionId,
      );
      if (childSession) {
        createChildMapper(childSession).handle(notification);
        return;
      }
      if (
        activeProviderSessionId &&
        notification.sessionId !== activeProviderSessionId &&
        subagentBridge
      ) {
        subagentBridge.buffer(notification);
        return;
      }
      detachedReplies?.observe(notification.update);
      mapper.handle(notification);
    };
    const connectionOptions: Parameters<AcpConnectionFactory>[0] = {
      args: this.options.args,
      command: this.options.command,
      env: this.options.env,
      cwd: payload.workspaceRootPath,
      extNotificationMethods: [
        ...(this.options.mcpServersRequest?.changeNotifications ?? []),
        ...(this.options.subagentProtocol?.notificationMethods ?? []),
      ],
      extRequestMethods: planApprovalRequest
        ? [planApprovalRequest.method]
        : [],
      handlers: {
        onSessionUpdate(notification) {
          routeSessionUpdate(notification);
        },
        onExtNotification(method, params) {
          subagentBridge?.handleNotification(method, params);
          const sessionNotification =
            subagentBridge?.mapSessionNotification(method, params) ?? null;
          if (sessionNotification) {
            routeSessionUpdate(sessionNotification);
          }
          const completion = subagentBridge?.readTurnCompletion(method, params);
          if (completion) {
            completedChildReplays.add(completion.providerSessionId);
            const childSession = subagentBridge?.getChildSession(
              completion.providerSessionId,
            );
            if (childSession && subagentBridge) {
              createChildMapper(childSession).complete(
                completion.stopReason,
                completion.durationMs,
              );
              subagentBridge.markChildIdle(completion.providerSessionId);
            }
          }
          if (mcpChangeNotificationMethods.includes(method)) {
            scheduleMcpRefresh();
          }
        },
        async requestPermission(request) {
          const startedToolCall = mapperForProviderSession(
            request.sessionId,
          ).getToolCall(request.toolCall.toolCallId);
          const kind =
            request.toolCall.kind ?? startedToolCall?.kind ?? "other";

          if (
            payload.session.writeMode === "read-only" &&
            ["delete", "edit", "move"].includes(kind)
          ) {
            return rejectPermission(request);
          }

          if (!payload.requestPermission) {
            return { outcome: { outcome: "cancelled" } };
          }

          const locations =
            request.toolCall.locations ?? startedToolCall?.locations;
          const permission = payload.requestPermission({
            id: request.toolCall.toolCallId,
            sessionId: payload.session.id,
            providerId: payload.session.agentType,
            kind,
            title:
              request.toolCall.title ??
              startedToolCall?.title ??
              request.toolCall.toolCallId,
            description: null,
            rawInput: request.toolCall.rawInput ?? startedToolCall?.rawInput,
            locations: locations?.map((location) => ({
              path: location.path,
              line: location.line,
            })),
            options: request.options.map((option) => ({
              id: option.optionId,
              kind: option.kind,
              label: option.name,
              labelSource: "provider" as const,
            })),
          });
          return mapPermissionDecision(
            request,
            await trackInteraction(permission),
          );
        },
        requestElicitation: (request) =>
          trackInteraction(requestAcpElicitation(payload, request)),
        async onExtRequest(method, params) {
          if (
            !planApprovalRequest ||
            !requestPlanApproval ||
            method !== planApprovalRequest.method
          ) {
            throw RequestError.methodNotFound(method);
          }
          const request = planApprovalRequest.parseParams(params);
          const planContent = request.planContent?.trim()
            ? request.planContent
            : null;
          const title = mapper.getToolCallTitle(request.toolCallId);
          const source =
            title && planApprovalRequest.inlinePlanToolTitles.includes(title)
              ? "inline"
              : "file-backed";
          const decision = await requestPlanApproval({
            id: request.toolCallId,
            sessionId: payload.session.id,
            providerId: payload.session.agentType,
            planContent,
            source,
          });

          return {
            outcome: decision.outcome,
            ...(decision.feedback ? { feedback: decision.feedback } : {}),
          };
        },
      },
    };
    const openConnection = (): Promise<AcpConnection> => {
      const opened = this.connectionFactory({
        ...connectionOptions,
        handlers: {
          ...connectionOptions.handlers,
          onClose() {
            if (disposed || connectionPromise !== opened) {
              return;
            }
            detachedReplies?.release("cancelled");
            logAdapterDiagnostic(
              "info",
              "[AcpAgentAdapter] agent connection lost",
              {
                agentId: payload.session.agentType,
                providerSessionId: activeProviderSessionId ?? null,
                sessionId: payload.session.id,
              },
            );
            connectionPromise = undefined;
            initialized = undefined;
          },
        },
      });
      return opened;
    };
    let connectionPromise: Promise<AcpConnection> | undefined =
      openConnection();
    replayLinkedSession = (providerSessionId) => {
      if (
        !this.options.subagentProtocol?.replayLinkedSession ||
        completedChildReplays.has(providerSessionId) ||
        scheduledChildReplays.has(providerSessionId)
      ) {
        return;
      }
      scheduledChildReplays.add(providerSessionId);
      const attempt = (childReplayAttempts.get(providerSessionId) ?? 0) + 1;
      childReplayAttempts.set(providerSessionId, attempt);
      void this.connectionFactory(connectionOptions)
        .then(async (connection) => {
          try {
            const response = await connection.initialize(
              buildInitializeRequest(),
            );
            await this.maybeAuthenticate(connection, response.authMethods);
            await connection.loadSession({
              sessionId: providerSessionId,
              cwd: payload.workspaceRootPath,
              mcpServers: await acpSessionMcpServers(
                payload,
                response.agentCapabilities?.mcpCapabilities,
              ),
            });
          } finally {
            await connection.close();
          }
        })
        .catch((error) => {
          logAdapterDiagnostic(
            "info",
            "[AcpAgentAdapter] child session replay failed",
            {
              agentId: payload.session.agentType,
              childSessionId: providerSessionId,
              error: error instanceof Error ? error.message : String(error),
              parentSessionId: payload.session.id,
            },
          );
          if (attempt < 2 && !completedChildReplays.has(providerSessionId)) {
            scheduledChildReplays.delete(providerSessionId);
            replayLinkedSession(providerSessionId);
          }
        });
    };
    let initialized:
      | Promise<{
          capabilities: AgentNegotiatedCapabilities;
          connection: AcpConnection;
          providerSessionId: string;
          steersWithPrompt: boolean;
        }>
      | undefined;
    let activeProviderSessionId: string | undefined;
    let activePrompt: Promise<PromptResponse> | null = null;
    let retiredPrompt: Promise<PromptResponse> | null = null;
    let modelState: AcpSessionModelState | null = null;
    let modelConfigOptionId: string | null = null;
    let effortConfig: AcpSessionSelectConfig | null = null;
    let speedConfig: AcpSessionSelectConfig | null = null;
    let appliedModelId: string | null = null;
    let appliedReasoningEffort: string | null = null;
    let appliedPermissionMode: AgentPermissionMode | null = null;
    const syncSessionAxes = (response: unknown) => {
      const configOptions =
        typeof response === "object" && response !== null
          ? (response as { configOptions?: SessionConfigOption[] })
              .configOptions
          : undefined;
      if (!Array.isArray(configOptions)) {
        return;
      }
      effortConfig = readAcpSessionEffortConfig(response);
      speedConfig = readAcpSessionSpeedConfig(response);
      mapper.initializeSessionState({ configOptions });
    };
    const permissionModeNotification = this.options.permissionModeNotification;
    const steeringRequest = this.options.steeringRequest;
    const rateLimitsRequest = this.options.rateLimitsRequest;
    const contextUsageRequest = this.options.contextUsageRequest;
    const mcpServersRequest = this.options.mcpServersRequest;
    const agentLabel = this.options.descriptor.label;
    const modelProviderId = this.options.modelProviderId;
    const setModelMeta = this.options.setModelMeta;
    const cancelTimeoutMs =
      this.options.cancelTimeoutMs ?? DEFAULT_CANCEL_TIMEOUT_MS;

    const mapTurnError = (
      error: unknown,
      turnConnection: Promise<AcpConnection> | undefined,
    ) => {
      if (isAcpAuthRequiredError(error)) {
        return createAcpSignInRequiredError(agentLabel, error);
      }
      if (turnConnection && connectionPromise !== turnConnection && !disposed) {
        return createAcpConnectionLostError(agentLabel, error);
      }
      return error;
    };

    const refreshRateLimits = async (connection: AcpConnection) => {
      if (!rateLimitsRequest || disposed) {
        return;
      }
      try {
        const rateLimits = rateLimitsRequest.mapResponse(
          await connection.extRequest(rateLimitsRequest.method, {}),
        );
        if (rateLimits && !disposed) {
          onEvent({
            type: "rate_limits.updated",
            sessionId: payload.session.id,
            rateLimits,
          });
        }
      } catch (error) {
        logAdapterDiagnostic(
          "debug",
          "[AcpAgentAdapter] rate limits unavailable",
          {
            agentId: payload.session.agentType,
            error: error instanceof Error ? error.message : String(error),
            method: rateLimitsRequest.method,
            sessionId: payload.session.id,
          },
        );
      }
    };

    const refreshMcpServers = async (
      connection: AcpConnection,
      providerSessionId: string,
    ) => {
      if (!mcpServersRequest || disposed) {
        return;
      }
      try {
        const mcpServers = mcpServersRequest.mapResponse(
          await connection.extRequest(
            mcpServersRequest.method,
            mcpServersRequest.buildParams(providerSessionId),
          ),
        );
        if (mcpServers && !disposed) {
          onEvent({
            type: "provider.runtime.updated",
            sessionId: payload.session.id,
            receivedAt: new Date().toISOString(),
            runtime: {
              providerId: payload.session.agentType,
              capabilities: [],
              cwd: payload.workspaceRootPath,
              mcpServers,
              model: appliedModelId ?? "",
              runtimeVersion: "",
              skills: [],
              tools: [],
            },
          });
        }
      } catch (error) {
        logAdapterDiagnostic(
          "debug",
          "[AcpAgentAdapter] MCP servers unavailable",
          {
            agentId: payload.session.agentType,
            error: error instanceof Error ? error.message : String(error),
            method: mcpServersRequest.method,
            providerSessionId,
            sessionId: payload.session.id,
          },
        );
      }
    };

    const scheduleMcpRefresh = () => {
      if (disposed || mcpRefreshTimer) {
        return;
      }
      mcpRefreshTimer = setTimeout(() => {
        mcpRefreshTimer = undefined;
        const providerSessionId = activeProviderSessionId;
        if (disposed || !providerSessionId) {
          return;
        }
        void connectionPromise
          ?.then((connection) =>
            refreshMcpServers(connection, providerSessionId),
          )
          .catch(() => {});
      }, MCP_CHANGE_DEBOUNCE_MS);
      mcpRefreshTimer.unref?.();
    };

    const refreshContextUsage = async (
      connection: AcpConnection,
      providerSessionId: string,
    ) => {
      if (!contextUsageRequest || disposed) {
        return;
      }
      try {
        const usage = contextUsageRequest.mapResponse(
          await connection.extRequest(
            contextUsageRequest.method,
            contextUsageRequest.buildParams(providerSessionId),
          ),
        );
        if (usage && !disposed) {
          mapper.applyContextUsage(usage);
        }
      } catch (error) {
        logAdapterDiagnostic(
          "debug",
          "[AcpAgentAdapter] context usage unavailable",
          {
            agentId: payload.session.agentType,
            error: error instanceof Error ? error.message : String(error),
            method: contextUsageRequest.method,
            providerSessionId,
            sessionId: payload.session.id,
          },
        );
      }
    };

    const ensureInitialized = async (
      history: SendAgentMessagePayload["history"],
    ) => {
      if (initialized) {
        return initialized;
      }

      const startup = (async () => {
        connectionPromise ??= openConnection();
        const connection = await connectionPromise;
        appliedPermissionMode = null;
        appliedReasoningEffort = null;
        const response = await connection.initialize(buildInitializeRequest());
        const capabilities = mapNegotiatedCapabilities(response);
        onEvent({
          type: "capabilities.updated",
          sessionId: payload.session.id,
          capabilities,
        });

        await this.maybeAuthenticate(connection, response.authMethods);
        if (this.options.afterInitialize) {
          await this.options.afterInitialize(connection);
        }

        const providerSession = await this.openProviderSession({
          capabilities,
          connection,
          providerSessionId:
            activeProviderSessionId ?? readResumableProviderSessionId(payload),
          mcpServers: await acpSessionMcpServers(
            payload,
            response.agentCapabilities?.mcpCapabilities,
          ),
          additionalDirectories: acpAdditionalDirectories(payload, response),
          sessionMeta: this.options.sessionMeta?.(response),
          history,
          payload,
          suppressUpdates(value) {
            suppressSessionUpdates = value;
          },
        });
        const { providerSessionId } = providerSession;
        let modes = providerSession.modes;
        const requestedModeId = payload.session.sessionModeId;
        if (
          requestedModeId &&
          modes &&
          modes.currentModeId !== requestedModeId &&
          modes.availableModes.some((mode) => mode.id === requestedModeId)
        ) {
          await connection.setSessionMode({
            sessionId: providerSessionId,
            modeId: requestedModeId,
          });
          modes = { ...modes, currentModeId: requestedModeId };
        }
        modelState = providerSession.modelState;
        modelConfigOptionId = readAcpModelConfigOptionId(providerSession);
        effortConfig = readAcpSessionEffortConfig(providerSession);
        speedConfig = readAcpSessionSpeedConfig(providerSession);
        appliedModelId = modelState?.currentModelId ?? null;
        const currentModel = modelState?.models.find(
          (model) => model.modelId === modelState?.currentModelId,
        );
        mapper.initializeSessionState({
          configOptions: providerSession.configOptions,
          modes,
          contextWindowSize: currentModel?.contextWindow ?? null,
        });
        if (providerSession.sessionAction !== "new") {
          void refreshContextUsage(connection, providerSessionId);
        }
        activeProviderSessionId = providerSessionId;
        payload.onProviderSessionUpdate?.({
          sessionId: payload.session.id,
          providerSessionId,
          providerStateJson: serializeProviderSessionState({
            adapter: "acp",
            protocol: "acp",
            protocolVersion: response.protocolVersion,
          }),
          providerVersion: response.agentInfo?.version ?? null,
          resumable: capabilities.resumeSession || capabilities.loadSession,
          updatedAt: new Date().toISOString(),
        });
        void refreshRateLimits(connection);
        void refreshMcpServers(connection, providerSessionId);
        return {
          capabilities,
          connection,
          providerSessionId,
          steersWithPrompt: this.options.steersWithPrompt?.(response) ?? false,
        };
      })();
      initialized = startup;
      try {
        return await startup;
      } catch (error) {
        if (initialized === startup) {
          initialized = undefined;
          const failedConnection = connectionPromise;
          connectionPromise = undefined;
          void failedConnection
            ?.then((connection) => connection.close())
            .catch(() => {});
        }
        throw error;
      }
    };

    return {
      async sendMessage(messagePayload: SendAgentMessagePayload) {
        const startedAt = Date.now();
        const userMessageId = messagePayload.messageId ?? crypto.randomUUID();
        const steering = messagePayload.delivery === "steer-active-run";
        if (!steering) {
          mapper.beginTurn(userMessageId);
        }
        let turnConnection: Promise<AcpConnection> | undefined;
        let prompt: Promise<PromptResponse> | undefined;
        try {
          const {
            capabilities,
            connection,
            providerSessionId,
            steersWithPrompt,
          } = await ensureInitialized(messagePayload.history);
          turnConnection = connectionPromise;
          if (steering) {
            if (!steeringRequest && !steersWithPrompt) {
              throw new AgentSteeringUnavailableError(
                `${agentLabel} does not support steering active turns`,
              );
            }
            const messageId = userMessageId;
            const prompt = await buildAcpPrompt(
              messagePayload.content,
              messagePayload.attachments ?? [],
              capabilities,
            );
            try {
              if (steeringRequest) {
                await connection.extRequest(
                  steeringRequest.method,
                  steeringRequest.buildParams({
                    messageId,
                    prompt,
                    providerSessionId,
                  }),
                );
              } else {
                if (!activePrompt || pendingInteractions > 0) {
                  throw new AgentSteeringUnavailableError(
                    `${agentLabel} cannot take a message right now`,
                  );
                }
                activePrompt = connection.prompt({
                  sessionId: providerSessionId,
                  prompt,
                });
                activePrompt.catch(() => undefined);
              }
            } catch (error) {
              if (error instanceof RequestError && error.code === -32601) {
                throw new AgentSteeringUnavailableError(
                  `${agentLabel} does not support steering active turns`,
                );
              }
              throw error;
            }
            mapper.beginTurn(messageId);
            return {
              id: messageId,
              sessionId: payload.session.id,
              role: "user",
              content: messagePayload.content.trim(),
              attachments: messagePayload.attachments ?? [],
              createdAt: new Date().toISOString(),
            } satisfies MessageRecord;
          }
          onEvent({
            type: "state.changed",
            sessionId: payload.session.id,
            status: "running",
          });
          const permissionMode =
            messagePayload.permissionMode ?? payload.session.permissionMode;
          if (
            permissionModeNotification &&
            permissionMode &&
            permissionMode !== appliedPermissionMode
          ) {
            const params =
              permissionModeNotification.buildParams(permissionMode);
            if (params) {
              await connection.extNotification(
                permissionModeNotification.method,
                params,
              );
              appliedPermissionMode = permissionMode;
            }
          }
          const providerSnapshot =
            messagePayload.providerSnapshot === undefined
              ? payload.session.providerSnapshot
              : messagePayload.providerSnapshot;
          const selectedModelId =
            providerSnapshot && providerSnapshot.providerId === modelProviderId
              ? resolveAcpModelId(modelState, providerSnapshot.modelId)
              : null;
          const currentModelId =
            selectedModelId ?? modelState?.currentModelId ?? null;
          const reasoningEffort = setModelMeta
            ? resolveAcpReasoningEffort(
                modelState,
                currentModelId,
                messagePayload.thinkingLevel,
              )
            : null;
          const requestedEffort =
            messagePayload.thinkingLevel &&
            messagePayload.thinkingLevel !== "default"
              ? toAcpReasoningEffort(messagePayload.thinkingLevel)
              : null;
          const serviceTier =
            providerSnapshot && providerSnapshot.providerId === modelProviderId
              ? (providerSnapshot.serviceTier ?? null)
              : null;
          const modelChanged =
            currentModelId !== null && currentModelId !== appliedModelId;
          const reasoningEffortChanged =
            reasoningEffort !== null &&
            reasoningEffort !== appliedReasoningEffort;
          if (currentModelId && (modelChanged || reasoningEffortChanged)) {
            if (modelConfigOptionId) {
              if (modelChanged) {
                const modelResponse = await connection.setSessionConfigOption({
                  sessionId: providerSessionId,
                  configId: modelConfigOptionId,
                  value: currentModelId,
                });
                syncSessionAxes(modelResponse);
              }
            } else {
              await connection.setSessionModel({
                sessionId: providerSessionId,
                modelId: currentModelId,
                ...(reasoningEffort && setModelMeta
                  ? { _meta: setModelMeta(reasoningEffort) }
                  : {}),
              });
            }
            appliedModelId = currentModelId;
            appliedReasoningEffort = reasoningEffort;
          }
          if (
            effortConfig &&
            requestedEffort &&
            requestedEffort !== effortConfig.currentValue &&
            effortConfig.options.some(
              (option) => option.value === requestedEffort,
            )
          ) {
            const effortResponse = await connection.setSessionConfigOption({
              sessionId: providerSessionId,
              configId: effortConfig.configId,
              value: requestedEffort,
            });
            syncSessionAxes(effortResponse);
          }
          if (speedConfig) {
            const targetSpeed =
              serviceTier ?? baselineAcpSpeedValue(speedConfig);
            if (
              targetSpeed &&
              targetSpeed !== speedConfig.currentValue &&
              speedConfig.options.some((option) => option.value === targetSpeed)
            ) {
              const speedResponse = await connection.setSessionConfigOption({
                sessionId: providerSessionId,
                configId: speedConfig.configId,
                value: targetSpeed,
              });
              syncSessionAxes(speedResponse);
            }
          }
          logOutgoingPromptForDiagnostics({
            agentId: payload.session.agentType,
            attachments: messagePayload.attachments ?? [],
            history: messagePayload.history,
            prompt: messagePayload.content,
            sessionId: payload.session.id,
          });
          const promptContent = await buildAcpPrompt(
            messagePayload.content,
            messagePayload.attachments ?? [],
            capabilities,
          );
          detachedReplies?.beginTurn();
          prompt = connection.prompt({
            sessionId: providerSessionId,
            prompt: promptContent,
          });
          activePrompt = prompt;
          let response = await prompt;
          while (activePrompt && activePrompt !== prompt) {
            prompt = activePrompt;
            response = await prompt;
          }
          activePrompt = null;
          const detachedOutcome =
            detachedReplies && response.stopReason === "end_turn"
              ? await detachedReplies.afterPrompt()
              : "settled";
          void refreshRateLimits(connection);
          void refreshMcpServers(connection, providerSessionId);
          const message = mapper.complete(
            detachedOutcome === "cancelled" ? "cancelled" : response.stopReason,
            Date.now() - startedAt,
            response,
          );
          onEvent({
            type: "state.changed",
            sessionId: payload.session.id,
            status: "idle",
          });
          return message;
        } catch (caught) {
          if (caught instanceof AgentSteeringUnavailableError) {
            throw caught;
          }
          const wasRetired =
            retiredPrompt !== null &&
            (prompt === retiredPrompt || activePrompt === retiredPrompt);
          if (prompt) {
            activePrompt = null;
          }
          if (wasRetired) {
            const message = mapper.complete(
              "cancelled",
              Date.now() - startedAt,
            );
            onEvent({
              type: "state.changed",
              sessionId: payload.session.id,
              status: "idle",
            });
            return message;
          }
          const error = mapTurnError(caught, turnConnection);
          const message =
            error instanceof Error ? error.message : "ACP prompt failed";
          onEvent({
            type: "error",
            sessionId: payload.session.id,
            message,
          });
          onEvent({
            type: "state.changed",
            sessionId: payload.session.id,
            status: "error",
          });
          throw error;
        }
      },
      getWorkspaceChangeCapabilities() {
        return {
          turnDiff: "tool-level" as const,
          fileRewind: "none" as const,
          coverage: "tool-call" as const,
          conversationRevert: false,
        };
      },
      async collectNativeWorkspaceChanges() {
        return mapper.collectNativeEvidence();
      },
      async setMode(modeId: string) {
        const { connection, providerSessionId } = await ensureInitialized([]);
        await connection.setSessionMode({
          sessionId: providerSessionId,
          modeId,
        });
        onEvent({
          type: "session.mode.updated",
          sessionId: payload.session.id,
          currentModeId: modeId,
        });
      },
      async setConfigOption(configId: string, value: boolean | string) {
        const { connection, providerSessionId } = await ensureInitialized([]);
        const request =
          typeof value === "boolean"
            ? {
                sessionId: providerSessionId,
                configId,
                type: "boolean" as const,
                value,
              }
            : {
                sessionId: providerSessionId,
                configId,
                value,
              };
        const response = await connection.setSessionConfigOption(request);
        mapper.initializeSessionState({
          configOptions: response.configOptions,
        });
        return mapSessionConfigOptions(response.configOptions);
      },
      async stop() {
        const providerSessionId = activeProviderSessionId;
        if (!providerSessionId) {
          return;
        }
        try {
          const connection = await connectionPromise;
          await connection?.cancel({
            sessionId: providerSessionId,
            _meta: { cancelTrigger: "client_stop" },
          });
        } catch {}
        detachedReplies?.release("cancelled");
        const prompt = activePrompt;
        if (!prompt || (await settlesWithin(prompt, cancelTimeoutMs))) {
          return;
        }
        logAdapterDiagnostic(
          "info",
          "[AcpAgentAdapter] agent ignored cancel; stopping its process",
          {
            agentId: payload.session.agentType,
            providerSessionId,
            sessionId: payload.session.id,
          },
        );
        retiredPrompt = prompt;
        const stuckConnection = connectionPromise;
        connectionPromise = undefined;
        initialized = undefined;
        void stuckConnection
          ?.then((connection) => connection.close())
          .catch(() => {});
      },
      async dispose() {
        disposed = true;
        clearTimeout(mcpRefreshTimer);
        detachedReplies?.release("cancelled");
        const connection = connectionPromise;
        try {
          await connection?.then((value) => value.close());
        } catch {}
      },
    };
  }

  private selectAuthMethod(available: string[]) {
    for (const method of this.options.authMethodPriority ?? []) {
      if (available.includes(method)) {
        return method;
      }
    }
    return available[0];
  }

  private async maybeAuthenticate(
    connection: AcpConnection,
    authMethods: { id: string }[] | undefined,
  ) {
    if (this.options.skipAuthenticate) {
      return;
    }
    const authMethod = this.selectAuthMethod(
      authMethods?.map((method) => method.id) ?? [],
    );
    if (authMethod) {
      await connection.authenticate({ methodId: authMethod });
    }
  }

  private async openProviderSession({
    capabilities,
    connection,
    providerSessionId,
    mcpServers,
    additionalDirectories,
    sessionMeta,
    history,
    payload,
    suppressUpdates,
  }: {
    capabilities: AgentNegotiatedCapabilities;
    connection: AcpConnection;
    providerSessionId: string | null | undefined;
    mcpServers: AcpInjectedMcpServer[];
    additionalDirectories: string[];
    sessionMeta: Record<string, unknown> | undefined;
    history: SendAgentMessagePayload["history"];
    payload: CreateAgentSessionPayload;
    suppressUpdates(value: boolean): void;
  }) {
    if (providerSessionId && capabilities.resumeSession) {
      try {
        const response = await connection.resumeSession({
          sessionId: providerSessionId,
          cwd: payload.workspaceRootPath,
          mcpServers,
          ...(additionalDirectories.length > 0
            ? { additionalDirectories }
            : {}),
          ...(sessionMeta ? { _meta: sessionMeta } : {}),
        });
        logAdapterDiagnostic("info", "[AcpAgentAdapter] session opened", {
          agentId: payload.session.agentType,
          providerSessionId,
          sessionAction: "resume",
          sessionId: payload.session.id,
          workspaceHash: hashLogValue(payload.workspaceRootPath),
        });
        return {
          providerSessionId,
          sessionAction: "resume" as const,
          modes: response.modes,
          configOptions: response.configOptions,
          modelState: readAcpSessionModelState(response),
        };
      } catch (error) {
        logAdapterDiagnostic(
          "info",
          "[AcpAgentAdapter] session resume failed",
          {
            agentId: payload.session.agentType,
            error: error instanceof Error ? error.message : String(error),
            providerSessionId,
            sessionId: payload.session.id,
            workspaceHash: hashLogValue(payload.workspaceRootPath),
          },
        );
        if (!capabilities.loadSession) {
          throw createNativeSessionRecoveryError(this.options.descriptor.label);
        }
      }
    }

    if (providerSessionId && capabilities.loadSession) {
      suppressUpdates(true);
      const loadMeta = {
        ...this.options.loadSessionMeta,
        ...sessionMeta,
      };
      try {
        const response = await connection.loadSession({
          sessionId: providerSessionId,
          cwd: payload.workspaceRootPath,
          mcpServers,
          ...(additionalDirectories.length > 0
            ? { additionalDirectories }
            : {}),
          ...(Object.keys(loadMeta).length > 0 ? { _meta: loadMeta } : {}),
        });
        logAdapterDiagnostic("info", "[AcpAgentAdapter] session opened", {
          agentId: payload.session.agentType,
          providerSessionId,
          sessionAction: "load",
          sessionId: payload.session.id,
          workspaceHash: hashLogValue(payload.workspaceRootPath),
        });
        return {
          providerSessionId,
          sessionAction: "load" as const,
          modes: response.modes,
          configOptions: response.configOptions,
          modelState: readAcpSessionModelState(response),
        };
      } catch (error) {
        logAdapterDiagnostic("info", "[AcpAgentAdapter] session load failed", {
          agentId: payload.session.agentType,
          error: error instanceof Error ? error.message : String(error),
          providerSessionId,
          sessionId: payload.session.id,
          workspaceHash: hashLogValue(payload.workspaceRootPath),
        });
        throw createNativeSessionRecoveryError(this.options.descriptor.label);
      } finally {
        suppressUpdates(false);
      }
    }

    if (providerSessionId || requiresNativeSessionRecovery(history)) {
      logAdapterDiagnostic(
        "info",
        "[AcpAgentAdapter] session recovery blocked",
        {
          agentId: payload.session.agentType,
          historyMessageCount: history.length,
          providerSessionId: providerSessionId ?? null,
          sessionId: payload.session.id,
          workspaceHash: hashLogValue(payload.workspaceRootPath),
        },
      );
      throw createNativeSessionRecoveryError(this.options.descriptor.label);
    }

    const response = await connection.newSession({
      cwd: payload.workspaceRootPath,
      mcpServers,
      ...(additionalDirectories.length > 0 ? { additionalDirectories } : {}),
      ...(sessionMeta ? { _meta: sessionMeta } : {}),
    });
    logAdapterDiagnostic("info", "[AcpAgentAdapter] session opened", {
      agentId: payload.session.agentType,
      providerSessionId: response.sessionId,
      sessionAction: "new",
      sessionId: payload.session.id,
      workspaceHash: hashLogValue(payload.workspaceRootPath),
    });
    return {
      providerSessionId: response.sessionId,
      sessionAction: "new" as const,
      modes: response.modes,
      configOptions: response.configOptions,
      modelState: readAcpSessionModelState(response),
    };
  }
}
