import { createAgentAdapter } from "@cocurdex/agent-adapters";
import type {
  AgentAdapter,
  AgentContextHandoff,
  AgentRunPolicy,
  AgentSession,
  RuntimeProviderConfig,
  SendAgentMessagePayload,
} from "@cocurdex/agent-core";
import {
  type AgentEvent,
  type AgentId,
  type AgentMcpServer,
  type AgentPermissionRequestPayload,
  type AgentPermissionResolution,
  type AgentPlanApprovalDecision,
  type AgentPlanApprovalRequestPayload,
  type AgentPlanUpdatedEvent,
  type AgentProviderSessionRecord,
  type AgentQuestionRequestPayload,
  type AgentSessionConfigOption,
  type AgentSlashCommand,
  type AgentUsageRecord,
  errorKindForLog,
  hashLogValue,
  hostForLog,
  type MessageAttachment,
  type MessageRecord,
  mergeUsageRecords,
  ReasonError,
  type SessionRecord,
  withPromptContext,
  workspacePathsEqual,
} from "@cocurdex/shared";
import type { AgentToolSessionBinding } from "./agent-tools";
import { logDaemonDiagnostic } from "./diagnostics";
import { createEventBroadcastCoalescer } from "./event-broadcast-coalescer";
import { PendingInteractionManager } from "./pending-interactions";
import {
  type ReclaimCandidate,
  RuntimeReclaimer,
  type RuntimeReclaimerDependencies,
} from "./runtime-reclaim";
import type {
  SessionExecutionContext,
  SessionRuntimeMessage,
} from "./session-control";

export interface RuntimePersistence {
  providerSession: AgentProviderSessionRecord | null;
  providerConfig?: RuntimeProviderConfig | null;
  onProviderSessionUpdate(
    providerSession: AgentProviderSessionRecord | null,
  ): void;
}

interface SessionRuntime {
  session: SessionRecord;
  workspaceRootPath: string;
  workspaceRootPaths: string[];
  runtime: AgentSession;
  injectsContextHandoff: boolean;
  external: boolean;
  lastActiveAt: number;
}

function deliverContextHandoff(
  content: string,
  handoff: AgentContextHandoff | undefined,
  injects: boolean,
) {
  if (!handoff) return { content };
  if (injects) return { content, contextHandoff: handoff };
  return { content: withPromptContext(handoff.text, content) };
}

export interface AgentToolsProvider {
  bind(session: SessionRecord): AgentToolSessionBinding | null;
  revoke(sessionId: string): void;
}

export interface AgentEventContext {
  runId: string | null;
}

type AgentEventPersistenceHandler = (
  event: AgentEvent,
  context: AgentEventContext,
) => Promise<AgentEvent> | AgentEvent;

interface AgentRuntimeManagerOptions {
  broadcastAgentEvent(event: AgentEvent): void;
  activeRunId?(sessionId: string): string | null;
  onProviderEvent?(event: AgentEvent): void;
  createAdapter?: (agentType: AgentId) => AgentAdapter;
  userDataPath?: string;
  agentTools?: AgentToolsProvider;
  resolveMcpServers?(agentId: AgentId): Promise<AgentMcpServer[]>;
  reclaim?: Pick<RuntimeReclaimerDependencies, "policy" | "intervalMs" | "now">;
  /** The session as the agent runs it, such as with its permission mode capped by workspace trust. */
  effectiveSession?(session: SessionRecord): SessionRecord;
  isWorkspaceTrusted?(workspaceId: string): boolean;
  personaIdForSession?(session: SessionRecord): string | null;
}

type TurnTracker = {
  cancelled: boolean;
  completionEmitted: boolean;
  messageId: string | null;
  promptMessageId: string | null;
  usage: AgentUsageRecord | null;
};

function anchorTurnCompletion(
  event: AgentEvent,
  tracker: TurnTracker,
): AgentEvent {
  if (event.type !== "turn.completed") {
    return event;
  }
  return {
    ...event,
    messageId: tracker.messageId ?? tracker.promptMessageId ?? event.messageId,
  };
}

