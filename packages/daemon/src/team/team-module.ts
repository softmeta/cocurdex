import crypto from "node:crypto";
import type { TeamRepository } from "@cocurdex/db";
import {
  type AgentEvent,
  type AgentId,
  type AgentPermissionModeOption,
  type AgentRoleRecord,
  buildTeamRosterMembers,
  type CreateTeamPayload,
  canSpawnTeammate,
  checkTeamTaskUpdate,
  decideRequesterReport,
  findRosterMember,
  isNameTaken,
  type MessageRecord,
  normalizeAgentRoleAvatar,
  normalizeTeamTemplateMembers,
  ReasonError,
  type RequesterReportDelivery,
  type RunRecord,
  renderTeammateBriefing,
  renderTeammateReport,
  type SaveTeamTemplatePayload,
  type SendPeerMessagePayload,
  type SendPeerMessageResult,
  type SendSessionCommand,
  type SessionRecord,
  type SpawnedTeammate,
  type SpawnTeammatePayload,
  type SpawnTeammateRejection,
  type SpawnTeamTemplatePayload,
  sameName,
  TEAM_MAX_MEMBERS,
  TEAM_MIN_MEMBERS,
  TEAM_NAME_PATTERN,
  TEAM_TASK_STATUSES,
  TEAM_TEMPLATE_DESCRIPTION_MAX_LENGTH,
  TEAM_TEMPLATES_SETTING_KEY,
  type TeamChangedEvent,
  type TeamMemberRecord,
  type TeammateReportOutcome,
  type TeamRecord,
  type TeamRoster,
  type TeamSnapshot,
  type TeamTaskRecord,
  type TeamTaskRejection,
  type TeamTaskStatus,
  type TeamTemplateMember,
  type TeamTemplateRecord,
  teamMemberEventFromRun,
  teammateReportMessageId,
  teammateRunReport,
  transitionTeamMember,
  validateSessionId,
} from "@cocurdex/shared";
import { buildChildSession } from "../child-session";

export type TeamErrorCode =
  | SpawnTeammateRejection
  | TeamTaskRejection
  | "team_not_found"
  | "member_not_found"
  | "lead_not_found"
  | "lead_not_main"
  | "TASK_CONFLICT"
  | "TASK_NOT_FOUND"
  | "invalid_status"
  | "template_not_found"
  | "invalid_template"
  | "name_taken"
  | "team_exists"
  | "members_busy";

export class TeamError extends ReasonError {
  override readonly name = "TeamError";

  constructor(
    readonly code: TeamErrorCode,
    message: string = code,
  ) {
    super(`team.${code}`, message);
  }
}

export interface TeammateReportCommand {
  fromSessionId: string;
  toSessionId: string;
  messageId: string;
  content: string;
  delivery: RequesterReportDelivery;
}

export interface TeamProgress {
  /** A teammate is still working, or the lead is on what they reported. */
  working: boolean;
  /** A teammate finished after the lead's last turn, so that turn does not cover its result. */
  unsummarized: boolean;
}

export interface TeamModuleDependencies {
  repository: TeamRepository;
  getSession(sessionId: string): Promise<SessionRecord | null>;
  saveSession(session: SessionRecord): Promise<void>;
  getAgentRole(id: string): Promise<AgentRoleRecord | null>;
  listAgentRoles(): Promise<AgentRoleRecord[]>;
  permissionModes(agentId: AgentId): Promise<AgentPermissionModeOption[]>;
  getSetting(key: string): Promise<string | null>;
  setSetting(key: string, valueJson: string): Promise<void>;
  sendSessionMessage(command: SendSessionCommand): Promise<MessageRecord>;
  sendPeerMessage(
    payload: SendPeerMessagePayload,
    renderEnvelope: (origin: unknown, content: string) => string,
  ): Promise<SendPeerMessageResult>;
  deliverReport(report: TeammateReportCommand): Promise<MessageRecord>;
  hasActiveRun(sessionId: string): boolean;
  supportsSteering(session: SessionRecord): Promise<boolean>;
  getRunReply(sessionId: string, runId: string): Promise<MessageRecord | null>;
  latestRun(sessionId: string): RunRecord | null;
  stopSession(
    sessionId: string,
    options: { discardQueued: boolean },
  ): Promise<unknown>;
  track(work: Promise<unknown>): void;
  onReportFailed(error: unknown): void;
  isSessionBusy(sessionId: string): boolean;
  getMessage(messageId: string): Promise<MessageRecord | null>;
  createWorktree?(input: {
    workspaceId: string;
    branch: string;
  }): Promise<{ path: string }>;
  broadcast(event: TeamChangedEvent): void;
  now?(): string;
  createId?(): string;
}

