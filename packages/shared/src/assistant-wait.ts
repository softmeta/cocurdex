import type { IssueStatusCategory } from "./issues";

export const WAIT_CONDITIONS = {
  session: ["finished"],
  issue: ["closed", "status_changed"],
  pull_request: ["checks_finished", "reviewed", "merged", "closed"],
} as const;

export type WaitSource = keyof typeof WAIT_CONDITIONS;
export type WaitCondition = (typeof WAIT_CONDITIONS)[WaitSource][number];

export const WAIT_STATUSES = [
  "waiting",
  "matched",
  "expired",
  "cancelled",
  /** The source refuses us until the user signs in again. */
  "unavailable",
] as const;
export type WaitStatus = (typeof WAIT_STATUSES)[number];

export const WAIT_ATTEMPT_LIMIT = 2;
export const WAIT_MAX_DAYS = 30;

export interface WaitFailure {
  /** What failed, such as the commit whose checks did. */
  version: string;
  summary: string;
}

/** Something outside the conversation an assistant waits for, checked by the daemon. */
export interface AssistantWait {
  id: string;
  personaId: string;
  goalIssueId: string | null;
  source: WaitSource;
  /** A session id, an issue id, or a pull request as `owner/repo#12`. */
  target: string;
  title: string;
  condition: WaitCondition;
  /** What was there when the wait began, so only later changes count. */
  baseline: Record<string, string>;
  /** The goal's check a success completes. */
  checkId: string | null;
  /** The work session a failure goes back to. */
  resumeSessionId: string | null;
  note: string | null;
  failures: WaitFailure[];
  attemptLimit: number;
  deadlineAt: string;
  status: WaitStatus;
  result: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface CreateWaitPayload {
  personaId: string;
  source: WaitSource;
  target: string;
  condition: WaitCondition;
  goal?: string | null;
  check?: string | null;
  resumeSession?: string | null;
  note?: string | null;
  deadlineAt?: string | null;
}

export interface ListWaitsPayload {
  personaId?: string | null;
  all?: boolean | null;
}

/** `none` and `skipped` are not a pass: nothing was verified. */
export type PullRequestChecks =
  | "none"
  | "pending"
  | "passed"
  | "failed"
  | "skipped";

export interface PullRequestState {
  state: "open" | "closed" | "merged";
  headSha: string;
  checks: PullRequestChecks;
  failedChecks: string[];
  latestReview: { id: string; author: string; verdict: string } | null;
}

export type WaitVerdict =
  | { kind: "waiting"; baseline?: Record<string, string> }
  | { kind: "success"; summary: string }
  /** It happened, but it is not what a success would show. */
  | { kind: "inconclusive"; summary: string }
  | { kind: "failure"; version: string; summary: string };

/** Checks can take a moment to appear after a push. */
const NO_CHECKS_GRACE_MS = 10 * 60_000;

const WAITING: WaitVerdict = { kind: "waiting" };

function checksVerdict(
  wait: Pick<AssistantWait, "baseline" | "failures">,
  state: PullRequestState,
  now: Date,
): WaitVerdict {
  const sha = state.headSha.slice(0, 8);
  if (wait.failures.some((failure) => failure.version === state.headSha)) {
    return WAITING;
  }
  switch (state.checks) {
    case "pending":
      return WAITING;
    case "passed":
      return { kind: "success", summary: `All checks passed on ${sha}.` };
    case "failed":
      return {
        kind: "failure",
        version: state.headSha,
        summary: `Checks failed on ${sha}: ${state.failedChecks.join(", ")}.`,
      };
    case "skipped":
      return {
        kind: "inconclusive",
        summary: `Every check on ${sha} was skipped, so nothing was verified.`,
      };
    case "none": {
      const { emptySha, emptySince } = wait.baseline;
      if (emptySha !== state.headSha || !emptySince) {
        return {
          kind: "waiting",
          baseline: {
            emptySha: state.headSha,
            emptySince: now.toISOString(),
          },
        };
      }
      return now.getTime() - Date.parse(emptySince) < NO_CHECKS_GRACE_MS
        ? WAITING
        : {
            kind: "inconclusive",
            summary: `${sha} has no checks, so nothing was verified.`,
          };
    }
  }
}

export function pullRequestVerdict(
  wait: Pick<AssistantWait, "condition" | "baseline" | "failures">,
  state: PullRequestState,
  now: Date,
): WaitVerdict {
  const ended = state.state !== "open";
  switch (wait.condition) {
    case "merged":
      if (state.state === "merged") {
        return { kind: "success", summary: "It was merged." };
      }
      return ended
        ? { kind: "inconclusive", summary: "It was closed without a merge." }
        : WAITING;
    case "closed":
      return ended
        ? {
            kind: "success",
            summary:
              state.state === "merged"
                ? "It was merged."
                : "It was closed without a merge.",
          }
        : WAITING;
    case "reviewed": {
      const review = state.latestReview;
      if (review && review.id !== wait.baseline.reviewId) {
        return {
          kind: "success",
          summary: `${review.author} reviewed it: ${review.verdict}.`,
        };
      }
      break;
    }
    default: {
      const verdict = checksVerdict(wait, state, now);
      if (verdict.kind !== "waiting" || !ended) return verdict;
    }
  }
  return ended
    ? { kind: "inconclusive", summary: `It was ${state.state} meanwhile.` }
    : WAITING;
}

export function issueVerdict(
  wait: Pick<AssistantWait, "condition" | "baseline">,
  issue: { status: string; statusCategory: IssueStatusCategory | null },
): WaitVerdict {
  const closed =
    issue.statusCategory === "completed" || issue.statusCategory === "canceled";
  if (wait.condition === "closed") {
    return closed
      ? { kind: "success", summary: `The issue is ${issue.statusCategory}.` }
      : WAITING;
  }
  return issue.status === wait.baseline.status
    ? WAITING
    : {
        kind: "success",
        summary: `The issue moved from ${wait.baseline.status} to ${issue.status}.`,
      };
}