export class AgentRuntimeManager {
  private readonly activeTurnTrackers = new Map<string, TurnTracker>();
  private readonly cancelledTurnTrackers = new Map<string, TurnTracker>();
  private readonly broadcastCoalescer;
  private readonly createAdapter;
  private readonly effectiveSession: (session: SessionRecord) => SessionRecord;
  private readonly isWorkspaceTrusted: (workspaceId: string) => boolean;
  private readonly personaIdForSession: (
    session: SessionRecord,
  ) => string | null;
  private readonly interactions = new PendingInteractionManager((event) =>
    this.emitAgentEvent(event),
  );
  private readonly sessionRuntimes = new Map<string, SessionRuntime>();
  private readonly sessionPlans = new Map<
    string,
    AgentPlanUpdatedEvent["plan"]
  >();
  private persistAgentEventHandler: AgentEventPersistenceHandler | null = null;
  private readonly activeRunId: (sessionId: string) => string | null;
  private readonly onProviderEvent: (event: AgentEvent) => void;
  private persistQueue: Promise<void> = Promise.resolve();

  private readonly userDataPath?: string;
  private readonly agentTools: AgentToolsProvider | null;
  private readonly resolveMcpServers:
    | ((agentId: AgentId) => Promise<AgentMcpServer[]>)
    | null;
  private readonly reclaimer: RuntimeReclaimer | null;
  private readonly now: () => number;

  get liveSessionCount() {
    return this.sessionRuntimes.size;
  }

  constructor(options: AgentRuntimeManagerOptions) {
    this.broadcastCoalescer = createEventBroadcastCoalescer(
      options.broadcastAgentEvent,
    );
    this.createAdapter = options.createAdapter ?? createAgentAdapter;
    this.effectiveSession = options.effectiveSession ?? ((session) => session);
    this.isWorkspaceTrusted = options.isWorkspaceTrusted ?? (() => true);
    this.personaIdForSession = options.personaIdForSession ?? (() => null);
    this.userDataPath = options.userDataPath;
    this.agentTools = options.agentTools ?? null;
    this.resolveMcpServers = options.resolveMcpServers ?? null;
    this.activeRunId = options.activeRunId ?? (() => null);
    this.onProviderEvent = options.onProviderEvent ?? (() => undefined);
    this.now = options.reclaim?.now ?? Date.now;
    this.reclaimer = options.reclaim
      ? new RuntimeReclaimer({
          ...options.reclaim,
          candidates: () => this.reclaimCandidates(),
          isBusy: (sessionId) =>
            !this.sessionRuntimes.has(sessionId) ||
            this.hasPendingSessionWork(sessionId),
          reclaim: (sessionId) => this.disposeSessionRuntime(sessionId),
          onFailed: (sessionId, error) =>
            logDaemonDiagnostic("warn", "runtime.reclaimFailed", {
              error,
              sessionId,
            }),
        })
      : null;
    this.reclaimer?.start();
  }

  reclaimIdleRuntimes() {
    return this.reclaimer?.sweep() ?? Promise.resolve();
  }

  private reclaimCandidates(): ReclaimCandidate[] {
    return [...this.sessionRuntimes.entries()].map(([sessionId, entry]) => ({
      sessionId,
      lastActiveAt: entry.lastActiveAt,
      busy: this.hasPendingSessionWork(sessionId),
      external: entry.external,
    }));
  }

  private hasPendingSessionWork(sessionId: string) {
    return (
      this.activeTurnTrackers.has(sessionId) ||
      this.interactions.hasForSession(sessionId)
    );
  }

  private touchSessionRuntime(sessionId: string) {
    const entry = this.sessionRuntimes.get(sessionId);
    if (entry) entry.lastActiveAt = this.now();
  }

  private mcpServersFor(agentId: AgentId) {
    const resolve = this.resolveMcpServers;
    return resolve ? () => resolve(agentId) : undefined;
  }

  configureAgentEventPersistence(handler: AgentEventPersistenceHandler) {
    this.persistAgentEventHandler = handler;
  }

