import crypto from "node:crypto";
import path from "node:path";
import type {
  ContentBlock,
  PromptResponse,
  SessionConfigOption,
  SessionModeState,
  SessionNotification,
  StopReason,
  ToolCall,
  ToolCallContent,
  ToolCallUpdate,
} from "@agentclientprotocol/sdk/unstable";
import type {
  AgentEvent,
  AgentSessionConfigOption,
  AgentToolCallContent,
  AgentToolCallRecord,
  AgentUsageRecord,
  MessageRecord,
} from "@cocurdex/shared";
import { logAdapterDiagnostic } from "../diagnostics";
import { createNativeSessionTitleTracker } from "../shared/native-session-title";
import {
  acpDiffMapToEvidence,
  aggregateAcpToolDiffs,
  emitNativeWorkspaceEvidence,
} from "../workspace-changes/native-evidence";

interface MessageBuffer {
  content: string;
  createdAt: string;
  id: string;
  kind: "reasoning" | "response";
}

const ANONYMOUS_PROVIDER_MESSAGE_ID = "";

function messageSegmentKey(
  kind: MessageBuffer["kind"],
  providerMessageId: string | null,
) {
  return `${kind}\u0000${providerMessageId ?? ANONYMOUS_PROVIDER_MESSAGE_ID}`;
}

function toWorkspaceRelativePath(
  workspaceRootPath: string | null,
  filePath: string,
): string | null {
  if (!workspaceRootPath) {
    return filePath;
  }
  const root = path.resolve(workspaceRootPath);
  const relative = path.relative(root, path.resolve(root, filePath));
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    return null;
  }
  return relative.split(path.sep).join(path.posix.sep);
}

function flattenSelectOptions(option: SessionConfigOption) {
  if (option.type !== "select") {
    return undefined;
  }

  return option.options.flatMap((item) =>
    "group" in item ? item.options : [item],
  );
}

function mapConfigOption(
  option: SessionConfigOption,
): AgentSessionConfigOption {
  if (option.type === "boolean") {
    return {
      id: option.id,
      name: option.name,
      description: option.description,
      category: option.category,
      type: "boolean",
      currentValue: option.currentValue,
    };
  }

  return {
    id: option.id,
    name: option.name,
    description: option.description,
    category: option.category,
    type: "select",
    currentValue: option.currentValue,
    options: flattenSelectOptions(option)?.map((item) => ({
      value: item.value,
      name: item.name,
      description: item.description,
    })),
  };
}

export function mapSessionConfigOptions(
  options: SessionConfigOption[],
): AgentSessionConfigOption[] {
  return options.map(mapConfigOption);
}

function mergeToolCall(
  current: AgentToolCallRecord | undefined,
  update: ToolCall | ToolCallUpdate,
  sessionId: string,
  now: string,
): AgentToolCallRecord {
  const content =
    update.content === undefined
      ? (current?.content ?? [])
      : mapToolCallContent(update.content ?? []);

  return {
    id: update.toolCallId,
    sessionId,
    title: update.title ?? current?.title ?? update.toolCallId,
    kind: update.kind ?? current?.kind ?? null,
    status: update.status ?? current?.status ?? "pending",
    content,
    rawInput:
      update.rawInput === undefined ? current?.rawInput : update.rawInput,
    rawOutput:
      update.rawOutput === undefined ? current?.rawOutput : update.rawOutput,
    locations:
      update.locations?.map((location) => ({
        path: location.path,
        line: location.line,
      })) ??
      current?.locations ??
      [],
    startedAt: current?.startedAt ?? now,
    updatedAt: now,
  };
}

function mapToolCallContent(
  content: ToolCallContent[],
): AgentToolCallContent[] {
  return content.map((item) => {
    if (item.type === "diff") {
      return {
        type: "diff",
        path: item.path,
        oldText: item.oldText,
        newText: item.newText,
      };
    }

    if (item.type === "terminal") {
      return {
        type: "terminal",
        terminalId: item.terminalId,
      };
    }

    if (item.type === "session") {
      return { type: "data", value: item };
    }

    if (item.content.type === "text") {
      return {
        type: "text",
        text: item.content.text,
      };
    }

    return {
      type: "data",
      value: item.content,
    };
  });
}

function readMetaRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  return value as Record<string, unknown>;
}

export interface AcpContextUsage {
  contextTokensUsed?: number;
  contextWindowSize?: number;
}

function readNonNegativeInt(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : null;
}

function readTotalTokensFromMeta(meta: Record<string, unknown> | null) {
  return meta ? readNonNegativeInt(meta.totalTokens) : null;
}

function readCostUsd(cost: unknown): number | undefined {
  if (typeof cost !== "object" || cost === null) {
    return undefined;
  }
  const record = cost as Record<string, unknown>;
  const amount = record.amount;
  if (typeof amount !== "number" || !Number.isFinite(amount)) {
    return undefined;
  }
  const currency =
    typeof record.currency === "string" ? record.currency.toUpperCase() : "USD";
  return currency === "USD" ? amount : undefined;
}

export function mapAcpPromptUsage(
  response: PromptResponse | null | undefined,
): AgentUsageRecord | null {
  if (!response) {
    return null;
  }

  const meta = readMetaRecord(response._meta);
  // Draft field that agents built on ACP SDKs before 2.16 still send:
  // https://github.com/agentclientprotocol/typescript-sdk/blob/main/MIGRATION_STABLE_UNSTABLE.md
  const usage = readMetaRecord((response as { usage?: unknown }).usage);

  const contextTokensUsed =
    readTotalTokensFromMeta(meta) ?? readNonNegativeInt(usage?.totalTokens);

  const inputTokens = readNonNegativeInt(meta?.inputTokens) ?? 0;
  const outputTokens = readNonNegativeInt(meta?.outputTokens) ?? 0;
  const cacheReadInputTokens =
    readNonNegativeInt(meta?.cachedReadTokens) ?? undefined;
  const cacheCreationInputTokens =
    readNonNegativeInt(meta?.cachedWriteTokens) ?? undefined;

  const hasBilling =
    inputTokens > 0 ||
    outputTokens > 0 ||
    (cacheReadInputTokens ?? 0) > 0 ||
    (cacheCreationInputTokens ?? 0) > 0;
  if (contextTokensUsed == null && !hasBilling) {
    return null;
  }

  return {
    inputTokens,
    outputTokens,
    ...(cacheReadInputTokens != null ? { cacheReadInputTokens } : {}),
    ...(cacheCreationInputTokens != null ? { cacheCreationInputTokens } : {}),
    ...(contextTokensUsed != null ? { contextTokensUsed } : {}),
  };
}

export class AcpEventMapper {
  private readonly activeMessageSegments = new Map<string, string>();
  private lastTimelineTimestampMs = Number.NEGATIVE_INFINITY;
  private lastContextTokensUsed: number | null | undefined;
  private lastContextWindowSize: number | null = null;
  private lastReportedCostUsd: number | null = null;
  private lastTurnUsage: AgentUsageRecord | null = null;
  private readonly messages = new Map<string, MessageBuffer>();
  private readonly tools = new Map<string, AgentToolCallRecord>();
  private readonly turnDiffs = new Map<
    string,
    { oldText: string; newText: string }
  >();
  private userMessageId: string | null = null;
  private readonly updateNativeSessionTitle: (title: unknown) => boolean;

  constructor(
    private readonly sessionId: string,
    private readonly onEvent: (event: AgentEvent) => void,
    private readonly now: () => string = () => new Date().toISOString(),
    initialSessionTitle: string | null = null,
    private readonly transformToolCall: (
      toolCall: AgentToolCallRecord,
    ) => AgentToolCallRecord | null = (toolCall) => toolCall,
    private readonly workspaceRootPath: string | null = null,
    private readonly usageOptions: {
      contextFromUsageUpdates?: boolean;
    } = {},
  ) {
    this.updateNativeSessionTitle = createNativeSessionTitleTracker({
      initialTitle: initialSessionTitle,
      now,
      onEvent,
      sessionId,
    });
  }

