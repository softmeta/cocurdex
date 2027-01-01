import type {
  AgentEvent,
  AgentToolCallRecord,
  SessionRecord,
} from "@cocurdex/shared";
import type { CodexAppServerNotification } from "./codex-app-server-client";
import {
  codexSubagentSessionId,
  getItem,
  isRecord,
  isSubAgentActivityItem,
  type SubAgentActivityItem,
} from "./codex-app-server-events";
import { createCodexTurnStream } from "./codex-turn-stream";

export interface CodexActiveTurn {
  threadId: string;
  turnId: string;
}

interface ChildState {
  activeTurnId: string | null;
  nestedRouter: CodexSubagentRouter;
  session: SessionRecord;
  stream: ReturnType<typeof createCodexTurnStream>;
  toolCall: AgentToolCallRecord;
}

interface CodexSubagentRouterOptions {
  parentSession: SessionRecord;
  onEvent(event: AgentEvent): void;
  subscribe(
    providerSessionId: string,
    onNotification: (notification: CodexAppServerNotification) => void,
  ): void;
}

function readTurn(params: unknown) {
  const turn = isRecord(params) && isRecord(params.turn) ? params.turn : null;
  return turn && typeof turn.id === "string"
    ? { id: turn.id, status: turn.status }
    : null;
}

export class CodexSubagentRouter {
  private readonly children = new Map<string, ChildState>();

  constructor(private readonly options: CodexSubagentRouterOptions) {}

  getProviderSessionIds(): string[] {
    return [...this.children].flatMap(([threadId, child]) => [
      threadId,
      ...child.nestedRouter.getProviderSessionIds(),
    ]);
  }

  getActiveTurns(): CodexActiveTurn[] {
    return [...this.children].flatMap(([threadId, child]) => [
      ...(child.activeTurnId ? [{ threadId, turnId: child.activeTurnId }] : []),
      ...child.nestedRouter.getActiveTurns(),
    ]);
  }

  /**
   * Multi-agent v2 models report agents with `subAgentActivity` items instead of
   * `collabAgentToolCall`; their progress arrives only on the child thread.
   */
  handleActivity(item: SubAgentActivityItem) {
    if (item.kind === "started") {
      if (!this.children.has(item.agentThreadId)) {
        this.startChild(item);
      }
      return;
    }
    if (item.kind !== "interacted") {
      this.settleChild(item.agentThreadId, item.kind);
    }
  }

  private startChild(item: SubAgentActivityItem) {
    const now = new Date().toISOString();
    const toolCall = this.transform({
      id: item.id,
      sessionId: this.options.parentSession.id,
      title: "Using subagent",
      kind: "collaboration",
      status: "in_progress",
      subagent: {
        sessionId: codexSubagentSessionId(
          this.options.parentSession.id,
          item.agentThreadId,
        ),
        type: item.model ?? null,
        description: item.agentPath.split("/").at(-1) || "Subagent",
      },
      content: [],
      rawInput: {
        tool: "spawnAgent",
        receiverThreadIds: [item.agentThreadId],
      },
      rawOutput: null,
      locations: [],
      startedAt: now,
      updatedAt: now,
    });
    if (toolCall) {
      this.options.onEvent({
        type: "tool.started",
        sessionId: this.options.parentSession.id,
        toolCall,
      });
    }
  }

  transform(toolCall: AgentToolCallRecord): AgentToolCallRecord | null {
    const input = isRecord(toolCall.rawInput) ? toolCall.rawInput : null;
    if (input?.tool !== "spawnAgent") {
      if (toolCall.kind === "collaboration") {
        this.settle(toolCall.rawOutput);
        return null;
      }
      return toolCall;
    }

    const receiverThreadIds = Array.isArray(input.receiverThreadIds)
      ? input.receiverThreadIds
      : [];
    const providerSessionId = receiverThreadIds.find(
      (value): value is string => typeof value === "string",
    );
    if (!providerSessionId || !toolCall.subagent) {
      return toolCall;
    }

    const existing = this.children.get(providerSessionId);
    const projectedToolCall: AgentToolCallRecord = {
      ...toolCall,
      status: toolCall.status === "failed" ? "failed" : "in_progress",
    };
    const childSession: SessionRecord = {
      ...this.options.parentSession,
      id: toolCall.subagent.sessionId,
      title: toolCall.subagent.description,
      sessionKind: "subagent",
      parentSessionId: this.options.parentSession.id,
      parentToolCallId: toolCall.id,
      status: projectedToolCall.status === "failed" ? "error" : "running",
      createdAt: existing?.session.createdAt ?? toolCall.startedAt,
      updatedAt: toolCall.updatedAt,
      lastMessageAt: existing?.session.lastMessageAt ?? null,
      archivedAt: null,
    };
    const child =
      existing ??
      this.createChild(providerSessionId, childSession, projectedToolCall);
    child.session = childSession;
    child.toolCall = projectedToolCall;
    this.children.set(providerSessionId, child);
    this.emitSession(childSession);
    this.settle(toolCall.rawOutput);
    return projectedToolCall;
  }