export interface TeamTaskSummary {
  id: string;
  title: string;
  description: string | null;
  status: string;
  assigneeSessionId: string | null;
  revision: number;
  blockedBy: string[];
  blocked: boolean;
  evidence: string | null;
}

export interface TeamTaskCreateInput {
  title: string;
  description?: string;
  blockedBy?: string[];
}

export interface TeamTaskUpdateInput {
  taskId: string;
  status?: TeamTaskStatus;
  assignee?: "me" | null;
  evidence?: string;
}

function isTeamTaskStatus(value: string): value is TeamTaskStatus {
  return (TEAM_TASK_STATUSES as readonly string[]).includes(value);
}

function nextAssignee(
  task: TeamTaskRecord,
  assignee: TeamTaskUpdateInput["assignee"],
  sessionId: string,
) {
  if (assignee === undefined) return task.assigneeSessionId;
  return assignee === "me" ? sessionId : null;
}

function summarizeTasks(tasks: TeamTaskRecord[]): TeamTaskSummary[] {
  const statusById = new Map(tasks.map((task) => [task.id, task.status]));
  return tasks.map((task) => ({
    id: task.id,
    title: task.title,
    description: task.description,
    status: task.status,
    assigneeSessionId: task.assigneeSessionId,
    revision: task.revision,
    blockedBy: task.blockedBy,
    blocked: task.blockedBy.some((id) => statusById.get(id) !== "done"),
    evidence: task.evidence,
  }));
}

export interface TeamRoleSummary {
  id: string;
  name: string;
  description: string | null;
  agentType: AgentRoleRecord["agentId"];
  model: string | null;
  permissionMode: AgentRoleRecord["permissionMode"];
}

function summarizeRole(role: AgentRoleRecord): TeamRoleSummary {
  return {
    id: role.id,
    name: role.name,
    description: role.description,
    agentType: role.agentId,
    model: role.modelName ?? role.modelId,
    permissionMode: role.permissionMode,
  };
}

function normalizeTemplateDescription(value: unknown) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().slice(0, TEAM_TEMPLATE_DESCRIPTION_MAX_LENGTH);
  return trimmed || null;
}

function parseTemplates(raw: string | null): TeamTemplateRecord[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((template: TeamTemplateRecord) => {
      const members = normalizeTeamTemplateMembers(template.members);
      if (members.length < TEAM_MIN_MEMBERS) return [];
      return [
        {
          id: template.id,
          name: template.name,
          description: normalizeTemplateDescription(template.description),
          avatar: normalizeAgentRoleAvatar(template.avatar),
          members,
          createdAt: template.createdAt,
          updatedAt: template.updatedAt,
        },
      ];
    });
  } catch {
    return [];
  }
}

export class TeamModule {
  private readonly now: () => string;
  private readonly createId: () => string;
  private readonly waitingReported = new Set<string>();
  private reports: Promise<void> = Promise.resolve();

  constructor(private readonly deps: TeamModuleDependencies) {
    this.now = deps.now ?? (() => new Date().toISOString());
    this.createId = deps.createId ?? (() => crypto.randomUUID());
  }

  get(leadSessionId: string) {
    validateSessionId(leadSessionId);
    return this.deps.repository.getByLead(leadSessionId);
  }

  findForSession(sessionId: string) {
    return this.deps.repository.findBySession(sessionId);
  }

