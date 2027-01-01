import { mkdir } from "node:fs/promises";
import path from "node:path";
import {
  type AgentRuntimeProviderConfig,
  isDelegatedSession,
  type MessageRecord,
  normalizeWorkspaceRootPaths,
  primaryWorkspaceRootPath,
  ReasonError,
  type RunSource,
  resolveSessionWorkingPath,
  type SendSessionCommand,
  type SessionRecord,
  validateSendSessionCommand,
  validateSessionId,
} from "@cocurdex/shared";
import type { AgentCatalog } from "../agents";
import type { DaemonDataService } from "../data-service";
import { logDaemonDiagnostic } from "../diagnostics";
import type { PeerMessagingService } from "../peer-messaging";
import type { ProviderCredentials } from "../provider-credentials";
import { SLOW_REQUEST_THRESHOLD_MS } from "../rpc-request-log";
import type { AgentRuntimeManager, RuntimePersistence } from "../runtime";
import type { ScriptRunModule } from "../script-run";
import type { DaemonState } from "../state";
import type { TeamModule, TeammateReportCommand } from "../team";
import type { WorkspaceChangeCoordinator } from "../workspace-changes";
import type { WorktreeLifecycle } from "../worktree-lifecycle";
import type { SessionCommandQueue } from "./commands";
import { dispatchSessionTurn } from "./dispatch-session-turn";
import type {
  SessionExecutionContext,
  SessionRuntimeMessage,
  SessionTurnOutcome,
} from "./execution-types";
import type { SessionFollowUpQueue } from "./follow-up-queue";
import { resolveRepeatedSend } from "./repeated-send";
import type { RunCapacity } from "./run-capacity";
import type { SessionRunCoordinator } from "./run-coordinator";
import { decideDelivery } from "./run-decisions";
import type { TurnStartContext } from "./turn-start-context";

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

export interface SessionTurnServiceDeps {
  state: DaemonState;
  agents: Pick<AgentCatalog, "ensureAvailable">;
  dataService: Pick<DaemonDataService, "linkAttachedIssues">;
  peerMessaging: Pick<PeerMessagingService, "noteHumanInput">;
  providerCredentials: Pick<ProviderCredentials, "forSession">;
  team: Pick<TeamModule, "onLeadStopped">;
  scriptRuns: Pick<ScriptRunModule, "cancelForRequester">;
  runtime: AgentRuntimeManager;
  workspaceChanges: WorkspaceChangeCoordinator;
  worktrees: WorktreeLifecycle;
  turnStart: TurnStartContext;
  sessionCommands: SessionCommandQueue;
  runs: SessionRunCoordinator;
  runCapacity: RunCapacity;
  queuedFollowUps: SessionFollowUpQueue;
  /** Whether an assistant delegated the session, here or from a paired computer. */
  isAssistantWork(sessionId: string): boolean;
  /** The user wrote in assistant work again, which ends an earlier hand-back. */
  endHandBack(sessionId: string): void;
  personaIdForSession?(session: SessionRecord): string | null;
  isStopping(): boolean;
  dispatchSteeringMessage(
    payload: SessionRuntimeMessage,
    userMessage: MessageRecord,
    providerConfig: AgentRuntimeProviderConfig | null,
  ): Promise<void>;
  announceSessionsChanged(): void;
}

export class SessionTurnService {
  constructor(private readonly deps: SessionTurnServiceDeps) {}

  async sendSessionMessage(command: SendSessionCommand) {
    validateSendSessionCommand(command);
    if (!command.origin) {
      this.deps.peerMessaging.noteHumanInput(command.sessionId);
    }
    return this.submitSessionMessage(command);
  }

  async deliverTeammateReport(report: TeammateReportCommand) {
    const sender = await this.deps.state.getSession(report.fromSessionId);
    const hold = report.delivery === "hold";
    return this.submitSessionMessage(
      {
        sessionId: report.toSessionId,
        messageId: report.messageId,
        content: report.content,
        delivery:
          report.delivery === "hold" ? "queue-after-run" : report.delivery,
        origin: {
          kind: "peer",
          sessionId: report.fromSessionId,
          sessionTitle: sender?.title ?? report.fromSessionId,
        },
      },
      { hold },
    );
  }

  submitSessionMessage(command: SendSessionCommand, { hold = false } = {}) {
    const submittedAt = performance.now();
    return this.deps.sessionCommands.run(command.sessionId, async () => {
      const startedAt = performance.now();
      const existing = await this.deps.state.getMessageById(command.messageId);
      if (existing) return resolveRepeatedSend(existing, command);
      const accepted = await this.acceptSessionMessage(command, { hold });
      await this.deps.dataService.linkAttachedIssues(
        command.sessionId,
        command.attachments,
      );
      const acceptedAt = performance.now();
      if (acceptedAt - submittedAt >= SLOW_REQUEST_THRESHOLD_MS) {
        logDaemonDiagnostic("warn", "session.sendSlow", {
          sessionId: command.sessionId,
          queuedMs: Math.round(startedAt - submittedAt),
          acceptMs: Math.round(acceptedAt - startedAt),
        });
      }
      return accepted;
    });
  }

