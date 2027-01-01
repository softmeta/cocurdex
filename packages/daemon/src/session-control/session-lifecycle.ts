import { deleteAgentProviderSession } from "@cocurdex/agent-adapters";
import {
  type AgentId,
  type ArchiveSessionsResult,
  type ForkSessionPayload,
  isChatSession,
  isPersonalSession,
  type MessageRecord,
  messageAgentLookup,
  primaryWorkspaceRootPath,
  ReasonError,
  resolveSessionWorkingPath,
  type SessionRecord,
  type SetSessionPinnedPayload,
  validateSessionId,
} from "@cocurdex/shared";
import type { AgentCatalog } from "../agents";
import { logDaemonDiagnostic } from "../diagnostics";
import type { MemoryService } from "../memory";
import type { PersonalAgentService } from "../personal";
import type { AgentRuntimeManager } from "../runtime";
import type { ScriptRunModule } from "../script-run";
import type { DaemonState } from "../state";
import type { TeamModule } from "../team";
import type { WorkspaceChangeCoordinator } from "../workspace-changes";
import type { WorktreeLifecycle } from "../worktree-lifecycle";
import { selectArchivableRoots } from "./archive-selection";
import type { SessionCommandQueue } from "./commands";
import type { SessionExecutionContext } from "./execution-types";
import type { SessionFollowUpQueue } from "./follow-up-queue";
import { resolveForkPoint } from "./fork-point";
import { forkProviderThreads } from "./native-fork";
import type { SessionRunCoordinator } from "./run-coordinator";
import type { SessionRuntimeStates } from "./runtime-states";
import type { SessionConfigService } from "./session-config-service";

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

export interface SessionLifecycleDeps {
  state: DaemonState;
  agents: Pick<AgentCatalog, "ensureAvailable">;
  sessionConfig: Pick<SessionConfigService, "resolveSwitchedAgent">;
  personalAgents: Pick<PersonalAgentService, "ownsHomeSession">;
  team: Pick<TeamModule, "onLeadStopped">;
  scriptRuns: Pick<ScriptRunModule, "cancelForRequester">;
  memory: Pick<MemoryService, "saveSession">;
  runtime: Pick<
    AgentRuntimeManager,
    "getPendingInteractions" | "clearSessionPlan" | "forkProviderSession"
  >;
  sessionCommands: SessionCommandQueue;
  sessionRuntimeStates: SessionRuntimeStates;
  runs: Pick<SessionRunCoordinator, "hasActiveRun">;
  queuedFollowUps: Pick<SessionFollowUpQueue, "forget" | "has">;
  workspaceChanges: Pick<
    WorkspaceChangeCoordinator,
    "deleteSessionCheckpoints"
  >;
  worktrees: Pick<WorktreeLifecycle, "releaseSessionWorktree">;
  stopSessionTurn(sessionId: string): Promise<unknown>;
  disposeSessionRuntime(sessionId: string): Promise<void>;
  getSessionExecutionContext(
    sessionId: string,
  ): Promise<SessionExecutionContext>;
  announceSessionsChanged(): void;
}

export class SessionLifecycleService {
  constructor(private readonly deps: SessionLifecycleDeps) {}

  async archiveSession(sessionId: string) {
    const archived = await this.archiveSessionQuietly(sessionId);
    if (archived) this.deps.announceSessionsChanged();
    return archived;
  }

  private async archiveSessionQuietly(sessionId: string) {
    validateSessionId(sessionId);
    this.assertNotPersonalHome(sessionId);
    await this.deps.team.onLeadStopped(sessionId);
    await this.deps.scriptRuns.cancelForRequester(sessionId);
    const session = await this.deps.state.getSession(sessionId);
    if (session && isChatSession(session)) {
      void this.deps.memory.saveSession({ sessionId }, "ended");
    }
    return this.deps.sessionCommands.run(sessionId, async () => {
      await this.deps.stopSessionTurn(sessionId);
      this.deps.queuedFollowUps.forget(sessionId);
      return this.deps.state.archiveSession(sessionId);
    });
  }

  async restoreSession(sessionId: string) {
    const restored = await this.restoreSessionQuietly(sessionId);
    if (restored.length > 0) this.deps.announceSessionsChanged();
    return restored;
  }

  private async restoreSessionQuietly(sessionId: string) {
    validateSessionId(sessionId);
    return this.deps.sessionCommands.run(sessionId, () =>
      this.deps.state.restoreSession(sessionId),
    );
  }

