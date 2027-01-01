import crypto from "node:crypto";
import type { DelegationRepository, DelegationRow } from "@cocurdex/db";
import {
  type AgentEvent,
  type AgentRoleRecord,
  type AssistantEvent,
  type ContinuedWork,
  DELEGATED_REPLY_MAX_LENGTH,
  type DelegatedWorkRecord,
  type DelegationCatalog,
  type DelegationCatalogQuery,
  type DelegationReportOutcome,
  type DocumentAttachment,
  decideRequesterReport,
  delegatedWorkReportMessageId,
  delegationReportOutcome,
  type ImageAttachment,
  isInterimTeamOutcome,
  type MessageAttachment,
  type MessageOrigin,
  type MessageRecord,
  type RemoteWorkFeature,
  type RunRecord,
  type RunStatus,
  renderDelegatedWorkBriefing,
  renderDelegatedWorkReport,
  renderWorkPrompt,
  runFailureKind,
  type SendDelegatedWorkPayload,
  type SendSessionCommand,
  type SessionRecord,
  type StartDelegatedWorkPayload,
  type TeamTemplateRecord,
  type WorkReport,
  type WorkspaceRecord,
} from "@cocurdex/shared";
import type { WorkGoal, WorkGoals } from "../goals";
import type { RemoteWorkGateway } from "./remote-work-gateway";
import { RemoteWorkWatcher } from "./remote-work-watcher";
import { pickAttachments, remoteAttachments } from "./work-attachments";
import { WorkRecovery } from "./work-recovery";
import {
  archiveWorkSession,
  claimWorkSession,
  createWorkSession,
  followUpDelivery,
  handBackWorkSession,
  requireAssistantOwns,
  sessionTakenOver,
  takenOverError,
  type WorkSessionDependencies,
  workDelivered,
} from "./work-session";
import {
  buildCatalog,
  DelegationError,
  requirePrompt,
  resolveHost,
  resolveRole,
  resolveTemplate,
  resolveWorkspace,
  workState,
  workTitle,
} from "./work-targets";

export { DelegationError } from "./work-targets";

export interface DelegationPersona {
  id: string;
  name: string;
  homeSessionId: string;
}

export interface DelegationIssue {
  id: string;
  identifier: string;
}

export interface DelegationIssues {
  resolve(ref: string): Promise<DelegationIssue | null>;
  attach(issueId: string, sessionId: string): Promise<void>;
  comment(sessionId: string, body: string): Promise<void>;
  /** For work on a paired computer, which no local session stands for. */
  commentOn(issueId: string, body: string, sessionId: string): Promise<void>;
}

export interface DelegationModuleDependencies extends WorkSessionDependencies {
  repository: DelegationRepository;
  issues: DelegationIssues;
  goals: WorkGoals;
  getPersona(personaId: string): Promise<DelegationPersona | null>;
  getSession(sessionId: string): Promise<SessionRecord | null>;
  listWorkspaces(): Promise<WorkspaceRecord[]>;
  listRoles(): Promise<AgentRoleRecord[]>;
  listTemplates(): Promise<TeamTemplateRecord[]>;
  createTeam(input: {
    leadSessionId: string;
    templateId: string;
  }): Promise<unknown>;
  submitReport(
    command: SendSessionCommand,
    options: { hold: boolean },
  ): Promise<MessageRecord>;
  stopSession(sessionId: string): Promise<unknown>;
  latestRun(sessionId: string): RunRecord | null;
  getRunReply(sessionId: string, runId: string): Promise<MessageRecord | null>;
  getMessage(messageId: string): Promise<MessageRecord | null>;
  leadOf(sessionId: string): Promise<string | null>;
  /** What the user wrote to start the session's running turn; null when an event started it. */
  userTurnMessage(sessionId: string): Promise<MessageRecord | null>;
  listMessages(sessionId: string): Promise<MessageRecord[]>;
  /** Files the session's tool calls changed. */
  changedFiles(sessionId: string): Promise<string[]>;
  remote?: RemoteWorkGateway;
  remotePollIntervalMs?: number;
  /** Calls of the run that failed or were refused, newest last. */
  failedCalls(sessionId: string, runId: string): Promise<string[]>;
  background: ReportBackground;
  /** Whether the run called any tool. */
  acted(sessionId: string, runId: string): Promise<boolean>;
  /** Agent roles the user lets the assistant's work move to. */
  relayRoles(personaId: string): readonly string[];
  hasOpenRequest(sessionId: string): boolean;
  onRelayed?(personaId: string): void;
  onStarted?(personaId: string): void;
  retryDelaysMs?: readonly number[];
  track(work: Promise<unknown>): void;
  onReportFailed(error: unknown): void;
  onStopFailed(error: unknown): void;
  announceChanged(): void;
  now?(): string;
}

/** Takes reports out of the conversation with the user. */
export interface ReportBackground {
  knows(reportId: string): boolean;
  handles(personaId: string): boolean;
  add(event: Omit<AssistantEvent, "createdAt">): void;
  tell(
    event: Omit<AssistantEvent, "createdAt" | "urgent">,
    message: string,
  ): Promise<void>;
}

