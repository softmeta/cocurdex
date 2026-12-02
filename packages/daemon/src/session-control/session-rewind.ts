import {
  type AgentId,
  type AgentProviderSessionRecord,
  ReasonError,
  type RewindSessionPayload,
  type RewindSessionResult,
  supportsRewind,
  type TurnChangeSet,
  validateSessionId,
} from "@cocurdex/shared";
import { logDaemonDiagnostic } from "../diagnostics";
import type { AgentRuntimeManager } from "../runtime";
import type { DaemonState } from "../state";
import type { WorkspaceChangeCoordinator } from "../workspace-changes";
import type { SessionCommandQueue } from "./commands";
import type { SessionExecutionContext } from "./execution-types";
import type { SessionRunCoordinator } from "./run-coordinator";

export interface SessionRewindDeps {
  state: Pick<
    DaemonState,
    | "getSession"
    | "listMessagesBySessionId"
    | "listQueuedAgentInputs"
    | "listRunsBySessionId"
    | "listToolCallsBySessionId"
    | "getProviderSession"
    | "saveProviderSession"
    | "clearProviderSession"
    | "removeTranscriptTail"
  >;
  runtime: Pick<AgentRuntimeManager, "forkProviderSession">;
  runs: Pick<SessionRunCoordinator, "hasActiveRun">;
  workspaceChanges: Pick<
    WorkspaceChangeCoordinator,
    "listBySession" | "undo" | "preflightUndoSequence"
  >;
  sessionCommands: SessionCommandQueue;
  disposeSessionRuntime(sessionId: string): Promise<void>;
  getSessionExecutionContext(
    sessionId: string,
  ): Promise<SessionExecutionContext>;
  announceSessionsChanged(): void;
}

function changeSetsToUndo(
  changeSets: Record<string, TurnChangeSet>,
  userMessageOrder: ReadonlyMap<string, number>,
) {
  return Object.values(changeSets)
    .filter(
      (changeSet) =>
        userMessageOrder.has(changeSet.userMessageId) &&
        changeSet.status !== "undone" &&
        changeSet.files.length > 0,
    )
    .sort(
      (left, right) =>
        (userMessageOrder.get(right.userMessageId) ?? 0) -
        (userMessageOrder.get(left.userMessageId) ?? 0),
    );
}

export class SessionRewindService {
  constructor(private readonly deps: SessionRewindDeps) {}

  rewind(payload: RewindSessionPayload): Promise<RewindSessionResult> {
    validateSessionId(payload.sessionId);
    return this.deps.sessionCommands.run(payload.sessionId, () =>
      this.rewindNow(payload),
    );
  }