  async archiveSessions(sessionIds: string[]): Promise<ArchiveSessionsResult> {
    sessionIds.forEach(validateSessionId);
    const pending = this.deps.runtime.getPendingInteractions();
    const waitingIds = new Set(
      [
        ...pending.permissions,
        ...pending.questions,
        ...pending.planApprovals,
      ].map((item) => item.sessionId),
    );
    const { rootIds, skippedCount } = selectArchivableRoots(
      await this.deps.state.listSessions(),
      sessionIds,
      (sessionId) =>
        waitingIds.has(sessionId) ||
        this.deps.runs.hasActiveRun(sessionId) ||
        this.deps.queuedFollowUps.has(sessionId),
    );
    const archivedSessionIds: string[] = [];
    for (const rootId of rootIds) {
      if (await this.archiveSessionQuietly(rootId)) {
        archivedSessionIds.push(rootId);
      }
    }
    if (archivedSessionIds.length > 0) {
      this.deps.announceSessionsChanged();
    }
    return { archivedSessionIds, skippedCount };
  }

  async restoreSessions(sessionIds: string[]) {
    sessionIds.forEach(validateSessionId);
    const restored: SessionRecord[] = [];
    for (const sessionId of new Set(sessionIds)) {
      restored.push(...(await this.restoreSessionQuietly(sessionId)));
    }
    if (restored.length > 0) {
      this.deps.announceSessionsChanged();
    }
    return restored;
  }

  async setSessionPeerInbound(sessionId: string, policy: "deliver" | "refuse") {
    validateSessionId(sessionId);
    return this.deps.sessionCommands.run(sessionId, async () => {
      const session = await this.deps.state.getSession(sessionId);
      if (!session)
        throw new ReasonError(
          "session.notFound",
          `Session ${sessionId} was not found`,
        );
      const updated: SessionRecord = {
        ...session,
        peerInbound: policy,
        updatedAt: new Date().toISOString(),
      };
      await this.deps.state.saveSession(updated);
      this.deps.announceSessionsChanged();
      return updated;
    });
  }

  private assertNotPersonalHome(sessionId: string) {
    if (this.deps.personalAgents.ownsHomeSession(sessionId)) {
      throw new ReasonError(
        "personalAgent.homeThread",
        "A personal agent's home thread cannot be removed",
      );
    }
  }

  async deleteSession(sessionId: string) {
    this.assertNotPersonalHome(sessionId);
    await this.removeSession(sessionId);
  }