  liveSessionIdsForAgent(agentId: AgentId) {
    return [...this.sessionRuntimes.entries()].flatMap(([sessionId, entry]) =>
      entry.session.agentType === agentId ? [sessionId] : [],
    );
  }

  getAgentSession(sessionId: string) {
    return this.sessionRuntimes.get(sessionId)?.runtime ?? null;
  }

  emitAgentEvent(sourceEvent: AgentEvent) {
    const tracker =
      this.activeTurnTrackers.get(sourceEvent.sessionId) ??
      this.cancelledTurnTrackers.get(sourceEvent.sessionId);
    const event = tracker
      ? anchorTurnCompletion(sourceEvent, tracker)
      : sourceEvent;
    if (
      tracker &&
      event.type === "usage.updated" &&
      event.attribution !== "session-only"
    ) {
      tracker.usage = this.addUsageRecords(tracker.usage, event.usage);
    }
    if (
      tracker &&
      event.type === "message.completed" &&
      event.message.role === "assistant"
    ) {
      tracker.messageId = event.message.id;
    }
    if (tracker && event.type === "turn.completed") {
      tracker.completionEmitted = true;
    }
    if (event.type === "plan.updated") {
      this.sessionPlans.set(event.sessionId, event.plan);
    }

    const handler = this.persistAgentEventHandler;
    if (!handler) {
      this.broadcastCoalescer.push(event);
      return;
    }

    const context: AgentEventContext = {
      runId: this.activeRunId(event.sessionId),
    };
    const persistence = this.persistQueue.then(() => handler(event, context));
    this.persistQueue = persistence.then(
      () => undefined,
      (error) => {
        logDaemonDiagnostic("error", "runtime.eventPersistFailed", {
          error,
          eventType: event.type,
          sessionId: event.sessionId,
        });
      },
    );
    void persistence.then(
      (persisted) => this.broadcastCoalescer.push(persisted),
      () => undefined,
    );
  }

  withEventPersistence<T>(read: () => Promise<T>): Promise<T> {
    const job = this.persistQueue.then(
      () => {
        this.broadcastCoalescer.flush();
        return read();
      },
      () => {
        this.broadcastCoalescer.flush();
        return read();
      },
    );
    this.persistQueue = job.then(
      () => undefined,
      () => undefined,
    );
    return job;
  }

  getSessionPlan(sessionId: string) {
    return this.sessionPlans.get(sessionId) ?? null;
  }

  clearSessionPlan(sessionId: string) {
    this.sessionPlans.delete(sessionId);
  }

  getPendingInteractions() {
    return this.interactions.getAll();
  }

  getSessionInteractions(sessionId: string) {
    return this.interactions.getForSession(sessionId);
  }

  requestAgentPermission(
    request: AgentPermissionRequestPayload,
  ): Promise<AgentPermissionResolution> {
    return this.interactions.requestPermission(request);
  }

  resolveAgentPermission(requestId: string, optionId: string) {
    return this.interactions.resolvePermission(requestId, optionId);
  }

  requestAgentPlanApproval(
    request: AgentPlanApprovalRequestPayload,
  ): Promise<AgentPlanApprovalDecision> {
    return this.interactions.requestPlanApproval(request);
  }

  resolveAgentPlanApproval(
    approvalId: string,
    decision: AgentPlanApprovalDecision,
  ) {
    return this.interactions.resolvePlanApproval(approvalId, decision);
  }

  requestAgentQuestion(
    request: AgentQuestionRequestPayload,
  ): Promise<string | null> {
    return this.interactions.requestQuestion(request);
  }

  resolveAgentQuestion(questionId: string, answer: string) {
    return this.interactions.resolveQuestion(questionId, answer);
  }

  async forkProviderSession(
    agentType: AgentId,
    payload: {
      source: AgentProviderSessionRecord;
      targetSessionId: string;
      workspaceRootPath: string;
      userTurnCount: number | null;
    },
  ): Promise<AgentProviderSessionRecord | null> {
    const adapter = this.createAdapter(agentType);
    if (!adapter.forkProviderSession) return null;
    return adapter.forkProviderSession({
      ...payload,
      userDataPath: this.userDataPath,
    });
  }