  async teamIdForSession(sessionId: string) {
    return (await this.findForSession(sessionId))?.team.id ?? null;
  }

  async peerScope(sessionId: string): Promise<ReadonlySet<string> | null> {
    const snapshot = await this.findForSession(sessionId);
    if (!snapshot || snapshot.team.leadSessionId === sessionId) return null;
    return new Set([
      snapshot.team.leadSessionId,
      ...snapshot.members.map((member) => member.sessionId),
    ]);
  }

  async spawn(
    leadSessionId: string,
    payload: SpawnTeammatePayload,
  ): Promise<SpawnedTeammate> {
    validateSessionId(leadSessionId);
    const lead = await this.requireLead(leadSessionId);
    const existing = await this.deps.repository.getByLead(leadSessionId);
    const verdict = canSpawnTeammate(
      existing?.team ?? null,
      existing?.members ?? [],
      payload,
    );
    if (!verdict.ok) {
      throw new TeamError(
        verdict.reason,
        spawnRejectionMessage(verdict.reason, existing?.team.roster ?? null),
      );
    }

    const now = this.now();
    const team = existing?.team ?? (await this.createTeam(lead, now));
    const rosterMember = existing?.team.roster
      ? findRosterMember(existing.team.roster, payload.name)
      : null;
    const roleId = rosterMember
      ? rosterMember.agentRoleId
      : payload.agentRoleId;
    const role = roleId ? await this.deps.getAgentRole(roleId) : null;
    const agentType = role?.agentId ?? payload.agentType ?? lead.agentType;
    const prompt = rosterMember
      ? joinPrompts(rosterMember.prompt, payload.prompt)
      : payload.prompt;
    const worktreePath =
      payload.isolateWorktree && this.deps.createWorktree
        ? (
            await this.deps.createWorktree({
              workspaceId: lead.workspaceId,
              branch: teammateBranch(payload.name, this.createId()),
            })
          ).path
        : null;
    const { session, permissionLimitedTo } = buildChildSession({
      id: this.createId(),
      parent: lead,
      sessionKind: "teammate",
      title: payload.title?.trim() || payload.name,
      agentType,
      role,
      worktreePath,
      now,
      permissionModes: {
        parent: await this.deps.permissionModes(lead.agentType),
        child: await this.deps.permissionModes(agentType),
      },
    });
    await this.deps.saveSession(session);
    const member: TeamMemberRecord = {
      teamId: team.id,
      sessionId: session.id,
      name: payload.name,
      agentRoleId: role?.id ?? null,
      status: "spawning",
      createdAt: now,
      updatedAt: now,
    };
    await this.deps.repository.saveMember(member);
    this.changed(team);
    await this.deps.sendSessionMessage({
      sessionId: session.id,
      messageId: crypto.randomUUID(),
      content: renderTeammateBriefing({
        name: payload.name,
        leadSessionId: lead.id,
        prompt,
      }),
      delivery: "start-new-run",
      origin: { kind: "peer", sessionId: lead.id, sessionTitle: lead.title },
    });
    return permissionLimitedTo ? { ...member, permissionLimitedTo } : member;
  }

  async create(payload: CreateTeamPayload): Promise<TeamRecord> {
    validateSessionId(payload.leadSessionId);
    const lead = await this.requireLead(payload.leadSessionId);
    const template = await this.requireTemplate(payload.templateId);
    if (await this.deps.repository.getByLead(lead.id)) {
      throw new TeamError("team_exists");
    }
    const [leadMember, ...teammates] = template.members;
    const team = await this.createTeam(lead, this.now(), {
      templateId: template.id,
      name: template.name,
      description: template.description,
      leadPrompt: leadMember?.prompt ?? "",
      members: await this.resolveRosterMembers(teammates),
    });
    this.changed(team);
    return team;
  }

  async rosterForLead(sessionId: string) {
    const snapshot = await this.deps.repository.getByLead(sessionId);
    return snapshot?.team.roster ?? null;
  }