interface FinishedTurn {
  workSessionId: string;
  title: string;
  run: { id: string; status: RunStatus; error: string | null };
  reply: string | null;
  report: WorkReport | null;
  changedFiles: boolean;
  host: { id: string; name: string } | null;
  unsummarized: boolean;
  problems: string[];
}

const LIST_LIMIT = 50;
const LIST_REFRESH_WAIT_MS = 3_000;

export class DelegationModule {
  private reports: Promise<void> = Promise.resolve();
  private readonly watcher: RemoteWorkWatcher | null;
  /** The latest result of each team lead whose team is still working. */
  private readonly interim = new Map<string, FinishedTurn>();
  private readonly recovery: WorkRecovery;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(private readonly deps: DelegationModuleDependencies) {
    this.recovery = new WorkRecovery({
      acted: deps.acted,
      listRoles: deps.listRoles,
      relayRoles: deps.relayRoles,
      getSession: deps.getSession,
      rows: (personaId) =>
        deps.repository.listByPersona(personaId, Number.MAX_SAFE_INTEGER),
      retryDelaysMs: deps.retryDelaysMs,
    });
    const remote = deps.remote;
    this.watcher = remote
      ? new RemoteWorkWatcher({
          rows: () => deps.repository.listRemote(),
          fetch: (hostId, sessionIds) => remote.status(hostId, sessionIds),
          report: (row, status) =>
            this.report(
              row,
              {
                workSessionId: row.workSessionId,
                title: status.title,
                run: status.latestRun ?? {
                  id: "",
                  status: "interrupted",
                  error: null,
                },
                reply: status.reply,
                report: status.report ?? null,
                changedFiles: status.changedFiles ?? true,
                host: row.remote
                  ? { id: row.remote.hostId, name: row.remote.hostName }
                  : null,
                unsummarized: status.unsummarized === true,
                problems: [],
              },
              false,
            ),
          onChanged: () => deps.announceChanged(),
          onFailed: (error) => deps.onReportFailed(error),
          intervalMs: deps.remotePollIntervalMs,
        })
      : null;
  }

  async catalog(
    query: DelegationCatalogQuery = {},
  ): Promise<DelegationCatalog> {
    const hosts = this.hosts();
    if (query.host) {
      const host = this.requireHost(query.host);
      const catalog = await this.remoteCall(host, (remote) =>
        remote.catalog(host.hostId),
      );
      return { ...catalog, hosts };
    }
    const [workspaces, roles, templates] = await Promise.all([
      this.deps.listWorkspaces(),
      this.deps.listRoles(),
      this.deps.listTemplates(),
    ]);
    return {
      ...buildCatalog(workspaces, roles, templates),
      ...(hosts.length > 0 ? { hosts } : {}),
    };
  }

  /**
   * `turnOf` is the assistant session whose turn delegates: unless the payload says otherwise, the
   * message the user wrote there goes along with its attachments.
   */
  async start(
    payload: StartDelegatedWorkPayload,
    {
      turnOf = null,
      relayOf = null,
      worktreePath = null,
    }: {
      turnOf?: string | null;
      relayOf?: string | null;
      worktreePath?: string | null;
    } = {},
  ): Promise<DelegatedWorkRecord> {
    const task = requirePrompt(
      payload.prompt,
      "Describe the task to delegate.",
    );
    const mode = payload.mode ?? "edit";
    if (payload.teamTemplate && mode !== "edit") {
      throw new DelegationError(
        "mode_and_template",
        "A team works in edit mode; pick an agent role to inspect or plan.",
      );
    }
    if (payload.agentRole && payload.teamTemplate) {
      throw new DelegationError(
        "role_and_template",
        "Pass either an agent role or a team template, not both.",
      );
    }
    const persona = await this.requirePersona(payload.personaId);
    const asked = turnOf ? await this.deps.userTurnMessage(turnOf) : null;
    const attachments = payload.attachments
      ? pickAttachments(
          payload.attachments,
          await this.deps.listMessages(persona.homeSessionId),
        )
      : (asked?.attachments ?? []);
    const title = workTitle(task, payload.title);
    const prompt = renderWorkPrompt({
      prompt: task,
      userWords: payload.userWords ?? asked?.content ?? null,
      continues: payload.fromSessionId
        ? await this.continuedWork(persona.id, payload.fromSessionId)
        : null,
    });
    const issueId = payload.issue
      ? (await this.requireIssue(payload.issue)).id
      : await this.deps.goals.find(
          payload,
          payload.fromSessionId
            ? (this.deps.repository.get(payload.fromSessionId)?.goalIssueId ??
                null)
            : null,
        );
    if (payload.host) {
      return this.startRemote(
        { ...payload, title },
        persona,
        prompt,
        attachments,
        issueId,
      );
    }
    const workspace = resolveWorkspace(
      await this.deps.listWorkspaces(),
      payload.workspace,
    );
    const role = payload.agentRole
      ? resolveRole(await this.deps.listRoles(), payload.agentRole)
      : null;
    const template = payload.teamTemplate
      ? resolveTemplate(await this.deps.listTemplates(), payload.teamTemplate)
      : null;
    const session = await createWorkSession(this.deps, {
      workspaceId: workspace.id,
      agentRoleId: role?.id ?? template?.members[0]?.agentRoleId ?? null,
      title,
      isolateWorktree: payload.isolateWorktree === true,
      baseRef: payload.baseRef ?? null,
      worktreePath,
      mode,
    });
    let goal: WorkGoal | null = null;
    let inserted = false;
    try {
      goal = await this.deps.goals.begin({
        payload,
        issueId,
        title,
        workspaceId: workspace.id,
        actor: assistantActor(persona),
      });
      const row: DelegationRow = {
        workSessionId: session.id,
        personaId: persona.id,
        requesterSessionId: persona.homeSessionId,
        teamTemplateId: template?.id ?? null,
        createdAt: this.now(),
        remote: null,
        nextStep: payload.nextStep?.trim() || null,
        goalIssueId: goal.goal ? goal.ref.issueId : null,
        relayOf,
        agentPinned: payload.pinAgent === true,
      };
      if (template) {
        await this.deps.createTeam({
          leadSessionId: session.id,
          templateId: template.id,
        });
      }
      this.deps.repository.insert(row);
      inserted = true;
      await this.deps.issues.attach(goal.ref.issueId, session.id);
      await this.deps.sendSessionMessage({
        sessionId: session.id,
        messageId: crypto.randomUUID(),
        content: renderDelegatedWorkBriefing(
          persona.name,
          withBriefing(prompt, goal),
          true,
        ),
        attachments,
        delivery: "start-new-run",
        origin: this.personaOrigin(persona),
      });
      this.deps.onStarted?.(persona.id);
      this.deps.announceChanged();
      return {
        ...(await this.describe(row, session, [workspace])),
        ...similarTo(goal),
      };
    } catch (error) {
      if (inserted) this.deps.repository.delete(session.id);
      await this.deps.deleteSession?.(session.id).catch(() => undefined);
      if (goal) await this.deps.goals.undo(goal).catch(() => undefined);
      throw error;
    }
  }