  async listSessionSlashCommands(
    agentType: AgentId,
    workspaceRootPath: string,
  ): Promise<AgentSlashCommand[]> {
    const adapter = this.createAdapter(agentType);
    if (!adapter.listSlashCommands) {
      return [];
    }

    return adapter.listSlashCommands({
      workspaceRootPath,
      userDataPath: this.userDataPath,
    });
  }

  async setSessionRuntimeMode(sessionId: string, modeId: string) {
    const sessionRuntime = this.sessionRuntimes.get(sessionId);
    if (!sessionRuntime?.runtime.setMode) {
      throw new Error(`Session ${sessionId} does not support runtime modes`);
    }

    await sessionRuntime.runtime.setMode(modeId);
  }

  async setSessionTitle(sessionId: string, title: string) {
    const sessionRuntime = this.sessionRuntimes.get(sessionId);
    if (!sessionRuntime) {
      return;
    }

    sessionRuntime.session = { ...sessionRuntime.session, title };
    await sessionRuntime.runtime.setTitle?.(title);
  }

  async generateSessionTitle(
    sessionId: string,
    message: string,
  ): Promise<string | null | undefined> {
    const runtime = this.sessionRuntimes.get(sessionId)?.runtime;
    if (!runtime?.generateTitle) return undefined;
    return runtime.generateTitle(message);
  }

  async setSessionRuntimeConfigOption(
    sessionId: string,
    configId: string,
    value: boolean | string,
  ): Promise<AgentSessionConfigOption[]> {
    const sessionRuntime = this.sessionRuntimes.get(sessionId);
    if (!sessionRuntime?.runtime.setConfigOption) {
      throw new Error(
        `Session ${sessionId} does not support runtime configuration`,
      );
    }

    return sessionRuntime.runtime.setConfigOption(configId, value);
  }

  createSessionRuntime(
    payload: SessionExecutionContext,
    persistence: RuntimePersistence,
  ): SessionRuntime {
    const existingRuntime = this.sessionRuntimes.get(payload.session.id);
    const workspaceRootPaths = payload.workspaceRootPaths ?? [
      payload.workspaceRootPath,
    ];
    const runtimeReusable =
      existingRuntime &&
      existingRuntime.session.agentType === payload.session.agentType &&
      workspacePathsEqual(
        existingRuntime.workspaceRootPath,
        payload.workspaceRootPath,
      ) &&
      existingRuntime.workspaceRootPaths.length === workspaceRootPaths.length &&
      existingRuntime.workspaceRootPaths.every((rootPath, index) =>
        workspacePathsEqual(rootPath, workspaceRootPaths[index] ?? ""),
      );

    if (existingRuntime && runtimeReusable) {
      const updated: SessionRuntime = {
        ...existingRuntime,
        session: { ...existingRuntime.session, ...payload.session },
        lastActiveAt: this.now(),
      };
      this.sessionRuntimes.set(payload.session.id, updated);
      return updated;
    }

    if (existingRuntime) {
      this.sessionRuntimes.delete(payload.session.id);
      this.interactions.clearForSession(payload.session.id);
      const stale = existingRuntime.runtime;
      void Promise.resolve()
        .then(() => stale.stop())
        .catch(() => undefined)
        .then(() => stale.dispose())
        .catch(() => undefined);
    }

    const adapter = this.createAdapter(payload.session.agentType);
    const sessionCopy = { ...payload.session };
    const agentToolSession = this.agentTools?.bind(sessionCopy) ?? null;
    let runtime: AgentSession | null = null;
    const createdRuntime = adapter.createSession(
      {
        session: sessionCopy,
        workspaceRootPath: payload.workspaceRootPath,
        workspaceRootPaths: payload.workspaceRootPaths,
        workspaceTrusted: this.isWorkspaceTrusted(sessionCopy.workspaceId),
        userDataPath: this.userDataPath,
        personaId: this.personaIdForSession(sessionCopy),
        providerSession: persistence.providerSession,
        providerConfig: persistence.providerConfig,
        agentTools: agentToolSession?.binding ?? null,
        agentToolInvoker: agentToolSession?.invoker ?? null,
        resolveMcpServers: this.mcpServersFor(sessionCopy.agentType),
        onProviderSessionUpdate: (providerSession) => {
          const activeRuntime = this.sessionRuntimes.get(payload.session.id);
          if (!runtime || activeRuntime?.runtime !== runtime) {
            return;
          }
          persistence.onProviderSessionUpdate(providerSession);
        },
        requestPermission: (request) => this.requestAgentPermission(request),
        requestQuestion: (request) => this.requestAgentQuestion(request),
        requestPlanApproval: (request) =>
          this.requestAgentPlanApproval(request),
      },
      (event) => {
        const activeRuntime = this.sessionRuntimes.get(payload.session.id);
        if (!runtime || activeRuntime?.runtime !== runtime) {
          return;
        }
        this.onProviderEvent(event);
        if (event.type === "state.changed") {
          return;
        }
        this.emitAgentEvent(event);
      },
    );
    runtime = createdRuntime;
    const nextRuntime: SessionRuntime = {
      session: sessionCopy,
      workspaceRootPath: payload.workspaceRootPath,
      workspaceRootPaths,
      runtime: createdRuntime,
      injectsContextHandoff: adapter.injectsContextHandoff === true,
      external: adapter.runsInProcess !== true,
      lastActiveAt: this.now(),
    };

    this.sessionRuntimes.set(payload.session.id, nextRuntime);
    if (nextRuntime.external) void this.reclaimIdleRuntimes();
    return nextRuntime;
  }

