import type { DelegatedWorkMode, DelegatedWorkRecord } from "./delegated-work";
import type { IssueStatusCategory } from "./issues";

/** One thing the user asked an assistant for. Its issue holds the title, discussion, and links. */
export const GOAL_PHASES = [
  "queued",
  "active",
  "waiting_user",
  "waiting_event",
  "review",
  "done",
  "dropped",
] as const;

export type GoalPhase = (typeof GOAL_PHASES)[number];

export const GOAL_CHECK_STATES = ["todo", "done", "blocked"] as const;

export type GoalCheckState = (typeof GOAL_CHECK_STATES)[number];

export interface GoalCheck {
  id: string;
  text: string;
  state: GoalCheckState;
  /** What was actually run and how it came out, or why it could not be. */
  result: string | null;
}

/** How a queued goal starts once there is room for it. */
export interface GoalWorkPlan {
  workspace: string | null;
  prompt: string | null;
  agentRole: string | null;
  teamTemplate: string | null;
  host: string | null;
  isolateWorktree: boolean;
  baseRef: string | null;
  mode: DelegatedWorkMode;
}

export const GOAL_HOLD_REASONS = [
  "paused",
  "blocked",
  "no-workspace",
  "host-offline",
  "no-slot",
  "start-failed",
] as const;

/** Why a queued goal has not started. */
export type GoalHoldReason = (typeof GOAL_HOLD_REASONS)[number];

export interface GoalHold {
  reason: GoalHoldReason;
  /** The blocking issue, or what went wrong. */
  detail: string | null;
}