  async acceptSessionMessage(
    command: SendSessionCommand,
    { dequeued = false, hold = false } = {},
  ) {
    let payload: SessionRuntimeMessage = {
      ...command,
      ...(await this.getSessionExecutionContext(command.sessionId)),
    };
    if (this.deps.isStopping()) throw new Error("Daemon is shutting down");
    const providerConfig = await this.deps.providerCredentials.forSession(
      payload.session,
    );
    if (this.deps.isStopping()) throw new Error("Daemon is shutting down");
    const sessionId = payload.session.id;
    const decision = decideDelivery({
      requested: payload.delivery,
      hasActiveRun: this.deps.runs.hasActiveRun(sessionId),
      fromPeer: payload.origin?.kind === "peer",
      hold,
    });
    if (decision.kind === "reject") {
      throw new ReasonError(
        decision.reason === "active-run" ? "session.busy" : "session.idle",
        decision.reason === "active-run"
          ? `Session ${sessionId} already has an active turn`
          : `Session ${sessionId} has no active turn`,
      );
    }
    if (decision.kind === "start") {
      payload = { ...payload, delivery: "start-new-run" };
    }
    const source = this.runSource(payload);
    const { runCapacity, queuedFollowUps } = this.deps;
    // Earlier instructions still waiting for a slot come first.
    const behindQueue =
      decision.kind === "start" &&
      !dequeued &&
      source === "assistant" &&
      (await queuedFollowUps.load(sessionId));
    const admission =
      decision.kind === "start" && !dequeued && !behindQueue
        ? await runCapacity.admit(payload.session, source)
        : null;
    if (admission?.admit) {
      try {
        return await this.startAcceptedMessage(payload, providerConfig, false);
      } finally {
        runCapacity.settle(sessionId);
      }
    }
    const heldForCapacity = behindQueue || admission !== null;

    if (decision.kind === "steer") {
      const agent = await this.deps.agents.ensureAvailable(
        payload.session.agentType,
      );
      if (!agent.capabilities.supportsSteering) {
        throw new Error(
          `${agent.label} does not support steering active turns.`,
        );
      }
      payload = await this.refreshSessionWorkingPath(payload);
      const createdMessage: MessageRecord = {
        ...this.createUserMessage(payload),
        runId: this.deps.runs.activeRunId(sessionId),
      };
      const userMessage = await this.deps.state.saveUserMessage(createdMessage);
      await this.takeOverAssistantWork(payload);
      this.deps.announceSessionsChanged();
      void this.deps.runs.track(
        this.deps.dispatchSteeringMessage(payload, userMessage, providerConfig),
      );
      return userMessage;
    }

    if (decision.kind === "queue" || heldForCapacity) {
      await this.deps.agents.ensureAvailable(payload.session.agentType);
      if (!hold) await this.deps.queuedFollowUps.load(sessionId);
      payload = await this.refreshSessionWorkingPath(payload);
      const createdMessage = this.createUserMessage(payload);
      const userMessage = await this.deps.state.saveQueuedUserMessage(
        createdMessage,
        {
          messageId: createdMessage.id,
          sessionId: createdMessage.sessionId,
          workspaceRootPath: payload.workspaceRootPath,
          thinkingLevel: payload.thinkingLevel,
          createdAt: createdMessage.createdAt,
        },
      );
      this.deps.queuedFollowUps.append(
        {
          ...payload,
          messageId: userMessage.id,
          createdAt: userMessage.createdAt,
        },
        { onlyIfLoaded: hold },
      );
      await this.takeOverAssistantWork(payload);
      if (heldForCapacity) {
        runCapacity.hold(
          sessionId,
          admission?.limit ?? runCapacity.limitOn(sessionId),
        );
        runCapacity.startWaiting();
      }
      this.deps.announceSessionsChanged();
      return userMessage;
    }

    return this.startAcceptedMessage(payload, providerConfig, dequeued);
  }

  private runSource(payload: SessionRuntimeMessage): RunSource {
    if (!payload.origin) return "user";
    if (isDelegatedSession(payload.session)) return "childAgent";
    return this.deps.isAssistantWork(payload.session.id) ? "assistant" : "user";
  }

