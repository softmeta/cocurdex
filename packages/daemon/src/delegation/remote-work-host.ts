import crypto from "node:crypto";
import type {
  AgentRoleRecord,
  DelegationCatalog,
  MessageAttachment,
  MessageOrigin,
  MessageRecord,
  RemoteWorkSendPayload,
  RemoteWorkStarted,
  RemoteWorkStartPayload,
  RemoteWorkStatus,
  RunRecord,
  SessionRecord,
  WorkReport,
  WorkspaceRecord,
} from "@cocurdex/shared";
import {
  delegationReportOutcome,
  isInterimTeamOutcome,
  REMOTE_WORK_FEATURES,
  renderDelegatedWorkBriefing,
} from "@cocurdex/shared";
import {
  archiveWorkSession,
  claimWorkSession,
  createWorkSession,
  followUpDelivery,
  handBackWorkSession,
  requireAssistantOwns,
  sessionTakenOver,
  type WorkSessionDependencies,
  workDelivered,
} from "./work-session";
import {
  buildCatalog,
  DelegationError,
  requirePrompt,
  resolveRole,
  resolveWorkspace,
  workState,
  workTitle,
} from "./work-targets";

export interface RemoteWorkSender {
  hostName: string;
  senderName: string;
}

export interface RemoteWorkHostDependencies extends WorkSessionDependencies {
  listWorkspaces(): Promise<WorkspaceRecord[]>;
  listRoles(): Promise<AgentRoleRecord[]>;
  getSession(sessionId: string): Promise<SessionRecord | null>;
  stopSession(sessionId: string): Promise<unknown>;
  changedFiles(sessionId: string): Promise<string[]>;
  /** Refuses attachments another computer names that are not files it uploaded here. */
  assertUploaded(attachments: readonly MessageAttachment[]): void;
  latestRun(sessionId: string): RunRecord | null;
  getRunReply(sessionId: string, runId: string): Promise<MessageRecord | null>;
  announceChanged(): void;
}

const MAX_STATUS_BATCH = 100;

function senderOrigin(sender: RemoteWorkSender): MessageOrigin {
  return {
    kind: "remoteHost",
    hostName: sender.hostName,
    senderName: sender.senderName,
  };
}

export class RemoteWorkHost {
  constructor(private readonly deps: RemoteWorkHostDependencies) {}

  reporting(sessionId: string) {
    return this.deps.reports.isEnrolled(sessionId);
  }

  recordReport(sessionId: string, report: WorkReport) {
    const run = this.deps.latestRun(sessionId);
    this.deps.reports.record(sessionId, run?.id ?? null, report);
  }

  async catalog(): Promise<DelegationCatalog> {
    const [workspaces, roles] = await Promise.all([
      this.deps.listWorkspaces(),
      this.deps.listRoles(),
    ]);
    return {
      ...buildCatalog(workspaces, roles, []),
      features: REMOTE_WORK_FEATURES,
    };
  }

  async start(
    payload: RemoteWorkStartPayload,
    sender: RemoteWorkSender,
  ): Promise<RemoteWorkStarted> {
    const prompt = requirePrompt(
      payload.prompt,
      "Describe the task to delegate.",
    );
    const attachments = payload.attachments ?? [];
    this.deps.assertUploaded(attachments);
    const workspaces = await this.deps.listWorkspaces();
    const workspace = resolveWorkspace(workspaces, payload.workspace);
    const role = payload.agentRole
      ? resolveRole(await this.deps.listRoles(), payload.agentRole)
      : null;
    const title = workTitle(prompt, payload.title);
    const session = await createWorkSession(this.deps, {
      workspaceId: workspace.id,
      agentRoleId: role?.id ?? null,
      title,
      isolateWorktree: payload.isolateWorktree === true,
      baseRef: payload.baseRef ?? null,
      mode: payload.mode ?? "edit",
    });
    try {
      this.deps.reports.enroll(session.id);
      await this.deps.sendSessionMessage({
        sessionId: session.id,
        messageId: crypto.randomUUID(),
        content: renderDelegatedWorkBriefing(sender.senderName, prompt, true),
        attachments,
        delivery: "start-new-run",
        origin: senderOrigin(sender),
      });
    } catch (error) {
      await this.deps.deleteSession?.(session.id).catch(() => undefined);
      throw error;
    }
    this.deps.announceChanged();
    return {
      sessionId: session.id,
      title: session.title,
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      agentType: session.agentType,
      agentRoleId: session.agentRoleId ?? null,
      worktreePath: session.worktreePath ?? null,
    };
  }