  async sendSessionMessage(
    input: SessionRuntimeMessage,
    options: RuntimePersistence & {
      history: MessageRecord[];
      contextHandoff?: AgentContextHandoff;
      systemSections?: Record<string, string>;
      runPolicy?: AgentRunPolicy | null;
      postedMessages?: readonly string[];
      personaToolProfile?: SendAgentMessagePayload["personaToolProfile"];
      personaAllowedSkills?: SendAgentMessagePayload["personaAllowedSkills"];
    },
  ) {
    const payload = { ...input, session: this.effectiveSession(input.session) };
    const isSteering = payload.delivery === "steer-active-run";
    if (this.activeTurnTrackers.has(payload.session.id) && !isSteering) {
      throw new ReasonError(
        "session.busy",
        `Session ${payload.session.id} already has an active turn`,
      );
    }

    if (isSteering) {
      const sessionRuntime = this.ensureSessionRuntime(payload, options);
      return sessionRuntime.runtime.sendMessage({
        messageId: payload.messageId,
        content: payload.content,
        attachments: payload.attachments,
        history: options.history,
        thinkingLevel: payload.thinkingLevel,
        sessionModeId: payload.session.sessionModeId,
        permissionMode: payload.session.permissionMode,
        providerSnapshot: payload.session.providerSnapshot,
        providerConfig: options.providerConfig,
        delivery: payload.delivery,
        systemSections: options.systemSections,
        workspaceTrusted: this.isWorkspaceTrusted(payload.session.workspaceId),
      });
    }

    const startedAt = performance.now();
    const turnTracker: TurnTracker = {
      cancelled: false,
      completionEmitted: false,
      messageId: null,
      promptMessageId: payload.messageId ?? null,
      usage: null,
    };
    logDaemonDiagnostic("info", "runtime.turnStarted", {
      agentType: payload.session.agentType,
      attachments:
        payload.attachments?.map((attachment) =>
          this.summarizeAttachmentForLog(attachment),
        ) ?? [],
      contentLength: payload.content.length,
      createdAt: payload.createdAt ?? null,
      historyCount: options.history.length,
      messageId: payload.messageId ?? null,
      providerConfig: this.summarizeProviderConfigForLog(
        options.providerConfig,
      ),
      providerSessionId: options.providerSession?.providerSessionId ?? null,
      sessionId: payload.session.id,
      thinkingLevel: payload.thinkingLevel ?? null,
      workspaceHash: hashLogValue(payload.workspaceRootPath),
    });
    this.activeTurnTrackers.set(payload.session.id, turnTracker);

    try {
      const sessionRuntime = this.ensureSessionRuntime(payload, options);
      const message = await sessionRuntime.runtime.sendMessage({
        messageId: payload.messageId,
        ...deliverContextHandoff(
          payload.content,
          options.contextHandoff,
          sessionRuntime.injectsContextHandoff,
        ),
        attachments: payload.attachments,
        history: options.history,
        thinkingLevel: payload.thinkingLevel,
        sessionModeId: payload.session.sessionModeId,
        permissionMode: payload.session.permissionMode,
        providerSnapshot: payload.session.providerSnapshot,
        providerConfig: options.providerConfig,
        delivery: payload.delivery,
        systemSections: options.systemSections,
        runPolicy: options.runPolicy,
        postedMessages: options.postedMessages,
        workspaceTrusted: this.isWorkspaceTrusted(payload.session.workspaceId),
        personaToolProfile: options.personaToolProfile,
        personaAllowedSkills: options.personaAllowedSkills,
      });

      logDaemonDiagnostic("info", "runtime.turnFinished", {
        cancelled: turnTracker.cancelled,
        durationMs: Math.round(performance.now() - startedAt),
        sessionId: payload.session.id,
      });
      if (!turnTracker.cancelled) {
        if (message.role === "assistant") turnTracker.messageId ??= message.id;
        this.emitAgentEvent({
          type: "turn.completed",
          sessionId: payload.session.id,
          messageId: turnTracker.messageId ?? message.id,
          durationMs: Math.round(performance.now() - startedAt),
          usage: turnTracker.usage ?? undefined,
          completedAt: new Date().toISOString(),
        });
      }

      return message;
    } catch (error) {
      logDaemonDiagnostic("warn", "runtime.turnFailed", {
        agentType: payload.session.agentType,
        durationMs: Math.round(performance.now() - startedAt),
        error,
        errorKind: errorKindForLog(error),
        sessionId: payload.session.id,
      });
      throw error;
    } finally {
      if (this.activeTurnTrackers.get(payload.session.id) === turnTracker) {
        this.activeTurnTrackers.delete(payload.session.id);
      }
      this.touchSessionRuntime(payload.session.id);
      const stoppedByUser =
        this.cancelledTurnTrackers.get(payload.session.id) === turnTracker;
      if (stoppedByUser) {
        this.cancelledTurnTrackers.delete(payload.session.id);
      }
      const cancelledMessageId =
        turnTracker.messageId ?? turnTracker.promptMessageId;
      if (
        stoppedByUser &&
        !turnTracker.completionEmitted &&
        cancelledMessageId
      ) {
        this.emitAgentEvent({
          type: "turn.completed",
          sessionId: payload.session.id,
          messageId: cancelledMessageId,
          durationMs: Math.round(performance.now() - startedAt),
          usage: turnTracker.usage ?? undefined,
          stopReason: "cancelled",
          completedAt: new Date().toISOString(),
        });
      }
    }
  }