  getToolCall(toolCallId: string) {
    return this.tools.get(toolCallId) ?? null;
  }

  getToolCallTitle(toolCallId: string) {
    return this.getToolCall(toolCallId)?.title ?? null;
  }

  beginTurn(userMessageId: string) {
    this.userMessageId = userMessageId;
    this.turnDiffs.clear();
  }

  collectNativeEvidence() {
    if (this.turnDiffs.size === 0) {
      return null;
    }
    return acpDiffMapToEvidence(this.turnDiffs);
  }

  private ingestToolDiffs(toolCall: AgentToolCallRecord) {
    for (const item of toolCall.content ?? []) {
      if (item.type !== "diff" || item.newText === undefined) {
        continue;
      }
      const relativePath = toWorkspaceRelativePath(
        this.workspaceRootPath,
        item.path,
      );
      if (!relativePath) {
        logAdapterDiagnostic(
          "debug",
          "[AcpEventMapper] ignoring diff outside the session workspace",
          { sessionId: this.sessionId },
        );
        continue;
      }
      aggregateAcpToolDiffs(
        this.turnDiffs,
        relativePath,
        item.oldText,
        item.newText,
      );
    }
  }

  initializeSessionState({
    configOptions,
    modes,
    contextWindowSize,
  }: {
    configOptions?: SessionConfigOption[] | null;
    modes?: SessionModeState | null;
    contextWindowSize?: number | null;
  }) {
    if (modes) {
      this.onEvent({
        type: "session.mode.updated",
        sessionId: this.sessionId,
        currentModeId: modes.currentModeId,
        availableModes: modes.availableModes.map((mode) => ({
          id: mode.id,
          name: mode.name,
          description: mode.description,
        })),
      });
    }

    if (configOptions) {
      this.emitConfigOptions(configOptions);
    }

    if (
      typeof contextWindowSize === "number" &&
      Number.isFinite(contextWindowSize) &&
      contextWindowSize > 0
    ) {
      this.emitUsage({
        inputTokens: 0,
        outputTokens: 0,
        contextWindowSize: Math.floor(contextWindowSize),
      });
    }
  }

  applyContextUsage({ contextTokensUsed, contextWindowSize }: AcpContextUsage) {
    const windowSize = contextWindowSize ?? this.lastContextWindowSize;
    this.emitUsage({
      inputTokens: 0,
      outputTokens: 0,
      ...(contextTokensUsed != null ? { contextTokensUsed } : {}),
      ...(windowSize != null ? { contextWindowSize: windowSize } : {}),
    });
  }

