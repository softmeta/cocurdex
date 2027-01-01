import { fenceExternalContent } from "./application-approval";
import type { GoalCheckInput, GoalRef } from "./assistant-goal";
import type { AgentId, DelegationReportOutcome, RunStatus } from "./contracts";
import type { MessageAttachment } from "./message-attachments";
import type { RoutineReport } from "./routine";
import { type RunFailureKind, runFailureKind } from "./run-failure";
import type { RunLimit } from "./run-limits";

export type DelegatedWorkState = RunStatus | "idle" | "archived";

/** inspect: the agent cannot change anything. plan: it proposes a plan the user approves first. */
export const DELEGATED_WORK_MODES = ["inspect", "plan", "edit"] as const;

export type DelegatedWorkMode = (typeof DELEGATED_WORK_MODES)[number];

export const DELEGATED_WORK_DELIVERIES = ["auto", "steer", "queue"] as const;

/** When a follow-up reaches running work: in its current turn, after it, or whichever the agent allows. */
export type DelegatedWorkDelivery = (typeof DELEGATED_WORK_DELIVERIES)[number];

/** What actually happened to a follow-up. */
export type DelegatedWorkDelivered = "started" | "steered" | "queued";

/** What a paired computer understands beyond the first version of remote work. */
export const REMOTE_WORK_FEATURES = [
  "mode",
  "baseRef",
  "attachments",
  "delivery",
] as const;

export type RemoteWorkFeature = (typeof REMOTE_WORK_FEATURES)[number];

export type DelegatedWorkWaitingFor = "permission" | "question" | "plan";

export interface DelegatedWorkHost {
  id: string;
  name: string;
  reachable: boolean;
}

export interface RemoteWorkSnapshot {
  hostId: string;
  hostName: string;
  title: string;
  workspaceId: string;
  workspaceName: string;
  agentType: AgentId;
  agentRoleId: string | null;
  worktreePath: string | null;
}

/** A turn's outcome from the agent that did the work, with the evidence for the goal's checks. */
export interface WorkReport extends RoutineReport {
  checks?: GoalCheckInput[];
  /** It produced something for the user beyond file changes, such as a note or a pull request. */
  deliverable?: boolean;
  /** How the user can see for themselves that it works. */
  verify?: string[];
}

export interface DelegatedWorkRecord {
  sessionId: string;
  personaId: string;
  title: string;
  workspaceId: string;
  workspaceName: string;
  agentType: AgentId;
  agentRoleId: string | null;
  teamTemplateId: string | null;
  worktreePath: string | null;
  state: DelegatedWorkState;
  waitingFor: DelegatedWorkWaitingFor | null;
  /** The user wrote in the session themselves, so it is theirs now and the assistant leaves it be. */
  userTookOver: boolean;
  /** Waiting for a free run slot: the whole computer's or its agent's. Older daemons leave it out. */
  queuedBy?: RunLimit | null;
  /** When a running turn last showed any output or tool activity, once it has been quiet for long. */
  stalledSince?: string | null;
  /** Only in the answer to a follow-up, and absent when a paired computer does not say. */
  delivered?: DelegatedWorkDelivered;
  /** Why the last turn failed; absent from older daemons. */
  failure?: RunFailureKind | null;
  /** What the user asked for that this work belongs to. */
  goal?: GoalRef | null;
  /** Only in the answer to a start that made a new goal: open ones with a similar title. */
  similarGoals?: GoalRef[];
  host: DelegatedWorkHost | null;
  createdAt: string;
  updatedAt: string;
}

export interface DelegationCatalog {
  features?: readonly RemoteWorkFeature[];
  hosts?: { id: string; name: string; status: string }[];
  workspaces: { id: string; name: string; rootPaths: string[] }[];
  agentRoles: {
    id: string;
    name: string;
    description: string | null;
    agentType: AgentId;
  }[];
  teamTemplates: {
    id: string;
    name: string;
    description: string | null;
    members: string[];
  }[];
}

export interface DelegationCatalogQuery {
  host?: string | null;
}