export interface AssistantGoal {
  issueId: string;
  personaId: string;
  phase: GoalPhase;
  doneWhen: string;
  constraints: string[];
  conclusion: string | null;
  checks: GoalCheck[];
  nextAction: string | null;
  waitingFor: string | null;
  acceptanceSteps: string[];
  /** It changed code or produced something, so the user looks at it before it counts as done. */
  deliverable: boolean;
  plan: GoalWorkPlan | null;
  hold: GoalHold | null;
  /** The user asked to look at the result later. */
  snoozedUntil: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export interface AssistantGoalRecord extends AssistantGoal {
  identifier: string;
  title: string;
  description: string | null;
  priority: string;
  workspaceId: string | null;
  statusCategory: IssueStatusCategory | null;
  /** Newest first. */
  work: DelegatedWorkRecord[];
}

export interface GoalRef {
  issueId: string;
  identifier: string;
  title: string;
}

export interface GoalCheckInput {
  id?: string | null;
  text?: string | null;
  state?: GoalCheckState | null;
  result?: string | null;
}

export interface GoalFields {
  title?: string | null;
  doneWhen?: string | null;
  constraints?: string[] | null;
  checks?: GoalCheckInput[] | null;
  nextAction?: string | null;
  waitingFor?: string | null;
  acceptanceSteps?: string[] | null;
  conclusion?: string | null;
  deliverable?: boolean | null;
}

export interface CreateGoalPayload extends GoalFields {
  personaId: string;
  /** Tracks this issue; without it a new one is created from the title. */
  issue?: string | null;
  description?: string | null;
  workspaceId?: string | null;
  priority?: string | null;
  /** Waits for a free place and then starts by itself. */
  queue?: Partial<GoalWorkPlan> | null;
}

export interface UpdateGoalPayload extends GoalFields {
  goal: string;
  personaId?: string | null;
  phase?: Extract<
    GoalPhase,
    "active" | "waiting_user" | "waiting_event"
  > | null;
  expectedRevision?: number | null;
}

export interface FinishGoalPayload extends GoalFields {
  goal: string;
  personaId?: string | null;
}

export interface GoalTarget {
  goal: string;
  personaId?: string | null;
}

export interface ReopenGoalPayload extends GoalTarget {
  /** What should change, in the user's words; it goes back to the session that did the work. */
  feedback?: string | null;
}

export interface DropGoalPayload extends GoalTarget {
  reason?: string | null;
}

export interface ListGoalsPayload {
  personaId?: string | null;
  /** Also those done or dropped; otherwise only what is open. */
  closed?: boolean;
}

export const GOAL_TEXT_MAX_LENGTH = 4_000;
export const GOAL_LIST_MAX_ITEMS = 30;

export function isOpenGoalPhase(phase: GoalPhase) {
  return phase !== "done" && phase !== "dropped";
}

const GOAL_PRIORITIES = ["urgent", "high", "medium", "low"];

/** What starts next: by priority, then the oldest. */
export function orderQueuedGoals<
  T extends Pick<AssistantGoalRecord, "phase" | "priority" | "createdAt">,
>(goals: readonly T[]): T[] {
  const rank = (goal: T) => {
    const index = GOAL_PRIORITIES.indexOf(goal.priority);
    return index < 0 ? GOAL_PRIORITIES.length : index;
  };
  return goals
    .filter((goal) => goal.phase === "queued")
    .sort(
      (left, right) =>
        rank(left) - rank(right) ||
        Date.parse(left.createdAt) - Date.parse(right.createdAt),
    );
}

const STALE_GOAL_MS = 30 * 60_000;

/**
 * Whether a goal that came from the queue takes one of its places. One that waits for the user, or
 * that nobody has touched since its work ended, does not hold up the rest.
 */
export function isGoalAdvancing(
  goal: Pick<AssistantGoalRecord, "phase" | "plan" | "work" | "updatedAt">,
  now: Date,
) {
  if (!goal.plan) return false;
  if (goal.phase === "waiting_event") return true;
  if (goal.phase !== "active") return false;
  return (
    goal.work.some((work) => work.state === "running" || work.queuedBy) ||
    now.getTime() - Date.parse(goal.updatedAt) < STALE_GOAL_MS
  );
}

/** Switches off starting queued goals for every assistant. */
export const ASSISTANT_QUEUE_PAUSED_SETTING_KEY = "assistant.queuePaused";

export interface AssistantQueueState {
  paused: boolean;
}

const TRANSITIONS: Record<GoalPhase, readonly GoalPhase[]> = {
  queued: ["active", "waiting_user", "dropped", "done"],
  active: [
    "queued",
    "waiting_user",
    "waiting_event",
    "review",
    "done",
    "dropped",
  ],
  waiting_user: ["active", "waiting_event", "review", "done", "dropped"],
  waiting_event: ["active", "waiting_user", "review", "done", "dropped"],
  review: ["active", "done", "dropped"],
  done: ["active"],
  dropped: ["active"],
};

export function canMoveGoal(from: GoalPhase, to: GoalPhase) {
  return from === to || TRANSITIONS[from].includes(to);
}

export function openGoalChecks(checks: readonly GoalCheck[]) {
  return checks.filter((check) => check.state === "todo");
}

/** Code changes, deliverables, and unverified checks are the user's to look at; plain answers are not. */
export function finishedGoalPhase(goal: {
  deliverable: boolean;
  checks: readonly GoalCheck[];
}): "review" | "done" {
  return goal.deliverable ||
    goal.checks.some((check) => check.state === "blocked")
    ? "review"
    : "done";
}

function titleWords(title: string) {
  const text = title.toLowerCase().normalize("NFKC");
  const words = new Set(text.match(/[a-z0-9]{2,}/g) ?? []);
  const wide = text.match(
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu,
  );
  for (const run of wide ?? []) {
    for (let index = 0; index + 1 < run.length; index += 1) {
      words.add(run.slice(index, index + 2));
    }
  }
  return words;
}

const SIMILAR_TITLE = 0.5;

/** Open goals whose titles overlap this one. They are candidates to ask about, never merged by title alone. */
export function similarGoals<T extends { title: string }>(
  title: string,
  goals: readonly T[],
): T[] {
  const words = titleWords(title);
  if (words.size === 0) return [];
  return goals.filter((goal) => {
    const other = titleWords(goal.title);
    const shared = [...words].filter((word) => other.has(word)).length;
    return shared / Math.min(words.size, other.size || 1) >= SIMILAR_TITLE;
  });
}

/** What the agent doing the work must know about the goal, and the checks it reports on. */
export function renderGoalBriefing(
  goal: Pick<AssistantGoal, "doneWhen" | "constraints" | "checks">,
) {
  const checks = openGoalChecks(goal.checks);
  return [
    goal.doneWhen ? `Done when: ${goal.doneWhen}` : "",
    goal.constraints.length > 0
      ? `Constraints:\n${goal.constraints.map((item) => `- ${item}`).join("\n")}`
      : "",
    checks.length > 0
      ? `Checks to report in work_report, each with what you ran and how it came out:\n${checks
          .map((check) => `- [${check.id}] ${check.text}`)
          .join("\n")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}