  async list(personaId: string): Promise<DelegatedWorkRecord[]> {
    await this.requirePersona(personaId);
    await this.refreshRemote();
    return this.known(personaId);
  }

  /** The persona's work as this computer knows it now, without asking paired computers. */
  async known(personaId: string): Promise<DelegatedWorkRecord[]> {
    return this.describeRows(
      this.deps.repository.listByPersona(personaId, LIST_LIMIT),
      await this.deps.listWorkspaces(),
    );
  }

  private async describeRows(
    rows: readonly DelegationRow[],
    workspaces: readonly WorkspaceRecord[],
  ) {
    const records: DelegatedWorkRecord[] = [];
    for (const row of rows) {
      if (row.remote) {
        records.push(await this.describeRemote(row));
        continue;
      }
      const session = await this.deps.getSession(row.workSessionId);
      if (!session) {
        this.deps.repository.delete(row.workSessionId);
        continue;
      }
      records.push(await this.describe(row, session, workspaces));
    }
    return records;
  }

  async workOf(issueId: string): Promise<DelegatedWorkRecord[]> {
    const rows = this.deps.repository.listByGoal(issueId);
    if (rows.length === 0) return [];
    return this.describeRows(rows, await this.deps.listWorkspaces());
  }

  /**
   * `reclaimFrom` is the assistant session whose turn asks to continue work the user took over;
   * only a turn the user started may do that. `byUser` passes on what the user said elsewhere.
   */
  async send(
    payload: SendDelegatedWorkPayload,
    {
      reclaimFrom = null,
      byUser = false,
    }: { reclaimFrom?: string | null; byUser?: boolean } = {},
  ): Promise<DelegatedWorkRecord> {
    const message = requirePrompt(payload.message, "The message is empty.");
    const row = this.requireRow(payload);
    const reclaim = reclaimFrom !== null || byUser;
    if (
      reclaimFrom !== null &&
      !(await this.deps.userTurnMessage(reclaimFrom))
    ) {
      throw new DelegationError(
        "reclaim_needs_user",
        "Only the user can return a session they took over, by asking for it in this conversation.",
      );
    }
    const persona = await this.requirePersona(payload.personaId);
    if (row.remote) {
      const host = this.requireHost(row.remote.hostId);
      if (!reclaim) this.requireRemoteOwned(row);
      const requested = payload.delivery ?? "auto";
      if (requested !== "auto") {
        await this.requireFeatures(host, ["delivery"]);
      }
      const status = await this.remoteCall(host, (remote) =>
        remote.send(host.hostId, {
          sessionId: row.workSessionId,
          message,
          ...(reclaim ? { reclaim } : {}),
          ...(requested === "auto" ? {} : { delivery: requested }),
          requesterName: persona.name,
        }),
      );
      this.watcher?.remember(status);
      await this.followedUp(row, persona, payload.nextStep);
      return {
        ...(await this.describeRemote(row)),
        ...(status.delivered ? { delivered: status.delivered } : {}),
      };
    }
    const session = await this.requireSession(row);
    await claimWorkSession(this.deps, session.id, reclaim);
    const delivery = await followUpDelivery(
      this.deps,
      session,
      payload.delivery ?? "auto",
    );
    await this.deps.sendSessionMessage({
      sessionId: session.id,
      messageId: crypto.randomUUID(),
      content: renderDelegatedWorkBriefing(persona.name, message, true),
      delivery,
      origin: this.personaOrigin(persona),
    });
    await this.followedUp(row, persona, payload.nextStep);
    return {
      ...(await this.describe(row, session, await this.deps.listWorkspaces())),
      delivered: workDelivered(this.deps, session.id, delivery),
    };
  }

