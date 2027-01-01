import crypto from "node:crypto";
import type { DelegationRepository, DelegationRow } from "@cocurdex/db";
import {
  type AgentEvent,
  type AgentRoleRecord,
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
  type RoutineReport,
  type RunRecord,
  type RunStatus,
  renderDelegatedWorkBriefing,
  renderDelegatedWorkReport,
  renderWorkPrompt,
  type SendDelegatedWorkPayload,
  type SendSessionCommand,
  type SessionRecord,
  type StartDelegatedWorkPayload,
  type TeamTemplateRecord,
  type WorkspaceRecord,
} from "@cocurdex/shared";
import type { RemoteWorkGateway } from "./remote-work-gateway";
import { RemoteWorkWatcher } from "./remote-work-watcher";
import { pickAttachments, remoteAttachments } from "./work-attachments";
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
}

export interface DelegationModuleDependencies extends WorkSessionDependencies {
  repository: DelegationRepository;
  issues: DelegationIssues;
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
  track(work: Promise<unknown>): void;
  onReportFailed(error: unknown): void;
  onStopFailed(error: unknown): void;
  announceChanged(): void;
  now?(): string;
}

interface FinishedTurn {
  workSessionId: string;
  title: string;
  run: { id: string; status: RunStatus; error: string | null };
  reply: string | null;
  report: RoutineReport | null;
  host: { id: string; name: string } | null;
  unsummarized: boolean;
}

const LIST_LIMIT = 50;
const LIST_REFRESH_WAIT_MS = 3_000;

export class DelegationModule {
  private reports: Promise<void> = Promise.resolve();
  private readonly watcher: RemoteWorkWatcher | null;
  /** The latest result of each team lead whose team is still working. */
  private readonly interim = new Map<string, FinishedTurn>();

  constructor(private readonly deps: DelegationModuleDependencies) {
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
                host: row.remote
                  ? { id: row.remote.hostId, name: row.remote.hostName }
                  : null,
                unsummarized: status.unsummarized === true,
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
    { turnOf = null }: { turnOf?: string | null } = {},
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
    if (payload.host && payload.issue) {
      throw new DelegationError(
        "remote_issue",
        "Issues track work on this computer only; leave out the issue for a paired computer.",
      );
    }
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
    if (payload.host) {
      return this.startRemote(
        { ...payload, title },
        persona,
        prompt,
        attachments,
      );
    }
    const issue = payload.issue ? await this.requireIssue(payload.issue) : null;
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
      mode,
    });
    const row: DelegationRow = {
      workSessionId: session.id,
      personaId: persona.id,
      requesterSessionId: persona.homeSessionId,
      teamTemplateId: template?.id ?? null,
      createdAt: this.now(),
      remote: null,
      nextStep: payload.nextStep?.trim() || null,
    };
    let inserted = false;
    try {
      if (template) {
        await this.deps.createTeam({
          leadSessionId: session.id,
          templateId: template.id,
        });
      }
      this.deps.repository.insert(row);
      inserted = true;
      if (issue) await this.deps.issues.attach(issue.id, session.id);
      await this.deps.sendSessionMessage({
        sessionId: session.id,
        messageId: crypto.randomUUID(),
        content: renderDelegatedWorkBriefing(persona.name, prompt, true),
        attachments,
        delivery: "start-new-run",
        origin: this.personaOrigin(persona),
      });
    } catch (error) {
      if (inserted) this.deps.repository.delete(session.id);
      await this.deps.deleteSession?.(session.id).catch(() => undefined);
      throw error;
    }
    this.deps.announceChanged();
    return await this.describe(row, session, [workspace]);
  }

  async list(personaId: string): Promise<DelegatedWorkRecord[]> {
    await this.requirePersona(personaId);
    await this.refreshRemote();
    return this.known(personaId);
  }

  /** The persona's work as this computer knows it now, without asking paired computers. */
  async known(personaId: string): Promise<DelegatedWorkRecord[]> {
    const workspaces = await this.deps.listWorkspaces();
    const records: DelegatedWorkRecord[] = [];
    for (const row of this.deps.repository.listByPersona(
      personaId,
      LIST_LIMIT,
    )) {
      if (row.remote) {
        records.push(this.describeRemote(row));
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

  /**
   * `reclaimFrom` is the assistant session whose turn asks to continue work the user took over;
   * only a turn the user started may do that.
   */
  async send(
    payload: SendDelegatedWorkPayload,
    { reclaimFrom = null }: { reclaimFrom?: string | null } = {},
  ): Promise<DelegatedWorkRecord> {
    const message = requirePrompt(payload.message, "The message is empty.");
    const row = this.requireRow(payload);
    const reclaim = reclaimFrom !== null;
    if (reclaim && !(await this.deps.userTurnMessage(reclaimFrom))) {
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
      return {
        ...this.describeRemote(row),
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
    return {
      ...(await this.describe(row, session, await this.deps.listWorkspaces())),
      delivered: workDelivered(this.deps, session.id, delivery),
    };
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

  recordReport(sessionId: string, report: RoutineReport) {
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
    const started = await this.remoteCall(host, (remote) =>
      remote.start(host.hostId, {
        workspace: payload.workspace,
        prompt,
        requesterName: persona.name,
        title: payload.title,
        agentRole: payload.agentRole,
        isolateWorktree: payload.isolateWorktree === true,
        ...(uploaded.length > 0 ? { attachments: uploaded } : {}),
        ...(payload.baseRef ? { baseRef: payload.baseRef } : {}),
        ...(mode === "edit" ? {} : { mode }),
      }),
    );
    const { sessionId, ...snapshot } = started;
    const row: DelegationRow = {
      workSessionId: sessionId,
      personaId: persona.id,
      requesterSessionId: persona.homeSessionId,
      teamTemplateId: null,
      createdAt: this.now(),
      remote: { ...snapshot, hostId: host.hostId, hostName: host.name },
      nextStep: payload.nextStep?.trim() || null,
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
    return this.describeRemote(row);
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
      host: null,
      unsummarized: false,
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
    if (decision.kind === "skip") return;
    await this.deps.submitReport(
      {
        sessionId: row.requesterSessionId,
        messageId,
        content: renderDelegatedWorkReport({
          title: turn.title,
          sessionId: turn.workSessionId,
          outcome,
          error: turn.run.error,
          report: turn.report,
          reply: turn.reply,
          unsummarized: turn.unsummarized,
          nextStep: row.nextStep,
          readMore: turn.host
            ? `The whole reply is in the session on ${turn.host.name}.`
            : `Read the whole reply with history_read sessionId=${turn.workSessionId}.`,
        }),
        delivery:
          decision.delivery === "hold" ? "queue-after-run" : decision.delivery,
        origin: this.reportOrigin(turn, outcome),
      },
      { hold: decision.delivery === "hold" },
    );
    if (!turn.host) await this.commentOnIssues(turn);
  }

  private async commentOnIssues(turn: FinishedTurn) {
    const body = issueComment(turn);
    if (!body) return;
    try {
      await this.deps.issues.comment(turn.workSessionId, body);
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
    return {
      sessionId: session.id,
      personaId: row.personaId,
      title: session.title,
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
        this.deps.latestRun(session.id),
      ),
      waitingFor: this.deps.waitingFor(session.id),
      queuedBy: this.deps.queuedBy(session.id),
      stalledSince: this.deps.stalledSince(session.id),
      userTookOver: await sessionTakenOver(this.deps, session.id),
      host: null,
      createdAt: row.createdAt,
      updatedAt: session.updatedAt,
    };
  }

  private describeRemote(row: DelegationRow): DelegatedWorkRecord {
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