  async status(sessionIds: readonly string[]): Promise<RemoteWorkStatus[]> {
    const statuses: RemoteWorkStatus[] = [];
    for (const sessionId of new Set(sessionIds.slice(0, MAX_STATUS_BATCH))) {
      const session = await this.deps.getSession(sessionId);
      if (session) statuses.push(await this.describe(session));
    }
    return statuses;
  }

  async send(
    payload: RemoteWorkSendPayload,
    sender: RemoteWorkSender,
  ): Promise<RemoteWorkStatus> {
    const message = requirePrompt(payload.message, "The message is empty.");
    const session = await this.requireSession(payload.sessionId);
    await claimWorkSession(this.deps, session.id, payload.reclaim === true);
    const delivery = await followUpDelivery(
      this.deps,
      session,
      payload.delivery,
    );
    await this.deps.sendSessionMessage({
      sessionId: session.id,
      messageId: crypto.randomUUID(),
      content: renderDelegatedWorkBriefing(
        sender.senderName,
        message,
        this.deps.reports.isEnrolled(session.id),
      ),
      delivery,
      origin: senderOrigin(sender),
    });
    return {
      ...(await this.describe(session)),
      delivered: workDelivered(this.deps, session.id, delivery),
    };
  }

  async stop(target: { sessionId: string }): Promise<RemoteWorkStatus> {
    await this.requireSession(target.sessionId);
    await requireAssistantOwns(this.deps, target.sessionId);
    await this.deps.stopSession(target.sessionId);
    return this.describe(await this.requireSession(target.sessionId));
  }

  async handBack(target: { sessionId: string }): Promise<RemoteWorkStatus> {
    const session = await this.requireEnrolled(target.sessionId);
    await handBackWorkSession(this.deps, session.id);
    this.deps.announceChanged();
    return this.describe(session);
  }

  async archive(target: { sessionId: string }): Promise<RemoteWorkStatus> {
    const session = await this.requireEnrolled(target.sessionId);
    await archiveWorkSession(this.deps, session);
    return this.describe(await this.requireSession(target.sessionId));
  }

  private async requireEnrolled(sessionId: string) {
    const session = await this.requireSession(sessionId);
    if (!this.deps.reports.isEnrolled(session.id)) {
      throw new DelegationError(
        "work_not_found",
        "Only work started from another computer can be managed from there.",
      );
    }
    return session;
  }

  private async requireSession(sessionId: string) {
    const session = await this.deps.getSession(sessionId);
    if (!session) {
      throw new DelegationError(
        "work_not_found",
        "No work session on this computer has this id.",
      );
    }
    return session;
  }

  private async describe(session: SessionRecord): Promise<RemoteWorkStatus> {
    const active = this.deps.hasActiveRun(session.id);
    const run = this.deps.latestRun(session.id);
    const ended = run && run.status !== "running" ? run : null;
    const team = ended
      ? await this.deps.teamProgress(session.id, ended.endedAt ?? null)
      : null;
    const interim =
      ended !== null &&
      team?.working === true &&
      isInterimTeamOutcome(
        delegationReportOutcome(
          ended.status,
          this.deps.reports.forRun(session.id, ended.id),
        ),
      );
    const finished = interim ? null : ended;
    const reply = finished
      ? await this.deps.getRunReply(session.id, finished.id)
      : null;
    return {
      sessionId: session.id,
      title: session.title,
      state: workState(session, active || team?.working === true, run),
      waitingFor: this.deps.waitingFor(session.id),
      queuedBy: this.deps.queuedBy(session.id),
      stalledSince: this.deps.stalledSince(session.id),
      userTookOver: await sessionTakenOver(this.deps, session.id),
      updatedAt: session.updatedAt,
      latestRun: run
        ? {
            id: run.id,
            status: interim ? "running" : run.status,
            error: run.error ?? null,
          }
        : null,
      reply: reply?.content ?? null,
      report: finished
        ? this.deps.reports.forRun(session.id, finished.id)
        : null,
      unsummarized: finished !== null && team?.unsummarized === true,
      ...(finished
        ? {
            changedFiles: (await this.deps.changedFiles(session.id)).length > 0,
          }
        : {}),
    };
  }
}