  private async followedUp(
    row: DelegationRow,
    persona: DelegationPersona,
    nextStep: string | null | undefined,
  ) {
    if (nextStep !== undefined && nextStep !== null) {
      this.deps.repository.setNextStep(
        row.workSessionId,
        nextStep.trim() || null,
      );
    }
    if (row.goalIssueId) {
      await this.deps.goals.resumed(row.goalIssueId, assistantActor(persona));
    }
  }

  async stop(target: {
    personaId: string;
    sessionId: string;
  }): Promise<DelegatedWorkRecord> {
    const row = this.requireRow(target);
    if (row.remote) {
      const host = this.requireHost(row.remote.hostId);
      this.requireRemoteOwned(row);
      const status = await this.remoteCall(host, (remote) =>
        remote.stop(host.hostId, { sessionId: row.workSessionId }),
      );
      this.watcher?.remember(status);
      return this.describeRemote(row);
    }
    await requireAssistantOwns(this.deps, target.sessionId);
    await this.deps.stopSession(target.sessionId);
    const session = await this.requireSession(row);
    return await this.describe(row, session, await this.deps.listWorkspaces());
  }

  /** The user returns a session they took over to the assistant. */
  async handBack(target: {
    personaId: string;
    sessionId: string;
  }): Promise<DelegatedWorkRecord> {
    const row = this.requireRow(target);
    if (row.remote) {
      const host = this.requireHost(row.remote.hostId);
      const status = await this.remoteCall(host, (remote) =>
        remote.handBack(host.hostId, { sessionId: row.workSessionId }),
      );
      this.watcher?.remember(status);
      this.deps.announceChanged();
      return this.describeRemote(row);
    }
    const session = await this.requireSession(row);
    await handBackWorkSession(this.deps, session.id);
    this.deps.announceChanged();
    return await this.describe(row, session, await this.deps.listWorkspaces());
  }

  async archive(target: {
    personaId: string;
    sessionId: string;
  }): Promise<DelegatedWorkRecord> {
    const row = this.requireRow(target);
    if (row.remote) {
      const host = this.requireHost(row.remote.hostId);
      const status = await this.remoteCall(host, (remote) =>
        remote.archive(host.hostId, { sessionId: row.workSessionId }),
      );
      this.watcher?.remember(status);
      return this.describeRemote(row);
    }
    await archiveWorkSession(this.deps, await this.requireSession(row));
    const session = await this.requireSession(row);
    return await this.describe(row, session, await this.deps.listWorkspaces());
  }

  reporting(sessionId: string) {
    const row = this.deps.repository.get(sessionId);
    return Boolean(row && !row.remote);
  }

  recordReport(sessionId: string, report: WorkReport) {
    const run = this.deps.latestRun(sessionId);
    this.deps.reports.record(sessionId, run?.id ?? null, report);
  }

  /** Stops the persona's work still running, here or on a paired computer, and keeps the sessions for the user. */
  async forgetPersona(personaId: string) {
    const rows = this.deps.repository.listByPersona(
      personaId,
      Number.MAX_SAFE_INTEGER,
    );
    await Promise.all(rows.map((row) => this.stopForgotten(row)));
    this.deps.repository.deleteByPersona(personaId);
  }

  private async stopForgotten(row: DelegationRow) {
    try {
      if (!row.remote) {
        const id = row.workSessionId;
        if (await sessionTakenOver(this.deps, id)) return;
        if (
          this.deps.hasActiveRun(id) ||
          this.deps.queuedBy(id) ||
          (await this.deps.teamBusy(id))
        ) {
          await this.deps.stopSession(id);
        }
        return;
      }
      const known = this.watcher?.status(row.workSessionId);
      if (!known || known.userTookOver) return;
      if (known.state !== "running" && !known.queuedBy) return;
      await this.deps.remote?.stop(row.remote.hostId, {
        sessionId: row.workSessionId,
      });
    } catch (error) {
      this.deps.onStopFailed(error);
    }
  }

  forgetHost(hostId: string) {
    this.deps.repository.deleteByRemoteHost(hostId);
    this.watcher?.forgetHost(hostId);
  }

  async onAgentEvent(event: AgentEvent) {
    if (event.type !== "run.updated" || event.run.status === "running") return;
    const run = event.run;
    this.enqueue(async () => {
      const row = this.deps.repository.get(event.sessionId);
      if (row) {
        if (!row.remote) await this.reportLocal(row, run, false);
        return;
      }
      await this.reportIdleLead(event.sessionId);
    });
  }