  async removeSession(sessionId: string) {
    const session = await this.deps.state.getSession(sessionId);
    if (!session) {
      return;
    }
    if (isChatSession(session)) {
      try {
        await Promise.race([
          this.deps.memory.saveSession({ sessionId }, "ended"),
          new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 45_000);
            timer.unref?.();
          }),
        ]);
      } catch (error) {
        logDaemonDiagnostic("warn", "memory.deleteCaptureFailed", {
          error: errorMessage(error, "Unknown error"),
          sessionId,
        });
      }
    }
    this.deps.sessionRuntimeStates.forget(sessionId);
    await this.deps.team.onLeadStopped(sessionId);
    await this.deps.scriptRuns.cancelForRequester(sessionId);

    const providerSession = await this.deps.state.getProviderSession(
      sessionId,
      session.agentType,
    );
    const workspace = (await this.deps.state.listWorkspaces()).find(
      (candidate) => candidate.id === session.workspaceId,
    );
    const workspaceRootPath = workspace
      ? resolveSessionWorkingPath({
          workspaceRootPath: primaryWorkspaceRootPath(workspace),
          worktreePath: session.worktreePath,
        })
      : undefined;
    await this.deps.disposeSessionRuntime(sessionId);
    this.deps.runtime.clearSessionPlan(sessionId);

    if (providerSession?.providerSessionId) {
      await deleteAgentProviderSession(
        session.agentType,
        providerSession.providerSessionId,
      );
    }

    await this.deps.state.deleteSession(sessionId);
    await this.deps.workspaceChanges.deleteSessionCheckpoints(
      sessionId,
      workspaceRootPath,
    );
    await this.deps.worktrees.releaseSessionWorktree(session, workspace);
    this.deps.announceSessionsChanged();
  }

  async forkSession(payload: ForkSessionPayload): Promise<SessionRecord> {
    validateSessionId(payload.sessionId);
    const source = await this.deps.state.getSession(payload.sessionId);
    if (!source)
      throw new ReasonError(
        "session.notFound",
        `Session ${payload.sessionId} was not found`,
      );
    if (isChatSession(source))
      throw new Error("Chat sessions cannot be forked");
    const [messages, queuedInputs] = await Promise.all([
      this.deps.state.listMessagesBySessionId(source.id),
      this.deps.state.listQueuedAgentInputs(source.id),
    ]);
    const queuedIds = new Set(queuedInputs.map((input) => input.messageId));
    const settled = messages.filter((message) => !queuedIds.has(message.id));
    const runs = this.deps.state.listRunsBySessionId(source.id);
    const activeRun = this.deps.runs.hasActiveRun(source.id)
      ? [...runs].reverse().find((run) => run.status === "running")
      : undefined;
    const { included, userTurnCount } = resolveForkPoint({
      settled,
      throughMessageId: payload.throughMessageId,
      activeTriggerMessageId: activeRun?.triggerMessageId ?? null,
    });
    const now = new Date().toISOString();
    const forkId = crypto.randomUUID();
    const fork: SessionRecord = {
      ...source,
      id: forkId,
      title: payload.title?.trim() || source.title,
      sessionKind: isPersonalSession(source) ? "personal" : "main",
      parentSessionId: null,
      parentToolCallId: null,
      status: "idle",
      createdAt: now,
      updatedAt: now,
      lastMessageAt: included.at(-1)?.createdAt ?? null,
      archivedAt: null,
      importedProviderSessionId: null,
      importedAt: null,
    };
    const copies = included.map(
      (message): MessageRecord => ({
        ...message,
        id: crypto.randomUUID(),
        sessionId: forkId,
        runId: null,
        seq: undefined,
      }),
    );
    const agentOf = messageAgentLookup(runs);
    const sourceAgentTypes = [
      ...new Set(
        included.flatMap((message) => {
          const agent = agentOf(message);
          return agent ? [agent] : [];
        }),
      ),
    ];
    this.deps.state.createForkedSession(fork, copies, {
      id: crypto.randomUUID(),
      kind: "fork",
      sourceSessionId: source.id,
      targetSessionId: forkId,
      sourceMessageId: included.at(-1)?.id ?? null,
      sourceAgentTypes:
        sourceAgentTypes.length > 0 ? sourceAgentTypes : [source.agentType],
      targetAgentType: null,
      status: "pending",
      strategy: null,
      coveredMessageCount: 0,
      handoffText: null,
      consumedByMessageId: null,
      createdAt: now,
      consumedAt: null,
    });
    const { workspaceRootPath } = await this.deps.getSessionExecutionContext(
      source.id,
    );
    await forkProviderThreads(
      {
        getProviderSession: (sessionId, agentType) =>
          this.deps.state.getProviderSession(sessionId, agentType),
        saveProviderSession: (agentType, record) =>
          this.deps.state.saveProviderSession(agentType, record),
        forkProviderSession: (agentType, forkPayload) =>
          this.deps.runtime.forkProviderSession(agentType, forkPayload),
      },
      {
        sourceSessionId: source.id,
        targetSessionId: forkId,
        workspaceRootPath,
        userTurnCount,
        agentTypes: [source.agentType, ...sourceAgentTypes],
        messages: included,
        runs,
      },
    );
    this.deps.announceSessionsChanged();
    return fork;
  }

  async switchSessionAgent(sessionId: string, agentType: AgentId) {
    validateSessionId(sessionId);
    return this.deps.sessionCommands.run(sessionId, async () => {
      const session = await this.deps.state.getSession(sessionId);
      if (!session)
        throw new ReasonError(
          "session.notFound",
          `Session ${sessionId} was not found`,
        );
      if (session.archivedAt) {
        throw new ReasonError(
          "session.archived",
          "Restore the session before switching its agent",
        );
      }
      if (isChatSession(session)) {
        throw new Error("Chat sessions cannot switch agents");
      }
      this.assertNotPersonalHome(sessionId);
      if (session.agentType === agentType) return session;
      if (this.deps.runs.hasActiveRun(sessionId)) {
        throw new ReasonError(
          "session.busy",
          "Stop the session before switching its agent",
        );
      }
      const agent = await this.deps.agents.ensureAvailable(agentType);
      await this.deps.disposeSessionRuntime(sessionId);
      const updated: SessionRecord = {
        ...session,
        agentType,
        ...(await this.deps.sessionConfig.resolveSwitchedAgent(session, agent)),
        sessionModeId: null,
        updatedAt: new Date().toISOString(),
      };
      await this.deps.state.saveSession(updated);
      this.deps.announceSessionsChanged();
      return updated;
    });
  }

  async setSessionPinned(payload: SetSessionPinnedPayload) {
    validateSessionId(payload.sessionId);
    const pinnedAt = payload.pinned ? new Date().toISOString() : null;
    const session = await this.deps.state.setSessionPinned(
      payload.sessionId,
      pinnedAt,
    );
    if (session) {
      this.deps.announceSessionsChanged();
    }
    return session;
  }
}
