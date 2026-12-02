import { AgentSteeringUnavailableError } from "@cocurdex/agent-core";
import {
  type AgentRuntimeProviderConfig,
  type MessageAttachment,
  type MessageRecord,
  ReasonError,
  type SendSessionCommand,
  type SessionRecord,
  validateSessionId,
} from "@cocurdex/shared";
import type { AgentCatalog } from "../agents";
import type { PersonalAgentService } from "../personal";
import type { ProviderCredentials } from "../provider-credentials";
import type { AgentRuntimeManager, RuntimePersistence } from "../runtime";
import type { DaemonState } from "../state";
import type { SessionCommandQueue } from "./commands";
import { loadDispatchHistory } from "./dispatch-session-turn";
import type {
  SessionExecutionContext,
  SessionRuntimeMessage,
} from "./execution-types";
import type { SessionFollowUpQueue } from "./follow-up-queue";
import type { SessionRunCoordinator } from "./run-coordinator";

export interface SessionQueueDispatcherDeps {
  state: DaemonState;
  agents: Pick<AgentCatalog, "ensureAvailable">;
  personalAgents: Pick<PersonalAgentService, "personaForSession">;
  providerCredentials: Pick<ProviderCredentials, "forSession">;
  runtime: Pick<AgentRuntimeManager, "sendSessionMessage" | "emitAgentEvent">;
  sessionCommands: SessionCommandQueue;
  runs: Pick<SessionRunCoordinator, "hasActiveRun" | "activeRunId">;
  queuedFollowUps: SessionFollowUpQueue;
  isStopping(): boolean;
  getSessionExecutionContext(
    sessionId: string,
  ): Promise<SessionExecutionContext>;
  createRuntimePersistence(session: SessionRecord): Promise<RuntimePersistence>;
  acceptSessionMessage(
    command: SendSessionCommand,
    options?: { dequeued?: boolean },
  ): Promise<MessageRecord>;
  announceSessionsChanged(): void;
}

export class SessionQueueDispatcher {
  constructor(private readonly deps: SessionQueueDispatcherDeps) {}

  async resumeQueuedSession(sessionId: string) {
    validateSessionId(sessionId);
    return this.deps.sessionCommands.run(sessionId, () =>
      this.restoreQueuedSession(sessionId),
    );
  }

  private async restoreQueuedSession(sessionId: string) {
    if (this.deps.runs.hasActiveRun(sessionId) || this.deps.isStopping())
      return false;
    if (!(await this.deps.queuedFollowUps.load(sessionId))) return false;
    return this.dispatchNextQueuedInput(sessionId);
  }

  updateQueuedAgentInput(
    sessionId: string,
    messageId: string,
    content: string,
    attachments?: MessageAttachment[],
  ) {
    return this.deps.queuedFollowUps.update(
      sessionId,
      messageId,
      content,
      attachments,
    );
  }

  deleteQueuedAgentInput(sessionId: string, messageId: string) {
    return this.deps.queuedFollowUps.delete(sessionId, messageId);
  }

  async steerQueuedAgentInput(sessionId: string, messageId: string) {
    validateSessionId(sessionId);
    return this.deps.sessionCommands.run(sessionId, async () => {
      if (!this.deps.runs.hasActiveRun(sessionId)) {
        return this.promoteAndDispatchQueued(sessionId, messageId);
      }

      const { item, message: queuedMessage } =
        await this.deps.queuedFollowUps.requireInput(sessionId, messageId);

      const agent = await this.deps.agents.ensureAvailable(
        item.payload.session.agentType,
      );
      if (!agent.capabilities.supportsSteering) {
        throw new Error(
          `${agent.label} does not support steering active turns.`,
        );
      }

      const history = await loadDispatchHistory(
        this.deps.state,
        sessionId,
        messageId,
      );
      const persistence = await this.deps.createRuntimePersistence(
        item.payload.session,
      );
      const providerConfig = await this.deps.providerCredentials.forSession(
        (await this.deps.getSessionExecutionContext(sessionId)).session,
      );
      try {
        await this.deps.runtime.sendSessionMessage(
          {
            ...item.payload,
            content: queuedMessage.content,
            attachments: queuedMessage.attachments,
            delivery: "steer-active-run",
          },
          { ...persistence, history, providerConfig },
        );
      } catch (error) {
        if (error instanceof AgentSteeringUnavailableError) {
          this.deps.queuedFollowUps.promote(sessionId, messageId);
          if (!this.deps.runs.hasActiveRun(sessionId)) {
            await this.dispatchNextQueuedInput(sessionId);
          }
          return queuedMessage;
        }
        throw error;
      }

      const message = await this.deps.state.moveSteeredMessageToEnd(
        queuedMessage,
        this.deps.runs.activeRunId(sessionId),
      );
      await this.deps.state.deleteQueuedAgentInput(messageId);
      this.deps.queuedFollowUps.remove(sessionId, messageId);
      this.deps.runtime.emitAgentEvent({
        type: "message.completed",
        sessionId,
        message,
      });
      return message;
    });
  }