  async stopMember(teamId: string, sessionId: string, { force = false } = {}) {
    const snapshot = await this.requireTeam(teamId);
    const member = snapshot.members.find(
      (item) => item.sessionId === sessionId,
    );
    if (!member) throw new TeamError("member_not_found");
    const stopped = await this.stopOne(member, force);
    this.changed(snapshot.team);
    return stopped;
  }

  async stopLeadMember(
    leadSessionId: string,
    sessionId: string,
    { force = false } = {},
  ) {
    const snapshot = await this.requireLeadTeam(leadSessionId);
    if (!force) {
      this.assertMembersIdle(
        snapshot.members.filter((member) => member.sessionId === sessionId),
      );
    }
    return this.stopMember(snapshot.team.id, sessionId, { force });
  }

  /** Whether a teammate of the session's active team is still working or holds unread messages. */
  async leadTeamBusy(leadSessionId: string) {
    const snapshot = await this.deps.repository.getByLead(leadSessionId);
    if (!snapshot || snapshot.team.status !== "active") return false;
    return snapshot.members.some(
      (member) =>
        member.status !== "stopped" &&
        this.deps.isSessionBusy(member.sessionId),
    );
  }

  /** How the team moved on since the lead's last turn ended, once reports already on their way are in. */
  async progressSince(
    leadSessionId: string,
    turnEndedAt: string | null,
  ): Promise<TeamProgress | null> {
    await this.reports;
    const snapshot = await this.deps.repository.getByLead(leadSessionId);
    if (!snapshot) return null;
    const working =
      this.deps.isSessionBusy(leadSessionId) ||
      (await this.leadTeamBusy(leadSessionId));
    const since = turnEndedAt ? Date.parse(turnEndedAt) : Number.NaN;
    const unsummarized = snapshot.members.some((member) => {
      const endedAt = this.deps.latestRun(member.sessionId)?.endedAt;
      return Boolean(endedAt) && Date.parse(endedAt ?? "") > since;
    });
    return { working, unsummarized };
  }

  async stopLeadTeam(leadSessionId: string, { force = false } = {}) {
    const snapshot = await this.requireLeadTeam(leadSessionId);
    if (!force) this.assertMembersIdle(snapshot.members);
    return this.stop(snapshot.team.id, { force });
  }

  private assertMembersIdle(members: TeamMemberRecord[]) {
    const busy = members.filter(
      (member) =>
        member.status !== "stopped" &&
        this.deps.isSessionBusy(member.sessionId),
    );
    if (busy.length === 0) return;
    const names = busy.map((member) => member.name).join(", ");
    throw new TeamError(
      "members_busy",
      `Teammates still working or holding unread messages: ${names}. End your turn instead; each teammate's report wakes you when it finishes. Pass force: true only to interrupt them and discard their unread messages.`,
    );
  }

  async stop(teamId: string, { force = false } = {}) {
    const snapshot = await this.requireTeam(teamId);
    const team: TeamRecord = {
      ...snapshot.team,
      status: "stopped",
      updatedAt: this.now(),
    };
    await this.deps.repository.saveTeam(team);
    for (const member of snapshot.members) {
      await this.stopOne(member, force);
    }
    this.changed(team);
    return team;
  }

  async onLeadStopped(leadSessionId: string) {
    const snapshot = await this.deps.repository.getByLead(leadSessionId);
    if (snapshot && snapshot.team.status === "active") {
      await this.stop(snapshot.team.id);
    }
  }

  async onAgentEvent(event: AgentEvent) {
    const waitingOn = userWaitSummary(event);
    if (waitingOn !== null) {
      await this.reportWaiting(event.sessionId, waitingOn);
      return;
    }
    if (event.type !== "run.updated") return;
    const snapshot = await this.deps.repository.findBySession(event.sessionId);
    const member = snapshot?.members.find(
      (item) => item.sessionId === event.sessionId,
    );
    if (!snapshot || !member || member.status === "stopped") return;
    this.waitingReported.delete(member.sessionId);
    const next = transitionTeamMember(
      member,
      teamMemberEventFromRun(event.run.status),
      this.now(),
    );
    if (next !== member) {
      await this.deps.repository.saveMember(next);
      this.changed(snapshot.team);
    }
    const run = event.run;
    if (run.status !== "running") {
      this.enqueueReport(() =>
        this.reportRun(snapshot.team, member, run, false),
      );
    }
  }