  private createChild(
    providerSessionId: string,
    session: SessionRecord,
    toolCall: AgentToolCallRecord,
  ): ChildState {
    const nestedRouter = new CodexSubagentRouter({
      parentSession: session,
      onEvent: this.options.onEvent,
      subscribe: this.options.subscribe,
    });
    const child: ChildState = {
      activeTurnId: null,
      nestedRouter,
      session,
      stream: createCodexTurnStream({
        sessionId: session.id,
        onEvent: this.options.onEvent,
        transformToolCall: (nestedToolCall) =>
          nestedRouter.transform(nestedToolCall),
      }),
      toolCall,
    };
    this.options.subscribe(providerSessionId, (notification) => {
      this.handleNotification(providerSessionId, child, notification);
    });
    return child;
  }

  private handleNotification(
    providerSessionId: string,
    child: ChildState,
    notification: CodexAppServerNotification,
  ) {
    switch (notification.method) {
      case "turn/started":
        child.stream.reset();
        child.activeTurnId = readTurn(notification.params)?.id ?? null;
        if (child.session.status !== "running") {
          this.updateChildSession(child, "running");
        }
        break;
      case "item/agentMessage/delta":
      case "item/plan/delta":
        child.stream.handleAgentMessageDelta(notification.params);
        break;
      case "item/reasoning/summaryTextDelta":
        child.stream.handleReasoningSummaryDelta(notification.params);
        break;
      case "item/commandExecution/outputDelta":
      case "item/fileChange/outputDelta":
        child.stream.handleToolOutputDelta(notification.params);
        break;
      case "thread/tokenUsage/updated":
        child.stream.handleTokenUsage(notification.params);
        break;
      case "item/started":
      case "item/completed": {
        const item = getItem(notification.params);
        if (item && isSubAgentActivityItem(item)) {
          child.nestedRouter.handleActivity(item);
        } else if (item) {
          child.stream.handleItem(
            item,
            notification.method === "item/completed",
          );
        }
        break;
      }
      case "turn/completed":
        child.stream.finishTurn();
        child.activeTurnId = null;
        this.settleChild(
          providerSessionId,
          readTurn(notification.params)?.status === "failed"
            ? "errored"
            : "completed",
        );
        break;
    }
  }

  private settle(rawOutput: unknown) {
    const output = isRecord(rawOutput) ? rawOutput : null;
    const states = isRecord(output?.agentsStates) ? output.agentsStates : null;
    if (!states) {
      return;
    }

    for (const [providerSessionId, value] of Object.entries(states)) {
      const state = isRecord(value) ? value.status : null;
      if (typeof state === "string") {
        this.settleChild(providerSessionId, state);
      }
    }
  }

  private settleChild(providerSessionId: string, state: string) {
    const child = this.children.get(providerSessionId);
    const failed = state === "errored" || state === "notFound";
    const completed =
      state === "completed" || state === "shutdown" || state === "interrupted";
    if (!child || (!failed && !completed)) {
      return;
    }

    child.activeTurnId = null;
    const status = failed ? "failed" : "completed";
    const sessionStatus = failed ? "error" : "idle";
    if (
      child.toolCall.status === status &&
      child.session.status === sessionStatus
    ) {
      return;
    }

    this.updateChildSession(child, sessionStatus);
    child.toolCall = {
      ...child.toolCall,
      status,
      updatedAt: child.session.updatedAt,
    };
    this.options.onEvent({
      type: "tool.finished",
      sessionId: this.options.parentSession.id,
      toolCall: child.toolCall,
    });
  }

  private updateChildSession(
    child: ChildState,
    status: SessionRecord["status"],
  ) {
    child.session = {
      ...child.session,
      status,
      updatedAt: new Date().toISOString(),
    };
    this.emitSession(child.session);
  }

  private emitSession(session: SessionRecord) {
    this.options.onEvent({
      type: "session.upserted",
      sessionId: session.id,
      session,
    });
  }
}