  async cancelSessionTurn(sessionId: string) {
    const turnTracker = this.clearPendingSessionWork(sessionId);
    if (turnTracker) {
      this.cancelledTurnTrackers.set(sessionId, turnTracker);
    }
    const sessionRuntime = this.sessionRuntimes.get(sessionId);

    if (!sessionRuntime) {
      return false;
    }

    await sessionRuntime.runtime.stop();
    return true;
  }

  async disposeSessionRuntime(
    sessionId: string,
    { shuttingDown = false }: { shuttingDown?: boolean } = {},
  ) {
    this.clearPendingSessionWork(sessionId);
    const sessionRuntime = this.sessionRuntimes.get(sessionId);

    if (!sessionRuntime) {
      return false;
    }

    this.sessionRuntimes.delete(sessionId);
    this.agentTools?.revoke(sessionId);
    this.emitAgentEvent({ type: "session.runtime.released", sessionId });
    const failures: unknown[] = [];
    const keepRun = shuttingDown && sessionRuntime.runtime.resumesAfterRestart;
    try {
      if (!keepRun) await sessionRuntime.runtime.stop();
    } catch (error) {
      failures.push(error);
    }
    try {
      await sessionRuntime.runtime.dispose();
    } catch (error) {
      failures.push(error);
    }
    if (failures.length === 1) {
      throw failures[0];
    }
    if (failures.length > 1) {
      throw new AggregateError(
        failures,
        `Failed to stop and dispose agent runtime ${sessionId}`,
      );
    }
    return true;
  }

