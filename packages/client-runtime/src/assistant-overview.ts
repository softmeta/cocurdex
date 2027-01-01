import {
  type AgentRequestRecord,
  type AssistantGoalRecord,
  type DelegatedWorkRecord,
  INBOX_FAILURE_KINDS,
  INBOX_NEEDS_YOU_KINDS,
  type InboxItem,
  isOpenGoalPhase,
  orderQueuedGoals,
} from "@cocurdex/shared";
import {
  type DelegatedWorkStatus,
  delegatedWorkStatus,
  isActiveDelegatedWork,
} from "./delegated-work-status";

export interface AssistantOverviewSources {
  homeSessionId: string;
  /** Empty for a computer whose daemon does not know goals yet; its work is then listed as it is. */
  goals: readonly AssistantGoalRecord[];
  work: readonly DelegatedWorkRecord[];
  requests: readonly AgentRequestRecord[];
  inbox: readonly InboxItem[];
  routines: readonly { id: string; sessionId: string | null }[];
  now: Date;
}

export type AssistantNeed =
  | { kind: "request"; id: string; request: AgentRequestRecord }
  | { kind: "inbox"; id: string; item: InboxItem };

export interface AssistantOverviewSections {
  needsYou: AssistantNeed[];
  review: AssistantGoalRecord[];
  /** In review, but the user asked to look at them later. */
  snoozed: AssistantGoalRecord[];
  active: AssistantGoalRecord[];
  queued: AssistantGoalRecord[];
  recent: AssistantGoalRecord[];
  /** Sessions that belong to no goal shown here. */
  looseWork: DelegatedWorkRecord[];
  looseResults: DelegatedWorkRecord[];
}

const RECENT_GOALS = 20;

function newestFirst(
  left: { updatedAt: string },
  right: { updatedAt: string },
) {
  return right.updatedAt.localeCompare(left.updatedAt);
}

function neededItems(sources: AssistantOverviewSources): AssistantNeed[] {
  const sessionIds = new Set([
    sources.homeSessionId,
    ...sources.work.map((work) => work.sessionId),
    ...sources.routines.flatMap(({ sessionId }) =>
      sessionId ? [sessionId] : [],
    ),
  ]);
  const routineIds = new Set(sources.routines.map(({ id }) => id));
  const requests = new Map(
    sources.requests.map((request) => [request.id, request]),
  );
  return sources.inbox.flatMap((item): AssistantNeed[] => {
    const own =
      (item.sessionId !== null && sessionIds.has(item.sessionId)) ||
      (item.routineId !== null && routineIds.has(item.routineId));
    const needed =
      INBOX_NEEDS_YOU_KINDS.includes(item.kind) ||
      INBOX_FAILURE_KINDS.includes(item.kind);
    if (!own || !needed) return [];
    const request = item.requestId ? requests.get(item.requestId) : undefined;
    return [
      request
        ? { kind: "request", id: item.id, request }
        : { kind: "inbox", id: item.id, item },
    ];
  });
}

/** What an assistant's overview shows, in order; the same on every client. */
export function assistantOverviewSections(
  sources: AssistantOverviewSources,
): AssistantOverviewSections {
  const { goals, now } = sources;
  const shown = new Set(
    goals.flatMap((goal) => goal.work.map((work) => work.sessionId)),
  );
  const loose = sources.work.filter((work) => !shown.has(work.sessionId));
  const review = goals
    .filter((goal) => goal.phase === "review")
    .sort((left, right) => left.updatedAt.localeCompare(right.updatedAt));
  const later = (goal: AssistantGoalRecord) =>
    goal.snoozedUntil !== null && Date.parse(goal.snoozedUntil) > now.getTime();
  const waiting = (goal: AssistantGoalRecord) =>
    goal.phase === "waiting_user" ? 0 : 1;
  return {
    needsYou: neededItems(sources),
    review: review.filter((goal) => !later(goal)),
    snoozed: review.filter(later),
    active: goals
      .filter(
        (goal) =>
          isOpenGoalPhase(goal.phase) &&
          goal.phase !== "review" &&
          goal.phase !== "queued",
      )
      .sort(
        (left, right) =>
          waiting(left) - waiting(right) || newestFirst(left, right),
      ),
    queued: orderQueuedGoals(goals),
    recent: goals
      .filter((goal) => !isOpenGoalPhase(goal.phase))
      .sort(newestFirst)
      .slice(0, RECENT_GOALS),
    looseWork: loose.filter(isActiveDelegatedWork),
    looseResults: loose
      .filter((work) => !isActiveDelegatedWork(work))
      .sort(newestFirst),
  };
}

export type AssistantGoalStatus =
  | { kind: "work"; status: DelegatedWorkStatus; work: DelegatedWorkRecord }
  | { kind: "waitingForYou" }
  | { kind: "waitingForEvent" }
  | { kind: "inProgress" };

const PRESSING: readonly DelegatedWorkStatus[] = [
  "waitingForYou",
  "waitingOnHost",
  "hostOffline",
  "stalled",
  "running",
  "queued",
];

/** The one thing worth saying about a goal in progress. */
export function assistantGoalStatus(
  goal: Pick<AssistantGoalRecord, "phase" | "work">,
): AssistantGoalStatus {
  const live = goal.work
    .filter(isActiveDelegatedWork)
    .map((work) => ({ work, status: delegatedWorkStatus(work) }));
  for (const status of PRESSING) {
    const match = live.find((entry) => entry.status === status);
    if (match) return { kind: "work", ...match };
  }
  if (goal.phase === "waiting_user") return { kind: "waitingForYou" };
  if (goal.phase === "waiting_event") return { kind: "waitingForEvent" };
  const latest = goal.work[0];
  if (latest?.state === "failed") {
    return { kind: "work", status: "failed", work: latest };
  }
  return { kind: "inProgress" };
}

/** When "later" is: the next morning. */
export function reviewLaterAt(now: Date) {
  const next = new Date(now);
  next.setDate(next.getDate() + 1);
  next.setHours(9, 0, 0, 0);
  return next.toISOString();
}