  private async rewindNow(
    payload: RewindSessionPayload,
  ): Promise<RewindSessionResult> {
    const { sessionId } = payload;
    const session = await this.deps.state.getSession(sessionId);
    if (!session) {
      throw new ReasonError(
        "session.notFound",
        `Session ${sessionId} was not found`,
      );
    }
    if (session.archivedAt) {
      throw new ReasonError(
        "session.archived",
        "Restore the session before rewinding it",
      );
    }
    if (!supportsRewind(session.agentType)) {
      throw new ReasonError(
        "session.rewindUnsupported",
        `${session.agentType} sessions cannot rewind`,
      );
    }
    const queued = await this.deps.state.listQueuedAgentInputs(sessionId);
    if (this.deps.runs.hasActiveRun(sessionId) || queued.length > 0) {
      throw new ReasonError(
        "session.busy",
        "Stop the session before rewinding it",
      );
    }
    const messages = await this.deps.state.listMessagesBySessionId(sessionId);
    const index = messages.findIndex(
      (message) => message.id === payload.messageId,
    );
    const target = messages[index];
    if (!target) {
      throw new ReasonError(
        "message.notFound",
        `Message ${payload.messageId} was not found`,
      );
    }
    if (target.role !== "user") {
      throw new ReasonError(
        "message.notUserMessage",
        "Rewind starts from a message the user sent",
      );
    }
    const runs = this.deps.state.listRunsBySessionId(sessionId);
    const kept = messages.slice(0, index);
    const keptIds = new Set(kept.map((message) => message.id));
    if (target.runId) {
      const targetRun = runs.find((run) => run.id === target.runId);
      if (
        targetRun &&
        targetRun.triggerMessageId !== target.id &&
        keptIds.has(targetRun.triggerMessageId)
      ) {
        throw new ReasonError(
          "message.rewindSteeringUnsupported",
          "Rewind from the prompt that started this turn instead of a mid-turn follow-up",
        );
      }
    }
    const removed = messages.slice(index);
    const userMessageOrder = new Map(
      removed
        .filter((message) => message.role === "user")
        .map((message, order) => [message.id, order]),
    );
    const { workspaceRootPath } =
      await this.deps.getSessionExecutionContext(sessionId);
    const changeSets =
      await this.deps.workspaceChanges.listBySession(sessionId);
    const orderedChangeSets = changeSetsToUndo(changeSets, userMessageOrder);
    if (
      orderedChangeSets.length > 1 &&
      this.deps.workspaceChanges.preflightUndoSequence
    ) {
      const preflight = await this.deps.workspaceChanges.preflightUndoSequence({
        changeSets: orderedChangeSets,
        workspaceRootPath,
      });
      if (preflight.status !== "ok") {
        return { status: preflight.status, files: preflight.files };
      }
    }
    for (const changeSet of orderedChangeSets) {
      const undone = await this.deps.workspaceChanges.undo({
        sessionId,
        messageId: changeSet.userMessageId,
        workspaceRootPath,
      });
      if (undone.status !== "restored") {
        return { status: undone.status, files: undone.files };
      }
    }

    await this.deps.disposeSessionRuntime(sessionId);
    const keptUserMessages = kept.filter((message) => message.role === "user");
    const runsWithAgent = runs.filter((run) => Boolean(run.agentType));
    const keptAgentTurnCount =
      runsWithAgent.length > 0
        ? new Set(
            runsWithAgent
              .filter(
                (run) =>
                  run.agentType === session.agentType &&
                  keptIds.has(run.triggerMessageId),
              )
              .map((run) => run.triggerMessageId),
          ).size
        : keptUserMessages.length;
    await this.truncateProviderThread({
      sessionId,
      agentType: session.agentType,
      workspaceRootPath,
      userTurnCount: keptAgentTurnCount,
    });

    const removedIds = new Set(removed.map((message) => message.id));
    const removedRunIds = new Set(
      runs
        .filter((run) => removedIds.has(run.triggerMessageId))
        .map((run) => run.id),
    );
    const toolCalls = await this.deps.state.listToolCallsBySessionId(sessionId);
    const latestChangeSets =
      await this.deps.workspaceChanges.listBySession(sessionId);
    await this.deps.state.removeTranscriptTail(sessionId, {
      messageIds: removed.map((message) => message.id),
      toolCallIds: toolCalls
        .filter(
          (toolCall) => toolCall.runId && removedRunIds.has(toolCall.runId),
        )
        .map((toolCall) => toolCall.id),
      turnChangeSetIds: Object.values(latestChangeSets)
        .filter((changeSet) => userMessageOrder.has(changeSet.userMessageId))
        .map((changeSet) => changeSet.id),
    });
    this.deps.announceSessionsChanged();
    return {
      status: "rewound",
      prompt: target.content,
      attachments: target.attachments,
      removedMessageCount: removed.length,
    };
  }

  private async truncateProviderThread(input: {
    sessionId: string;
    agentType: AgentId;
    workspaceRootPath: string;
    userTurnCount: number;
  }) {
    const source = await this.deps.state.getProviderSession(
      input.sessionId,
      input.agentType,
    );
    if (!source) return;
    const record =
      input.userTurnCount > 0 ? await this.forkBefore(input, source) : null;
    if (record) {
      await this.deps.state.saveProviderSession(input.agentType, record);
    } else {
      await this.deps.state.clearProviderSession(
        input.sessionId,
        input.agentType,
      );
    }
  }

  private async forkBefore(
    input: {
      sessionId: string;
      agentType: AgentId;
      workspaceRootPath: string;
      userTurnCount: number;
    },
    source: AgentProviderSessionRecord,
  ) {
    try {
      return await this.deps.runtime.forkProviderSession(input.agentType, {
        source,
        targetSessionId: input.sessionId,
        workspaceRootPath: input.workspaceRootPath,
        userTurnCount: input.userTurnCount,
      });
    } catch (error) {
      logDaemonDiagnostic("warn", "session.rewindForkFailed", {
        agentType: input.agentType,
        sessionId: input.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }
}