  /** What the user writes takes the session over, so nothing the assistant left waiting runs after it. */
  private async takeOverAssistantWork(payload: SessionRuntimeMessage) {
    const sessionId = payload.session.id;
    if (payload.origin || !this.deps.isAssistantWork(sessionId)) return;
    this.deps.endHandBack(sessionId);
    this.deps.runCapacity.release(
      sessionId,
      new Error("The user took the session over"),
    );
    await this.withdrawAssistantInputs(sessionId);
  }

  /** Instructions that will not run stay readable in the transcript. */
  private async withdrawAssistantInputs(sessionId: string) {
    const queued = await this.deps.state.listQueuedMessages(sessionId);
    for (const { message } of queued) {
      if (!message.origin) continue;
      await this.deps.state.deleteQueuedAgentInput(message.id);
      this.deps.queuedFollowUps.remove(sessionId, message.id);
      this.deps.runtime.emitAgentEvent({
        type: "message.completed",
        sessionId,
        message,
      });
    }
  }

  private async startAcceptedMessage(
    accepted: SessionRuntimeMessage,
    providerConfig: RuntimePersistence["providerConfig"],
    dequeued: boolean,
  ) {
    const sessionId = accepted.session.id;
    await this.deps.agents.ensureAvailable(accepted.session.agentType);
    if (!dequeued) {
      await this.deps.queuedFollowUps.load(sessionId);
    }
    const payload = await this.refreshSessionWorkingPath(accepted);
    const createdMessage = this.createUserMessage(payload);
    if (dequeued) {
      await this.deps.state.moveMessageToEnd(createdMessage.id, sessionId);
    }
    const savedMessage = await this.deps.state.saveUserMessage(createdMessage);
    if (!dequeued) await this.takeOverAssistantWork(payload);
    this.deps.announceSessionsChanged();
    return this.startSessionRun(payload, savedMessage, providerConfig);
  }

  async startSessionRun(
    payload: SessionRuntimeMessage,
    savedMessage: MessageRecord,
    providerConfig: RuntimePersistence["providerConfig"],
  ) {
    const sessionId = payload.session.id;
    const persistence: RuntimePersistence = {
      ...(await this.createRuntimePersistence(payload.session)),
      providerConfig,
    };
    if (this.deps.isStopping()) throw new Error("Daemon is shutting down");
    const run = await this.deps.runs.start(
      sessionId,
      savedMessage.id,
      payload.session.agentType,
    );
    await this.deps.runCapacity.armDeadline(payload.session, run.runId);
    const userMessage: MessageRecord = { ...savedMessage, runId: run.runId };
    try {
      this.deps.runtime.createSessionRuntime(payload, persistence);
    } catch (error) {
      await this.deps.runs.settle(run, {
        kind: "rejected",
        error: errorMessage(error, "Unknown agent runtime error"),
      });
      throw error;
    }

    void this.deps.runs.track(
      dispatchSessionTurn({
        state: this.deps.state,
        runtime: this.deps.runtime,
        workspaceChanges: this.deps.workspaceChanges,
        worktrees: this.deps.worktrees,
        payload,
        userMessage,
        signal: run.signal,
        persistence,
        prepareStartContext: (session, message, history, nextPersistence) =>
          this.deps.turnStart.prepare(
            session,
            message,
            history,
            nextPersistence,
          ),
      }).then(
        (message) => this.deps.runs.settle(run, { kind: "resolved", message }),
        (error: unknown) => {
          const message = errorMessage(error, "Unknown agent runtime error");
          logDaemonDiagnostic("error", "session.backgroundSendFailed", {
            agentType: payload.session.agentType,
            error: message,
            sessionId,
          });
          this.deps.runtime.emitAgentEvent({
            type: "error",
            sessionId,
            message,
          });
          return this.deps.runs.settle(run, {
            kind: "rejected",
            error: message,
          });
        },
      ),
    );

    return userMessage;
  }

  async waitForSessionTurn(
    sessionId: string,
  ): Promise<SessionTurnOutcome | null> {
    try {
      await this.deps.runCapacity.whenAdmitted(sessionId);
    } catch {
      return { status: "cancelled" };
    }
    return this.deps.runs.outcomeOf(sessionId);
  }

  async expireRun(sessionId: string, runId: string, reason: string) {
    await this.deps.sessionCommands.run(sessionId, async () => {
      if (!(await this.deps.runs.expire(sessionId, runId, reason))) return;
      await this.deps.workspaceChanges.failTurn(sessionId, "interrupted");
      await this.deps.runtime.cancelSessionTurn(sessionId);
    });
  }

  async stopSession(sessionId: string) {
    validateSessionId(sessionId);
    await this.deps.scriptRuns.cancelForRequester(sessionId);
    return this.deps.sessionCommands.run(sessionId, () =>
      this.stopSessionTurn(sessionId),
    );
  }

  async stopSessionWork(sessionId: string) {
    validateSessionId(sessionId);
    await this.deps.team.onLeadStopped(sessionId);
    return this.stopSession(sessionId);
  }