  private clearPendingSessionWork(sessionId: string) {
    const turnTracker = this.activeTurnTrackers.get(sessionId);
    if (turnTracker) {
      turnTracker.cancelled = true;
      this.activeTurnTrackers.delete(sessionId);
    }
    this.interactions.clearForSession(sessionId);
    return turnTracker;
  }

  async shutdown() {
    await this.reclaimer?.dispose();
    const failures: unknown[] = [];
    for (const sessionId of Array.from(this.sessionRuntimes.keys())) {
      try {
        await this.disposeSessionRuntime(sessionId, { shuttingDown: true });
      } catch (error) {
        failures.push(error);
      }
    }
    await this.flushEvents();
    if (failures.length === 1) {
      throw failures[0];
    }
    if (failures.length > 1) {
      throw new AggregateError(failures, "Failed to shut down agent runtimes");
    }
  }

  async flushEvents() {
    await this.persistQueue;
    this.broadcastCoalescer.flush();
  }

  private ensureSessionRuntime(
    payload: Pick<
      SessionRuntimeMessage,
      "session" | "workspaceRootPath" | "workspaceRootPaths"
    >,
    persistence: RuntimePersistence,
  ) {
    return this.createSessionRuntime(
      {
        session: payload.session,
        workspaceRootPath: payload.workspaceRootPath,
        workspaceRootPaths: payload.workspaceRootPaths,
      },
      persistence,
    );
  }

  private summarizeAttachmentForLog(attachment: MessageAttachment) {
    if (attachment.kind === "image") {
      return {
        height: attachment.height,
        id: attachment.id,
        kind: attachment.kind,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
        width: attachment.width,
      };
    }

    if (attachment.kind === "context-folder") {
      return {
        kind: attachment.kind,
      };
    }

    if (attachment.kind === "document") {
      return {
        id: attachment.id,
        kind: attachment.kind,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
      };
    }

    if (attachment.kind === "context-item") {
      return {
        bodyLength: attachment.body.length,
        itemKind: attachment.itemKind,
        kind: attachment.kind,
      };
    }

    return {
      endLine: attachment.endLine,
      kind: attachment.kind ?? "context-file",
      language: attachment.language,
      selectedTextLength: attachment.selectedText.length,
      startLine: attachment.startLine,
      surroundingContextLength: attachment.surroundingContext.length,
    };
  }

  private summarizeProviderConfigForLog(
    providerConfig: RuntimePersistence["providerConfig"],
  ) {
    if (!providerConfig) {
      return null;
    }

    return {
      api: providerConfig.api,
      endpointHost: hostForLog(providerConfig.baseUrl),
      hasApiKey: Boolean(providerConfig.apiKey),
      modelEndpointHost: hostForLog(providerConfig.modelBaseUrl),
      modelId: providerConfig.modelId,
      modelName: providerConfig.modelName,
      providerId: providerConfig.providerId,
      providerName: providerConfig.providerName,
      reasoningEffort: providerConfig.reasoningEffort ?? null,
      serviceTier: providerConfig.serviceTier ?? null,
      thinkingLevel: providerConfig.thinkingLevel ?? null,
      supportsReasoning: providerConfig.supportsReasoning ?? null,
    };
  }

  private addUsageRecords(
    current: AgentUsageRecord | null,
    delta: AgentUsageRecord,
  ): AgentUsageRecord {
    return mergeUsageRecords(current, delta);
  }
}