export interface StartDelegatedWorkPayload {
  personaId: string;
  workspace: string;
  prompt: string;
  title?: string | null;
  agentRole?: string | null;
  /** The user chose this agent, so the work never moves to another by itself. */
  pinAgent?: boolean | null;
  teamTemplate?: string | null;
  isolateWorktree?: boolean;
  host?: string | null;
  issue?: string | null;
  /** The request exactly as the user wrote it, shown to the agent apart from the prompt. */
  userWords?: string | null;
  /** Ids of files already attached in the assistant's conversation. */
  attachments?: string[] | null;
  /** Branch, tag, or commit a new worktree starts from; implies isolateWorktree. */
  baseRef?: string | null;
  /** Earlier work of the same assistant that this one continues. */
  fromSessionId?: string | null;
  mode?: DelegatedWorkMode | null;
  /** What the assistant still has to do once the result is back. */
  nextStep?: string | null;
  /** The goal (by its issue) this work belongs to; without one a new goal is made. */
  goal?: string | null;
  doneWhen?: string | null;
  constraints?: string[] | null;
  /** What must be checked before the goal counts as done. */
  checks?: string[] | null;
}

export interface RemoteWorkStartPayload {
  workspace: string;
  prompt: string;
  requesterName: string;
  title?: string | null;
  agentRole?: string | null;
  isolateWorktree?: boolean;
  attachments?: MessageAttachment[];
  baseRef?: string | null;
  mode?: DelegatedWorkMode | null;
}

export type RemoteWorkStarted = Omit<
  RemoteWorkSnapshot,
  "hostId" | "hostName"
> & { sessionId: string };

export interface RemoteWorkTarget {
  sessionId: string;
}

export interface RemoteWorkSendPayload extends RemoteWorkTarget {
  message: string;
  /** The user asked the assistant to continue a session they had taken over. */
  reclaim?: boolean;
  delivery?: DelegatedWorkDelivery;
  requesterName: string;
}

export interface RemoteWorkStatus {
  sessionId: string;
  title: string;
  state: DelegatedWorkState;
  waitingFor: DelegatedWorkWaitingFor | null;
  updatedAt: string;
  latestRun: { id: string; status: RunStatus; error: string | null } | null;
  reply: string | null;
  report?: WorkReport | null;
  /** Whether its turns changed files; hosts before this field leave it out. */
  changedFiles?: boolean;
  /** Hosts before this field never report it; treat a missing value as false. */
  userTookOver?: boolean;
  unsummarized?: boolean;
  queuedBy?: RunLimit | null;
  stalledSince?: string | null;
  delivered?: DelegatedWorkDelivered;
}

export interface SendDelegatedWorkPayload {
  personaId: string;
  sessionId: string;
  message: string;
  delivery?: DelegatedWorkDelivery | null;
  /** Replaces what the assistant planned to do with the result; empty clears it. */
  nextStep?: string | null;
}

export interface DelegatedWorkTarget {
  personaId: string;
  sessionId: string;
}

const OUTCOME_BY_RUN_STATUS: Record<
  Exclude<RunStatus, "running" | "completed">,
  DelegationReportOutcome
> = {
  failed: "failed",
  cancelled: "cancelled",
  interrupted: "interrupted",
};

const OUTCOME_HEADERS: Record<DelegationReportOutcome, string> = {
  finished: "finished its turn",
  ready: "has a result ready",
  needs_you: "needs the user to decide",
  blocked: "is blocked",
  failed: "failed",
  cancelled: "was cancelled",
  interrupted: "was interrupted",
};

const FAILURE_ADVICE: Record<RunFailureKind, string> = {
  quota:
    "The agent's plan is used up. Another agent can go on from this session with work_start and fromSessionId, unless the user chose this one.",
  credential:
    "The agent's sign-in does not work. Ask the user once with request_file; trying again will not help.",
  transient:
    "The connection or the service failed. What the turn already did stays done, so look before repeating anything.",
  permission: "",
  task: "",
};

export const DELEGATED_REPLY_MAX_LENGTH = 6_000;

export function delegationReportOutcome(
  status: RunStatus,
  report: RoutineReport | null,
): DelegationReportOutcome | null {
  if (status === "running") return "interrupted";
  if (status !== "completed") return OUTCOME_BY_RUN_STATUS[status];
  if (!report) return "finished";
  return report.status === "dropped" ? null : report.status;
}

/** Whether a team lead's turn outcome is only a step until its teammates are done. */
export function isInterimTeamOutcome(outcome: DelegationReportOutcome | null) {
  return outcome === null || outcome === "finished" || outcome === "ready";
}