  handle(notification: SessionNotification) {
    if (!this.usageOptions.contextFromUsageUpdates) {
      this.emitContextFromMeta(readMetaRecord(notification._meta));
    }

    const { update } = notification;
    switch (update.sessionUpdate) {
      case "agent_message_chunk":
        this.handleMessageChunk(update.messageId, "response", update.content);
        return;
      case "agent_thought_chunk":
        this.handleMessageChunk(update.messageId, "reasoning", update.content);
        return;
      case "tool_call": {
        this.endMessageSegment();
        const toolCall = this.transformToolCall(
          mergeToolCall(
            undefined,
            update,
            this.sessionId,
            this.nextTimelineTimestamp(),
          ),
        );
        if (!toolCall) {
          return;
        }
        this.tools.set(toolCall.id, toolCall);
        this.onEvent({
          type: "tool.started",
          sessionId: this.sessionId,
          toolCall,
        });
        return;
      }
      case "tool_call_update": {
        const startedToolCall = this.tools.get(update.toolCallId);
        const toolCall = this.transformToolCall(
          mergeToolCall(
            startedToolCall,
            update,
            this.sessionId,
            this.nextTimelineTimestamp(),
          ),
        );
        if (!toolCall) {
          return;
        }
        if (!startedToolCall) {
          this.endMessageSegment();
        }
        this.tools.set(toolCall.id, toolCall);
        this.ingestToolDiffs(toolCall);
        const type =
          toolCall.status === "completed" || toolCall.status === "failed"
            ? "tool.finished"
            : "tool.updated";
        this.onEvent({ type, sessionId: this.sessionId, toolCall });
        if (type === "tool.finished") {
          const evidence = this.collectNativeEvidence();
          if (evidence) {
            emitNativeWorkspaceEvidence(
              this.onEvent,
              this.sessionId,
              this.userMessageId,
              evidence,
            );
          }
        }
        return;
      }
      case "plan":
        this.onEvent({
          type: "plan.updated",
          sessionId: this.sessionId,
          plan: {
            steps: update.entries.map((entry) => ({
              step: entry.content,
              status: entry.status,
            })),
            updatedAt: this.nextTimelineTimestamp(),
          },
        });
        return;
      case "available_commands_update":
        this.onEvent({
          type: "commands.updated",
          sessionId: this.sessionId,
          commands: update.availableCommands.map((command) => ({
            name: command.name,
            description: command.description,
            source: "agent",
          })),
        });
        return;
      case "config_option_update":
        this.emitConfigOptions(update.configOptions);
        return;
      case "current_mode_update":
        this.onEvent({
          type: "session.mode.updated",
          sessionId: this.sessionId,
          currentModeId: update.currentModeId,
        });
        return;
      case "usage_update": {
        const record = update as {
          used?: unknown;
          size?: unknown;
          cost?: unknown;
        };
        const used = readNonNegativeInt(record.used);
        const size = readNonNegativeInt(record.size);
        const cumulativeCostUsd = readCostUsd(record.cost);
        let totalCostUsd: number | undefined;
        if (cumulativeCostUsd != null) {
          totalCostUsd = Math.max(
            0,
            cumulativeCostUsd - (this.lastReportedCostUsd ?? 0),
          );
          this.lastReportedCostUsd = cumulativeCostUsd;
        }
        this.emitUsage({
          inputTokens: 0,
          outputTokens: 0,
          ...(used != null ? { contextTokensUsed: used } : {}),
          ...(size != null ? { contextWindowSize: size } : {}),
          ...(totalCostUsd != null ? { totalCostUsd } : {}),
        });
        return;
      }
      case "plan_removed":
      case "plan_update":
        return;
      case "session_info_update":
        this.updateNativeSessionTitle(update.title);
        return;
      case "user_message_chunk":
        return;
    }
  }

  private emitConfigOptions(configOptions: SessionConfigOption[]) {
    this.onEvent({
      type: "session.config.updated",
      sessionId: this.sessionId,
      configOptions: mapSessionConfigOptions(configOptions),
    });
  }

  hasPendingTurn() {
    return this.messages.size > 0 || this.tools.size > 0;
  }

  complete(
    stopReason: StopReason,
    durationMs: number,
    promptResponse?: PromptResponse | null,
  ): MessageRecord {
    const promptUsage = this.usageOptions.contextFromUsageUpdates
      ? null
      : mapAcpPromptUsage(promptResponse);
    if (promptUsage) {
      this.lastTurnUsage = promptUsage;
      this.emitUsage(promptUsage);
    }

    let lastResponse: MessageRecord | undefined;
    for (const message of this.messages.values()) {
      const completed: MessageRecord = {
        id: message.id,
        sessionId: this.sessionId,
        role: "assistant",
        kind: message.kind,
        content: message.content,
        attachments: [],
        createdAt: message.createdAt,
      };
      this.onEvent({
        type: "message.completed",
        sessionId: this.sessionId,
        message: completed,
      });
      if (message.kind === "response") {
        lastResponse = completed;
      }
    }

    const result =
      lastResponse ??
      ({
        id: crypto.randomUUID(),
        sessionId: this.sessionId,
        role: "assistant",
        kind: "response",
        content: "",
        attachments: [],
        createdAt: this.nextTimelineTimestamp(),
      } satisfies MessageRecord);
    if (stopReason === "cancelled") {
      for (const toolCall of this.tools.values()) {
        if (toolCall.status === "completed" || toolCall.status === "failed") {
          continue;
        }
        const failedToolCall: AgentToolCallRecord = {
          ...toolCall,
          status: "failed",
          updatedAt: this.nextTimelineTimestamp(),
        };
        this.tools.set(failedToolCall.id, failedToolCall);
        this.onEvent({
          type: "tool.finished",
          sessionId: this.sessionId,
          toolCall: failedToolCall,
        });
      }
    }
    this.onEvent({
      type: "turn.completed",
      sessionId: this.sessionId,
      messageId: result.id,
      durationMs,
      ...(this.lastTurnUsage ? { usage: this.lastTurnUsage } : {}),
      stopReason,
      completedAt: this.nextTimelineTimestamp(),
    });
    this.endMessageSegment();
    this.messages.clear();
    this.tools.clear();
    this.lastTurnUsage = null;
    return result;
  }