  /** A teammate stopped before its turn began leaves no ended run to react to. */
  onTeammateStopped(sessionId: string) {
    this.enqueue(() => this.reportIdleLead(sessionId));
  }

  /** A teammate ended. Its lead normally wakes on that and reports; when nothing wakes it, deliver what it left. */
  private async reportIdleLead(teammateSessionId: string) {
    const leadId = await this.deps.leadOf(teammateSessionId);
    const row = leadId ? this.deps.repository.get(leadId) : null;
    if (!row || row.remote) return;
    const run = this.deps.latestRun(row.workSessionId);
    if (run && run.status !== "running") {
      await this.reportLocal(row, run, false);
    }
  }

  private async reportLocal(
    row: DelegationRow,
    run: RunRecord,
    recovering: boolean,
  ) {
    if (await this.recovers(row, run)) return;
    const turn = await this.localTurn(row, run);
    if (!turn) return;
    const outcome = delegationReportOutcome(run.status, turn.report);
    const team = isInterimTeamOutcome(outcome)
      ? await this.deps.teamProgress(row.workSessionId, run.endedAt ?? null)
      : null;
    if (team?.working) {
      if (outcome) this.interim.set(row.workSessionId, turn);
      return;
    }
    const held = this.interim.get(row.workSessionId) ?? null;
    this.interim.delete(row.workSessionId);
    await this.report(
      row,
      {
        ...(outcome === null && held ? held : turn),
        unsummarized: team?.unsummarized === true,
      },
      recovering,
    );
  }

  /** Whether the daemon goes on with a failed turn by itself, so there is nothing to report yet. */
  private async recovers(row: DelegationRow, run: RunRecord) {
    if (run.status === "failed" && this.recovery.relayed(row)) return true;
    const session = await this.deps.getSession(row.workSessionId);
    if (!session || session.archivedAt) return false;
    if (await sessionTakenOver(this.deps, session.id)) return false;
    const recovery = await this.recovery.plan(row, session, run);
    if (!recovery) return false;
    if (recovery.kind === "retry") {
      this.retryLater(row, session.id, run.id, recovery.delayMs);
      return true;
    }
    try {
      await this.relay(row, session, recovery.role);
      return true;
    } catch (error) {
      this.deps.onReportFailed(error);
      return false;
    }
  }