export function delegatedWorkReportMessageId(runId: string) {
  return `delegation-report-${runId}`;
}

export function renderDelegatedWorkBriefing(
  personaName: string,
  prompt: string,
  canReport = false,
) {
  const reporting = canReport
    ? " Before you end each turn, call work_report once: ready with a result, dropped when there is nothing for the user, needs_you with the question they must answer, blocked or failed with why. Write its summary for the assistant: the outcome, what the user must review or decide, and what you did not verify."
    : "";
  return `[Task from the personal assistant "${personaName}". Your final reply is reported back to it.${reporting}]\n${prompt}`;
}

const USER_WORDS_MAX_LENGTH = 8_000;

export interface ContinuedWork {
  sessionId: string;
  title: string;
  worktreePath: string | null;
  result: string | null;
  changedFiles: readonly string[];
}

const CHANGED_FILES_SHOWN = 40;

function renderContinuedWork(work: ContinuedWork) {
  const shown = work.changedFiles.slice(0, CHANGED_FILES_SHOWN);
  const hidden = work.changedFiles.length - shown.length;
  return [
    `This continues the earlier work session "${work.title}" (cocurdex://session/${work.sessionId}).`,
    work.worktreePath ? `It worked in ${work.worktreePath}.` : "",
    shown.length > 0
      ? `Files it changed:\n${shown.map((file) => `- ${file}`).join("\n")}${hidden > 0 ? `\n- and ${hidden} more` : ""}`
      : "",
    work.result ? `Its last result:\n${shortenedReply(work.result, null)}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** The task as the agent reads it, with what the user wrote kept apart from what the assistant adds. */
export function renderWorkPrompt(input: {
  prompt: string;
  userWords: string | null;
  continues: ContinuedWork | null;
}) {
  const words = input.userWords?.trim();
  return [
    input.prompt,
    words && words !== input.prompt
      ? `The user's own words:\n${words
          .slice(0, USER_WORDS_MAX_LENGTH)
          .split("\n")
          .map((line) => `> ${line}`)
          .join("\n")}`
      : "",
    input.continues ? renderContinuedWork(input.continues) : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

function shortenedReply(reply: string, readMore: string | null) {
  if (reply.length <= DELEGATED_REPLY_MAX_LENGTH) return reply;
  const note = readMore
    ? `[Reply shortened. ${readMore}]`
    : "[Reply shortened.]";
  return `${reply.slice(0, DELEGATED_REPLY_MAX_LENGTH)}\n${note}`;
}

export function renderDelegatedWorkReport(input: {
  title: string;
  sessionId: string;
  outcome: DelegationReportOutcome;
  error: string | null;
  report: RoutineReport | null;
  reply: string | null;
  readMore: string | null;
  unsummarized?: boolean;
  nextStep?: string | null;
  /** Calls that failed or were refused, for a turn that said nothing about itself. */
  problems?: readonly string[];
}) {
  const header = `[Work session "${input.title}" you delegated ${OUTCOME_HEADERS[input.outcome]}. The user does not see this message. Tell them in your own words what came out of it, what they must review or decide, and how sure the result is; do not retell how the work was done or repeat an outcome you already told them. Link the session as cocurdex://session/${input.sessionId}.]`;
  const report = input.report;
  const body = [
    input.error
      ? `Error: ${input.error}\n${FAILURE_ADVICE[runFailureKind(input.error)]}`.trim()
      : "",
    input.unsummarized
      ? "Its teammates finished after this, and the lead has not summed up their results."
      : "",
    report
      ? `Summary:\n${fenceExternalContent(report.summary, `work session ${input.sessionId}`)}`
      : "",
    report?.question ? `Question for the user: ${report.question}` : "",
    !report && input.reply
      ? fenceExternalContent(
          shortenedReply(input.reply, input.readMore),
          `work session ${input.sessionId}`,
        )
      : "",
    !report && !input.reply && input.problems?.length
      ? `It ended without a reply. Calls that did not work:\n${input.problems.map((problem) => `- ${problem}`).join("\n")}`
      : "",
    input.nextStep
      ? `Next step you planned for this result: ${input.nextStep}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  return body ? `${header}\n${body}` : header;
}