  async sendQueuedAgentInputNow(sessionId: string, messageId: string) {
    validateSessionId(sessionId);
    return this.deps.sessionCommands.run(sessionId, () =>
      this.promoteAndDispatchQueued(sessionId, messageId),
    );
  }

  private async promoteAndDispatchQueued(sessionId: string, messageId: string) {
    const { message } = await this.deps.queuedFollowUps.requireInput(
      sessionId,
      messageId,
    );

    if (this.deps.runs.hasActiveRun(sessionId)) {
      throw new ReasonError(
        "session.busy",
        "Cannot send a queued message while the current turn is running.",
      );
    }

    this.deps.queuedFollowUps.promote(sessionId, messageId);

    const dispatched = await this.dispatchNextQueuedInput(sessionId);
    if (!dispatched) {
      throw new Error(`Queued message ${messageId} could not be sent`);
    }
    return message;
  }

  async startNextQueuedFollowUp(sessionId: string) {
    return this.deps.sessionCommands.run(sessionId, () =>
      this.dispatchNextQueuedInput(sessionId),
    );
  }

  async dispatchNextQueuedInput(sessionId: string): Promise<boolean> {
    if (this.deps.isStopping()) return false;
    if (this.deps.runs.hasActiveRun(sessionId)) return false;

    const next = await this.takeQueuedTurnInput(sessionId);
    if (!next) return false;

    try {
      const userMessage = await this.deps.acceptSessionMessage(
        {
          sessionId,
          messageId: next.payload.messageId,
          createdAt: next.payload.createdAt,
          content: next.payload.content,
          attachments: next.payload.attachments,
          thinkingLevel: next.payload.thinkingLevel,
          delivery: next.payload.delivery,
          origin: next.payload.origin,
        },
        { dequeued: true },
      );
      await this.deps.state.deleteQueuedAgentInput(next.payload.messageId);
      this.deps.runtime.emitAgentEvent({
        type: "message.completed",
        sessionId,
        message: userMessage,
      });
      return true;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unknown queued input error";
      this.deps.runtime.emitAgentEvent({ type: "error", sessionId, message });
      return this.dispatchNextQueuedInput(sessionId);
    }
  }

  private async takeQueuedTurnInput(sessionId: string) {
    const next = this.deps.queuedFollowUps.take(sessionId);
    if (!next) return next;
    if (!this.deps.personalAgents.personaForSession(next.payload.session)) {
      return next;
    }
    let trigger = next;
    for (
      let following = this.deps.queuedFollowUps.peek(sessionId);
      following && (trigger.payload.attachments?.length ?? 0) === 0;
      following = this.deps.queuedFollowUps.peek(sessionId)
    ) {
      await this.foldQueuedInput(sessionId, trigger.payload.messageId);
      trigger = this.deps.queuedFollowUps.take(sessionId) ?? trigger;
    }
    return trigger;
  }

  private async foldQueuedInput(sessionId: string, messageId: string) {
    const message = await this.deps.state.getMessageById(messageId);
    if (!message) return;
    const moved = await this.deps.state.moveSteeredMessageToEnd(message, null);
    await this.deps.state.deleteQueuedAgentInput(messageId);
    this.deps.runtime.emitAgentEvent({
      type: "message.completed",
      sessionId,
      message: moved,
    });
  }

  async dispatchSteeringMessage(
    payload: SessionRuntimeMessage,
    userMessage: MessageRecord,
    providerConfig: AgentRuntimeProviderConfig | null,
  ) {
    try {
      const history = await this.deps.state.listMessagesBySessionId(
        payload.session.id,
      );
      const persistence = await this.deps.createRuntimePersistence(
        payload.session,
      );
      await this.deps.runtime.sendSessionMessage(
        {
          ...payload,
          content: userMessage.content,
          attachments: userMessage.attachments,
        },
        { ...persistence, history, providerConfig },
      );
    } catch (error) {
      if (error instanceof AgentSteeringUnavailableError) {
        await this.queueSteeringFallback(payload, userMessage);
        return;
      }
      const message =
        error instanceof Error ? error.message : "Unknown steering error";
      this.deps.runtime.emitAgentEvent({
        type: "error",
        sessionId: payload.session.id,
        message,
      });
    }
  }

  private async queueSteeringFallback(
    payload: SessionRuntimeMessage,
    userMessage: MessageRecord,
  ) {
    await this.deps.state.enqueueQueuedAgentInput({
      messageId: userMessage.id,
      sessionId: userMessage.sessionId,
      workspaceRootPath: payload.workspaceRootPath,
      thinkingLevel: payload.thinkingLevel,
      createdAt: userMessage.createdAt,
    });
    this.deps.queuedFollowUps.append(
      {
        ...payload,
        messageId: userMessage.id,
        createdAt: userMessage.createdAt,
      },
      { chronological: true },
    );
    this.deps.announceSessionsChanged();
    if (!this.deps.runs.hasActiveRun(payload.session.id)) {
      void this.startNextQueuedFollowUp(payload.session.id);
    }
  }
}