  private emitContextFromMeta(meta: Record<string, unknown> | null) {
    const totalTokens = readTotalTokensFromMeta(meta);
    if (totalTokens == null) {
      return;
    }
    this.emitUsage({
      inputTokens: 0,
      outputTokens: 0,
      contextTokensUsed: totalTokens,
      ...(this.lastContextWindowSize != null
        ? { contextWindowSize: this.lastContextWindowSize }
        : {}),
    });
  }

  private emitUsage(usage: AgentUsageRecord) {
    const nextUsed = usage.contextTokensUsed;
    const nextSize = usage.contextWindowSize ?? null;
    const hasBilling =
      usage.inputTokens > 0 ||
      usage.outputTokens > 0 ||
      (usage.cacheReadInputTokens ?? 0) > 0 ||
      (usage.cacheCreationInputTokens ?? 0) > 0 ||
      usage.totalCostUsd != null;
    const contextUnchanged =
      (nextUsed === undefined || nextUsed === this.lastContextTokensUsed) &&
      (nextSize == null || nextSize === this.lastContextWindowSize);

    if (contextUnchanged && !hasBilling) {
      return;
    }

    if (nextUsed !== undefined) {
      this.lastContextTokensUsed = nextUsed;
    }
    if (nextSize != null) {
      this.lastContextWindowSize = nextSize;
    }

    this.onEvent({
      type: "usage.updated",
      sessionId: this.sessionId,
      usage,
      receivedAt: this.now(),
    });
  }

  private handleMessageChunk(
    messageId: string | null | undefined,
    kind: MessageBuffer["kind"],
    content: ContentBlock,
  ) {
    if (content.type !== "text" || !content.text) {
      return;
    }

    const key = messageSegmentKey(kind, messageId ?? null);
    let id = this.activeMessageSegments.get(key);
    if (!id) {
      id = `${kind}-${crypto.randomUUID()}`;
      this.activeMessageSegments.set(key, id);
    }

    const existing = this.messages.get(id);
    const createdAt = existing?.createdAt ?? this.nextTimelineTimestamp();
    this.messages.set(id, {
      id,
      kind,
      createdAt,
      content: `${existing?.content ?? ""}${content.text}`,
    });
    this.onEvent({
      type: "message.delta",
      sessionId: this.sessionId,
      messageId: id,
      role: "assistant",
      kind,
      delta: content.text,
      createdAt,
    });
  }

  private endMessageSegment() {
    this.activeMessageSegments.clear();
  }

  private nextTimelineTimestamp() {
    const currentTimestampMs = Date.parse(this.now());
    if (!Number.isFinite(currentTimestampMs)) {
      throw new Error("ACP event timestamp must be a valid ISO date.");
    }

    const nextTimestampMs = Math.max(
      currentTimestampMs,
      this.lastTimelineTimestampMs + 1,
    );
    this.lastTimelineTimestampMs = nextTimestampMs;
    return new Date(nextTimestampMs).toISOString();
  }
}