  private enqueueReport(work: () => Promise<void>) {
    const next = this.reports
      .then(work)
      .catch((error: unknown) => this.deps.onReportFailed(error));
    this.reports = next;
    this.deps.track(next);
  }

  async recoverReports() {
    for (const snapshot of await this.deps.repository.listActive()) {
      for (const member of snapshot.members) {
        const run = this.deps.latestRun(member.sessionId);
        if (!run || run.status === "running") continue;
        await this.reportRun(snapshot.team, member, run, true).catch(
          () => undefined,
        );
      }
    }
  }

  async taskCreate(sessionId: string, input: TeamTaskCreateInput) {
    const team = await this.teamForTaskCreate(sessionId);
    const blockedBy = [...new Set(input.blockedBy ?? [])];
    if (blockedBy.length > 0) {
      const tasks = await this.deps.repository.listTasks(team.id);
      const known = new Set(tasks.map((task) => task.id));
      if (blockedBy.some((id) => !known.has(id))) {
        throw new TeamError("TASK_NOT_FOUND");
      }
    }
    const now = this.now();
    const task: TeamTaskRecord = {
      id: this.createId(),
      teamId: team.id,
      title: input.title,
      description: input.description ?? null,
      status: "backlog",
      assigneeSessionId: null,
      blockedBy,
      evidence: null,
      revision: 1,
      createdAt: now,
      updatedAt: now,
    };
    await this.deps.repository.insertTask(task);
    return this.describeTask(team, task.id);
  }

  async taskList(sessionId: string) {
    const snapshot = await this.findForSession(sessionId);
    if (!snapshot) return [];
    return summarizeTasks(
      await this.deps.repository.listTasks(snapshot.team.id),
    );
  }

  async taskUpdate(sessionId: string, input: TeamTaskUpdateInput) {
    const snapshot = await this.requireTeamForSession(sessionId);
    if (input.status !== undefined && !isTeamTaskStatus(input.status)) {
      throw new TeamError("invalid_status");
    }
    const tasks = await this.deps.repository.listTasks(snapshot.team.id);
    const current = tasks.find((task) => task.id === input.taskId);
    if (!current) throw new TeamError("TASK_NOT_FOUND");
    if (
      input.assignee === "me" &&
      current.assigneeSessionId &&
      current.assigneeSessionId !== sessionId
    ) {
      throw new TeamError("TASK_CONFLICT");
    }
    const blockerIds = new Set(current.blockedBy);
    const verdict = checkTeamTaskUpdate({
      task: current,
      blockers: tasks.filter((task) => blockerIds.has(task.id)),
      callerSessionId: sessionId,
      update: input,
    });
    if (!verdict.ok) throw new TeamError(verdict.reason);
    const next: TeamTaskRecord = {
      ...current,
      status: input.status ?? current.status,
      assigneeSessionId: nextAssignee(current, input.assignee, sessionId),
      evidence:
        input.status === "review"
          ? (input.evidence?.trim() ?? null)
          : current.evidence,
      updatedAt: this.now(),
    };
    const saved = await this.deps.repository.updateTask(next, current.revision);
    if (!saved) throw new TeamError("TASK_CONFLICT");
    return this.describeTask(snapshot.team, current.id);
  }

  private async describeTask(team: TeamRecord, taskId: string) {
    const task = summarizeTasks(
      await this.deps.repository.listTasks(team.id),
    ).find((item) => item.id === taskId);
    if (!task) throw new TeamError("TASK_NOT_FOUND");
    return task;
  }

  async listRoles() {
    return (await this.deps.listAgentRoles()).map(summarizeRole);
  }

  async listTemplates() {
    return parseTemplates(
      await this.deps.getSetting(TEAM_TEMPLATES_SETTING_KEY),
    );
  }