  async stopTeammateSession(
    sessionId: string,
    { discardQueued }: { discardQueued: boolean },
  ) {
    await this.stopSession(sessionId);
    if (!discardQueued) return;
    await this.deps.sessionCommands.run(sessionId, async () => {
      const inputs = await this.deps.state.listQueuedAgentInputs(sessionId);
      for (const input of inputs) {
        await this.deps.state.deleteQueuedUserMessage(input.messageId);
      }
      this.deps.queuedFollowUps.forget(sessionId);
      if (inputs.length > 0) {
        this.deps.announceSessionsChanged();
      }
    });
  }

  async stopSessionTurn(sessionId: string) {
    if (
      this.deps.runCapacity.isHeld(sessionId) &&
      this.deps.isAssistantWork(sessionId)
    ) {
      await this.withdrawAssistantInputs(sessionId);
    }
    this.deps.runCapacity.release(sessionId, new Error("Session was stopped"));
    const stopped = this.deps.runs.stop(sessionId);
    await this.deps.workspaceChanges.failTurn(sessionId, "interrupted");
    await Promise.all([
      stopped,
      this.deps.runtime.cancelSessionTurn(sessionId),
    ]);
    return null;
  }

  async disposeSessionRuntime(sessionId: string) {
    this.deps.runCapacity.release(sessionId, new Error("Session was closed"));
    const stopped = this.deps.runs.stop(sessionId);
    this.deps.queuedFollowUps.forget(sessionId);
    await Promise.all([
      stopped,
      this.deps.runtime.disposeSessionRuntime(sessionId),
    ]);
  }

  async createRuntimePersistence(
    session: Pick<SessionRecord, "id" | "agentType">,
  ): Promise<RuntimePersistence> {
    const { agentType, id: sessionId } = session;
    const providerSession = await this.deps.state.getProviderSession(
      sessionId,
      agentType,
    );

    return {
      providerSession,
      onProviderSessionUpdate: (nextProviderSession) => {
        if (!nextProviderSession) {
          void this.deps.state.clearProviderSession(sessionId, agentType);
          return;
        }
        void this.deps.state.saveProviderSession(
          agentType,
          nextProviderSession,
        );
      },
    };
  }

  async getSessionExecutionContext(
    sessionId: string,
  ): Promise<SessionExecutionContext> {
    validateSessionId(sessionId);
    const session = await this.deps.state.getSession(sessionId);
    if (!session)
      throw new ReasonError(
        "session.notFound",
        `Session ${sessionId} was not found`,
      );
    if (session.archivedAt)
      throw new ReasonError(
        "session.archived",
        "Restore the session before sending messages",
      );
    return { session, ...(await this.requireWorkspacePaths(sessionId)) };
  }

  async refreshSessionWorkingPath(
    payload: SessionRuntimeMessage,
  ): Promise<SessionRuntimeMessage> {
    return {
      ...payload,
      ...(await this.requireWorkspacePaths(payload.session.id)),
    };
  }

  async requireWorkspacePaths(sessionId: string) {
    const session = await this.deps.state.getSession(sessionId);
    if (!session) {
      throw new ReasonError(
        "session.notFound",
        `Session ${sessionId} was not found`,
      );
    }
    const workspace = (await this.deps.state.listWorkspaces()).find(
      (candidate) => candidate.id === session.workspaceId,
    );
    if (!workspace) {
      throw new Error(`Workspace ${session.workspaceId} not found`);
    }
    const baseRootPath = primaryWorkspaceRootPath(workspace);
    const personaId = this.deps.personaIdForSession?.(session) ?? null;
    if (personaId) {
      const personaDir = path.join(baseRootPath, personaId);
      await mkdir(personaDir, { recursive: true });
      return {
        workspaceRootPath: personaDir,
        workspaceRootPaths: normalizeWorkspaceRootPaths([
          personaDir,
          ...workspace.rootPaths,
        ]),
      };
    }
    const workspaceRootPath = resolveSessionWorkingPath({
      workspaceRootPath: baseRootPath,
      worktreePath: session.worktreePath,
    });
    return {
      workspaceRootPath,
      workspaceRootPaths: normalizeWorkspaceRootPaths([
        ...workspace.rootPaths,
        workspaceRootPath,
      ]),
    };
  }

  private createUserMessage(payload: SessionRuntimeMessage): MessageRecord {
    return {
      id: payload.messageId,
      sessionId: payload.session.id,
      role: "user",
      content: payload.content.trim(),
      attachments: payload.attachments ?? [],
      createdAt: payload.createdAt ?? new Date().toISOString(),
      ...(payload.origin ? { origin: payload.origin } : {}),
    };
  }
}