  private retryLater(
    row: DelegationRow,
    sessionId: string,
    runId: string,
    delayMs: number,
  ) {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      this.enqueue(async () => {
        if (this.deps.latestRun(sessionId)?.id !== runId) return;
        if (await sessionTakenOver(this.deps, sessionId)) return;
        const persona = await this.deps.getPersona(row.personaId);
        if (!persona) return;
        await this.deps.sendSessionMessage({
          sessionId,
          messageId: crypto.randomUUID(),
          content:
            "The connection failed before you got to work. Carry out the last instruction now.",
          delivery: "start-new-run",
          origin: this.personaOrigin(persona),
        });
      });
    }, delayMs);
    timer.unref?.();
    this.timers.add(timer);
  }

  /** Another agent goes on in the same place, with what the first one left. */
  private async relay(
    row: DelegationRow,
    session: SessionRecord,
    role: AgentRoleRecord,
  ) {
    const mode = this.deps.reports.mode(session.id);
    const next = await this.start(
      {
        personaId: row.personaId,
        workspace: session.workspaceId,
        title: session.title,
        prompt:
          "The agent before you ran out of quota partway. Look at what it already changed, then finish its task.",
        userWords: await this.firstTask(session.id),
        attachments: [],
        fromSessionId: session.id,
        agentRole: role.id,
        nextStep: row.nextStep ?? null,
        ...(mode ? { mode } : {}),
      },
      { relayOf: session.id, worktreePath: session.worktreePath ?? null },
    );
    this.deps.onRelayed?.(row.personaId);
    await this.deps.issues
      .comment(
        next.sessionId,
        `"${session.title}" ran out of quota; ${role.name} goes on with it.`,
      )
      .catch((error: unknown) => this.deps.onReportFailed(error));
  }

  private async firstTask(sessionId: string) {
    const messages = await this.deps.listMessages(sessionId);
    return messages.find((message) => message.role === "user")?.content ?? null;
  }

  /** Puts away the sessions of a goal that ended, unless the user or something open still needs them. */
  archiveFinished(issueId: string) {
    this.enqueue(async () => {
      for (const row of this.deps.repository.listByGoal(issueId)) {
        if (this.deps.hasOpenRequest(row.workSessionId)) continue;
        await this.archive({
          personaId: row.personaId,
          sessionId: row.workSessionId,
        }).catch(() => undefined);
      }
    });
  }

  /** What a worktree's session is to the assistants; null when none of them started it. */
  async holding(sessionId: string) {
    const row = this.deps.repository.get(sessionId);
    if (!row || row.remote) return null;
    return {
      busy:
        this.deps.hasActiveRun(sessionId) ||
        this.deps.waitingFor(sessionId) !== null ||
        this.deps.queuedBy(sessionId) !== null ||
        (await this.deps.teamBusy(sessionId)),
      takenOver: await sessionTakenOver(this.deps, sessionId),
    };
  }

  async recoverReports() {
    for (const row of this.deps.repository.list()) {
      if (row.remote) continue;
      const run = this.deps.latestRun(row.workSessionId);
      if (!run || run.status === "running") continue;
      await this.reportLocal(row, run, true).catch(() => undefined);
    }
    this.watcher?.start();
  }

  pollRemote() {
    return this.watcher?.poll({ force: true }) ?? Promise.resolve();
  }

  private async refreshRemote() {
    if (!this.watcher) return;
    let timer: NodeJS.Timeout | undefined;
    const waited = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, LIST_REFRESH_WAIT_MS);
    });
    await Promise.race([this.watcher.poll({ force: true }), waited]);
    clearTimeout(timer);
  }

  async dispose() {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    await this.watcher?.dispose();
  }

  private async continuedWork(
    personaId: string,
    sessionId: string,
  ): Promise<ContinuedWork> {
    const row = this.requireRow({ personaId, sessionId });
    if (row.remote) {
      const status = this.watcher?.status(sessionId);
      return {
        sessionId,
        title: row.remote.title,
        worktreePath: row.remote.worktreePath,
        result: status?.report?.summary ?? status?.reply ?? null,
        changedFiles: [],
      };
    }
    const session = await this.requireSession(row);
    const run = this.deps.latestRun(sessionId);
    const turn = run ? await this.localTurn(row, run) : null;
    return {
      sessionId,
      title: session.title,
      worktreePath: session.worktreePath ?? null,
      result: turn?.report?.summary ?? turn?.reply ?? null,
      changedFiles: await this.deps.changedFiles(sessionId),
    };
  }

  /** A paired computer on an older version would ignore what it does not know, so ask it first. */
  private async requireFeatures(
    host: { hostId: string; name: string },
    needed: readonly RemoteWorkFeature[],
  ) {
    if (needed.length === 0) return;
    const { features = [] } = await this.remoteCall(host, (remote) =>
      remote.catalog(host.hostId),
    );
    const missing = needed.filter((feature) => !features.includes(feature));
    if (missing.length === 0) return;
    throw new DelegationError(
      "remote_unsupported",
      `Cocurdex on ${host.name} is too old for: ${missing.join(", ")}. Update it there, or leave these out.`,
    );
  }

  private async startRemote(
    payload: StartDelegatedWorkPayload,
    persona: DelegationPersona,
    prompt: string,
    attachments: readonly MessageAttachment[],
    issueId: string | null,
  ) {
    if (payload.teamTemplate) {
      throw new DelegationError(
        "remote_team",
        "Team templates run only on this computer; pick an agent role for a paired computer.",
      );
    }
    const host = this.requireHost(payload.host ?? "");
    const mode = payload.mode ?? "edit";
    const needed: RemoteWorkFeature[] = [];
    if (mode !== "edit") needed.push("mode");
    if (payload.baseRef) needed.push("baseRef");
    if (attachments.length > 0) needed.push("attachments");
    await this.requireFeatures(host, needed);
    const uploaded = await remoteAttachments(
      attachments,
      (attachment: ImageAttachment | DocumentAttachment) =>
        this.remoteCall(host, (remote) =>
          remote.upload(host.hostId, attachment),
        ),
    );
    const goal = await this.deps.goals.begin({
      payload,
      issueId,
      title: workTitle(prompt, payload.title),
      workspaceId: null,
      actor: assistantActor(persona),
    });
    const started = await this.remoteCall(host, (remote) =>
      remote.start(host.hostId, {
        workspace: payload.workspace,
        prompt: withBriefing(prompt, goal),
        requesterName: persona.name,
        title: payload.title,
        agentRole: payload.agentRole,
        isolateWorktree: payload.isolateWorktree === true,
        ...(uploaded.length > 0 ? { attachments: uploaded } : {}),
        ...(payload.baseRef ? { baseRef: payload.baseRef } : {}),
        ...(mode === "edit" ? {} : { mode }),
      }),
    ).catch(async (error: unknown) => {
      await this.deps.goals.undo(goal).catch(() => undefined);
      throw error;
    });
    const { sessionId, ...snapshot } = started;
    const row: DelegationRow = {
      workSessionId: sessionId,
      personaId: persona.id,
      requesterSessionId: persona.homeSessionId,
      teamTemplateId: null,
      createdAt: this.now(),
      remote: { ...snapshot, hostId: host.hostId, hostName: host.name },
      nextStep: payload.nextStep?.trim() || null,
      goalIssueId: goal.goal ? goal.ref.issueId : null,
    };
    this.deps.repository.insert(row);
    this.watcher?.remember({
      sessionId,
      title: started.title,
      state: "running",
      waitingFor: null,
      updatedAt: row.createdAt,
      latestRun: null,
      reply: null,
    });
    this.deps.announceChanged();
    return { ...(await this.describeRemote(row)), ...similarTo(goal) };
  }

  private enqueue(work: () => Promise<void>) {
    const next = this.reports
      .then(work)
      .catch((error: unknown) => this.deps.onReportFailed(error));
    this.reports = next;
    this.deps.track(next);
  }

  private async localTurn(
    row: DelegationRow,
    run: RunRecord,
  ): Promise<FinishedTurn | null> {
    const work = await this.deps.getSession(row.workSessionId);
    if (!work) return null;
    const reply = await this.deps.getRunReply(work.id, run.id);
    return {
      workSessionId: work.id,
      title: work.title,
      run: { id: run.id, status: run.status, error: run.error ?? null },
      reply: reply?.content ?? null,
      report: this.deps.reports.forRun(work.id, run.id),
      changedFiles: (await this.deps.changedFiles(work.id)).length > 0,
      host: null,
      unsummarized: false,
      problems: reply?.content
        ? []
        : await this.deps.failedCalls(work.id, run.id),
    };
  }

  private async report(
    row: DelegationRow,
    turn: FinishedTurn,
    recovering: boolean,
  ) {
    if (!turn.run.id) return;
    const messageId = delegatedWorkReportMessageId(turn.run.id);
    if (await this.deps.getMessage(messageId)) return;
    if (this.deps.background.knows(messageId)) return;
    const outcome = delegationReportOutcome(turn.run.status, turn.report);
    if (!outcome) return;
    const home = await this.deps.getSession(row.requesterSessionId);
    const decision = decideRequesterReport({
      dropped: false,
      requesterArchived: !home || Boolean(home.archivedAt),
      requesterHasActiveRun: this.deps.hasActiveRun(row.requesterSessionId),
      requesterSupportsSteering: home
        ? await this.deps.supportsSteering(home)
        : false,
      recovering,
    });
    let settled = false;
    if (row.goalIssueId) {
      const ended = await this.deps.goals.ended(
        row.goalIssueId,
        {
          outcome,
          report: turn.report,
          error: turn.run.error,
          changedFiles: turn.changedFiles,
          nextStep: row.nextStep ?? null,
        },
        { kind: "session", sessionId: row.requesterSessionId },
      );
      settled = ended.settled;
    }
    if (decision.kind === "skip") return;
    const origin = this.reportOrigin(turn, outcome);
    const content = renderDelegatedWorkReport({
      title: turn.title,
      sessionId: turn.workSessionId,
      outcome,
      error: turn.run.error,
      report: turn.report,
      reply: turn.reply,
      unsummarized: turn.unsummarized,
      nextStep: row.nextStep,
      problems: turn.problems,
      readMore: turn.host
        ? `The whole reply is in the session on ${turn.host.name}.`
        : `Read the whole reply with history_read sessionId=${turn.workSessionId}.`,
    });
    if (this.deps.background.handles(row.personaId)) {
      const event = {
        id: messageId,
        personaId: row.personaId,
        content,
        origin,
        goalIssueId: row.goalIssueId ?? null,
      };
      if (settled && turn.report) {
        await this.deps.background.tell(event, turn.report.summary);
      } else {
        this.deps.background.add({
          ...event,
          urgent: outcome !== "ready" && outcome !== "finished",
        });
      }
      await this.commentOnIssues(row, turn);
      return;
    }
    await this.deps.submitReport(
      {
        sessionId: row.requesterSessionId,
        messageId,
        content,
        delivery:
          decision.delivery === "hold" ? "queue-after-run" : decision.delivery,
        origin,
      },
      { hold: decision.delivery === "hold" },
    );
    await this.commentOnIssues(row, turn);
  }

  private async commentOnIssues(row: DelegationRow, turn: FinishedTurn) {
    const body = issueComment(turn);
    if (!body) return;
    try {
      if (!turn.host) {
        await this.deps.issues.comment(turn.workSessionId, body);
      } else if (row.goalIssueId) {
        await this.deps.issues.commentOn(
          row.goalIssueId,
          body,
          row.requesterSessionId,
        );
      }
    } catch (error) {
      this.deps.onReportFailed(error);
    }
  }

  private reportOrigin(
    turn: FinishedTurn,
    outcome: DelegationReportOutcome,
  ): MessageOrigin {
    return {
      kind: "delegation",
      sessionId: turn.workSessionId,
      sessionTitle: turn.title,
      outcome,
      ...(turn.host ? { hostId: turn.host.id, hostName: turn.host.name } : {}),
    };
  }

  private async requireIssue(ref: string) {
    const issue = await this.deps.issues.resolve(ref);
    if (!issue) {
      throw new DelegationError(
        "issue_not_found",
        `No issue matches "${ref}".`,
      );
    }
    return issue;
  }

  private hosts() {
    return (this.deps.remote?.hosts() ?? []).map((host) => ({
      id: host.hostId,
      name: host.name,
      status: host.status,
    }));
  }

  private requireHost(query: string) {
    if (!this.deps.remote) {
      throw new DelegationError(
        "host_not_found",
        "This computer cannot reach paired computers.",
      );
    }
    return resolveHost(this.deps.remote.hosts(), query);
  }

  private async remoteCall<T>(
    host: { hostId: string; name: string },
    call: (remote: RemoteWorkGateway) => Promise<T>,
  ) {
    const remote = this.deps.remote;
    if (!remote) throw this.workNotFound();
    try {
      return await call(remote);
    } catch (error) {
      if (!remote.isUnreachable(error)) throw error;
      throw new DelegationError(
        "host_unreachable",
        `${host.name} is not reachable right now: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private personaOrigin(persona: DelegationPersona): MessageOrigin {
    return {
      kind: "peer",
      sessionId: persona.homeSessionId,
      sessionTitle: persona.name,
    };
  }

  private async describe(
    row: DelegationRow,
    session: SessionRecord,
    workspaces: readonly WorkspaceRecord[],
  ): Promise<DelegatedWorkRecord> {
    const workspace = workspaces.find(
      (item) => item.id === session.workspaceId,
    );
    const run = this.deps.latestRun(session.id);
    return {
      sessionId: session.id,
      personaId: row.personaId,
      title: session.title,
      failure: run?.status === "failed" ? runFailureKind(run.error) : null,
      workspaceId: session.workspaceId,
      workspaceName: workspace?.name ?? session.workspaceId,
      agentType: session.agentType,
      agentRoleId: session.agentRoleId ?? null,
      teamTemplateId: row.teamTemplateId,
      worktreePath: session.worktreePath ?? null,
      state: workState(
        session,
        this.deps.hasActiveRun(session.id) ||
          (await this.deps.teamBusy(session.id)),
        run,
      ),
      waitingFor: this.deps.waitingFor(session.id),
      queuedBy: this.deps.queuedBy(session.id),
      stalledSince: this.deps.stalledSince(session.id),
      userTookOver: await sessionTakenOver(this.deps, session.id),
      goal: await this.goalOf(row),
      host: null,
      createdAt: row.createdAt,
      updatedAt: session.updatedAt,
    };
  }

  private async goalOf(row: DelegationRow) {
    if (!row.goalIssueId) return null;
    return this.deps.goals.ref(row.goalIssueId).catch(() => null);
  }

  private async describeRemote(
    row: DelegationRow,
  ): Promise<DelegatedWorkRecord> {
    const remote = row.remote;
    if (!remote) throw this.workNotFound();
    const status = this.watcher?.status(row.workSessionId) ?? null;
    const known = this.deps.remote
      ?.hosts()
      .find((host) => host.hostId === remote.hostId);
    return {
      sessionId: row.workSessionId,
      personaId: row.personaId,
      title: status?.title || remote.title,
      workspaceId: remote.workspaceId,
      workspaceName: remote.workspaceName,
      agentType: remote.agentType,
      agentRoleId: remote.agentRoleId,
      teamTemplateId: null,
      worktreePath: remote.worktreePath,
      state: status?.state ?? "idle",
      waitingFor: status?.waitingFor ?? null,
      queuedBy: status?.queuedBy ?? null,
      stalledSince: status?.stalledSince ?? null,
      userTookOver: status?.userTookOver ?? false,
      goal: await this.goalOf(row),
      host: {
        id: remote.hostId,
        name: known?.name ?? remote.hostName,
        reachable:
          Boolean(known) && !this.watcher?.isUnreachable(remote.hostId),
      },
      createdAt: row.createdAt,
      updatedAt: status?.updatedAt ?? row.createdAt,
    };
  }

  private async requirePersona(personaId: string) {
    const persona = await this.deps.getPersona(personaId);
    if (!persona) {
      throw new DelegationError("persona_not_found", "Persona was not found.");
    }
    return persona;
  }

  private requireRemoteOwned(row: DelegationRow) {
    if (this.watcher?.status(row.workSessionId)?.userTookOver) {
      throw takenOverError();
    }
  }

  private requireRow(target: { personaId: string; sessionId: string }) {
    const row = this.deps.repository.get(target.sessionId);
    if (!row || row.personaId !== target.personaId) throw this.workNotFound();
    return row;
  }

  private async requireSession(row: DelegationRow) {
    const session = await this.deps.getSession(row.workSessionId);
    if (!session) throw this.workNotFound();
    return session;
  }

  private workNotFound() {
    return new DelegationError(
      "work_not_found",
      "No work session you delegated has this id.",
    );
  }

  private now() {
    return this.deps.now?.() ?? new Date().toISOString();
  }
}

function assistantActor(persona: DelegationPersona) {
  return { kind: "session" as const, sessionId: persona.homeSessionId };
}

function withBriefing(prompt: string, goal: WorkGoal) {
  return goal.briefing ? `${prompt}\n\n${goal.briefing}` : prompt;
}

function similarTo(goal: WorkGoal) {
  return goal.similar.length > 0 ? { similarGoals: goal.similar } : {};
}

function issueComment(turn: FinishedTurn) {
  const report = turn.report;
  if (report) {
    return report.question
      ? `${report.summary}\n\n${report.question}`
      : report.summary;
  }
  const reply = turn.reply?.trim();
  if (!reply) return turn.run.error;
  return reply.length > DELEGATED_REPLY_MAX_LENGTH
    ? `${reply.slice(0, DELEGATED_REPLY_MAX_LENGTH)}…`
    : reply;
}