  async saveTemplate(payload: SaveTeamTemplatePayload) {
    const name = payload.name.trim();
    const members = normalizeTeamTemplateMembers(payload.members);
    if (
      !name ||
      members.length < TEAM_MIN_MEMBERS ||
      members.length > TEAM_MAX_MEMBERS ||
      members.length !== payload.members.length
    ) {
      throw new TeamError("invalid_template");
    }
    await this.resolveRosterMembers(members);
    const templates = await this.listTemplates();
    const now = this.now();
    const existing = templates.find((item) => item.id === payload.id);
    if (
      !(existing && sameName(existing.name, name)) &&
      isNameTaken(name, templates, existing?.id ?? null)
    ) {
      throw new TeamError(
        "name_taken",
        `A team template named "${name}" already exists.`,
      );
    }
    const record: TeamTemplateRecord = {
      id: existing?.id ?? this.createId(),
      name,
      description: normalizeTemplateDescription(payload.description),
      avatar: normalizeAgentRoleAvatar(payload.avatar),
      members,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    const next = existing
      ? templates.map((item) => (item.id === record.id ? record : item))
      : [...templates, record];
    await this.deps.setSetting(
      TEAM_TEMPLATES_SETTING_KEY,
      JSON.stringify(next),
    );
    return record;
  }

  async deleteTemplate(id: string) {
    const templates = await this.listTemplates();
    await this.deps.setSetting(
      TEAM_TEMPLATES_SETTING_KEY,
      JSON.stringify(templates.filter((item) => item.id !== id)),
    );
  }

  async spawnTemplate(
    leadSessionId: string,
    payload: SpawnTeamTemplatePayload,
  ) {
    const team = await this.create({
      leadSessionId,
      templateId: payload.templateId,
    });
    const members: SpawnedTeammate[] = [];
    for (const member of team.roster?.members ?? []) {
      members.push(
        await this.spawn(leadSessionId, {
          name: member.name,
          prompt: payload.prompt ?? "",
        }),
      );
    }
    return members;
  }

  private async requireLead(leadSessionId: string) {
    const lead = await this.deps.getSession(leadSessionId);
    if (!lead || lead.archivedAt) throw new TeamError("lead_not_found");
    if ((lead.sessionKind ?? "main") !== "main") {
      throw new TeamError("lead_not_main");
    }
    return lead;
  }

  private async requireTemplate(templateId: string) {
    const template = (await this.listTemplates()).find(
      (item) => item.id === templateId,
    );
    if (!template) throw new TeamError("template_not_found");
    return template;
  }

  private async resolveRosterMembers(members: readonly TeamTemplateMember[]) {
    const roles = new Map<string, AgentRoleRecord>();
    for (const member of members) {
      const role = await this.deps.getAgentRole(member.agentRoleId);
      if (!role) throw new TeamError("invalid_template");
      roles.set(role.id, role);
    }
    const rosterMembers = buildTeamRosterMembers(members, roles);
    if (!rosterMembers) throw new TeamError("invalid_template");
    return rosterMembers;
  }

  private async createTeam(
    lead: SessionRecord,
    now: string,
    roster: TeamRoster | null = null,
  ) {
    const team: TeamRecord = {
      id: this.createId(),
      leadSessionId: lead.id,
      workspaceId: lead.workspaceId,
      status: "active",
      roster,
      createdAt: now,
      updatedAt: now,
    };
    await this.deps.repository.saveTeam(team);
    return team;
  }

  private async stopOne(member: TeamMemberRecord, force: boolean) {
    if (member.status === "stopped") return member;
    const stopped = transitionTeamMember(
      member,
      { type: "stopped" },
      this.now(),
    );
    await this.deps.repository.saveMember(stopped);
    await this.deps.stopSession(member.sessionId, { discardQueued: force });
    return stopped;
  }

  private async reportWaiting(sessionId: string, summary: string) {
    if (this.waitingReported.has(sessionId)) return;
    const snapshot = await this.deps.repository.findBySession(sessionId);
    const member = snapshot?.members.find(
      (item) => item.sessionId === sessionId,
    );
    if (!snapshot || !member || member.status === "stopped") return;
    this.waitingReported.add(sessionId);
    this.enqueueReport(() =>
      this.report(snapshot.team, member, "waiting", summary),
    );
  }

  private async reportRun(
    team: TeamRecord,
    member: TeamMemberRecord,
    run: RunRecord,
    recovering: boolean,
  ) {
    const messageId = teammateReportMessageId(run.id);
    if (await this.deps.getMessage(messageId)) return;
    const lead = await this.deps.getSession(team.leadSessionId);
    const decision = decideRequesterReport({
      dropped: member.status === "stopped" || team.status === "stopped",
      requesterArchived: !lead || Boolean(lead.archivedAt),
      requesterHasActiveRun: this.deps.hasActiveRun(team.leadSessionId),
      requesterSupportsSteering: lead
        ? await this.deps.supportsSteering(lead)
        : false,
      recovering,
    });
    if (decision.kind === "skip") return;
    const reply = await this.deps.getRunReply(member.sessionId, run.id);
    const report = teammateRunReport(run, reply?.content ?? null);
    await this.deps.deliverReport({
      fromSessionId: member.sessionId,
      toSessionId: team.leadSessionId,
      messageId,
      content: renderTeammateReport(
        { name: member.name, outcome: report.outcome },
        report.content,
      ),
      delivery: decision.delivery,
    });
  }

  private async report(
    team: TeamRecord,
    member: TeamMemberRecord,
    outcome: TeammateReportOutcome,
    content = "",
  ) {
    await this.deps.sendPeerMessage(
      {
        fromSessionId: member.sessionId,
        toSessionId: team.leadSessionId,
        content,
      },
      (_origin, text) =>
        renderTeammateReport({ name: member.name, outcome }, text),
    );
  }

  private async requireTeam(teamId: string): Promise<TeamSnapshot> {
    const snapshot = await this.deps.repository.getById(teamId);
    if (!snapshot) throw new TeamError("team_not_found");
    return snapshot;
  }

  private async teamForTaskCreate(sessionId: string) {
    const snapshot = await this.findForSession(sessionId);
    if (snapshot) return snapshot.team;
    const lead = await this.deps.getSession(sessionId);
    if (!lead || lead.archivedAt || (lead.sessionKind ?? "main") !== "main") {
      throw new TeamError("team_not_found");
    }
    return this.createTeam(lead, this.now());
  }

  private async requireLeadTeam(leadSessionId: string) {
    const snapshot = await this.deps.repository.getByLead(leadSessionId);
    if (!snapshot) throw new TeamError("team_not_found");
    return snapshot;
  }

  private async requireTeamForSession(sessionId: string) {
    const snapshot = await this.findForSession(sessionId);
    if (!snapshot) throw new TeamError("team_not_found");
    return snapshot;
  }

  private changed(team: TeamRecord) {
    this.deps.broadcast({
      type: "team.changed",
      teamId: team.id,
      leadSessionId: team.leadSessionId,
    });
  }
}

function spawnRejectionMessage(
  reason: SpawnTeammateRejection,
  roster: TeamRoster | null,
) {
  if (!roster) return reason;
  const names = roster.members.map((member) => member.name).join(", ");
  if (reason === "not_in_roster") {
    return `not_in_roster: this team can only spawn its roster members: ${names}`;
  }
  if (reason === "roster_fixes_agent") {
    return "roster_fixes_agent: roster members keep the role from the team template; omit agentRoleId and agentType";
  }
  return reason;
}

function teammateBranch(name: string, id: string) {
  const slug = TEAM_NAME_PATTERN.test(name) ? name : "member";
  return `team/${slug}-${id.slice(0, 8)}`;
}

function joinPrompts(standing: string, task: string) {
  const parts = [standing.trim(), task.trim()].filter(Boolean);
  return parts.join("\n\n");
}

function userWaitSummary(event: AgentEvent) {
  if (event.type === "permission.requested") return event.request.title;
  if (event.type === "question.requested") return event.question.question;
  return null;
}
