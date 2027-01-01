import crypto from "node:crypto";
import type { WaitRepository } from "@cocurdex/db";
import {
  type AssistantWait,
  type CreateWaitPayload,
  type IssueRecord,
  issueVerdict,
  type ListWaitsPayload,
  type PullRequestState,
  pullRequestVerdict,
  ReasonError,
  WAIT_ATTEMPT_LIMIT,
  WAIT_CONDITIONS,
  WAIT_MAX_DAYS,
  type WaitVerdict,
} from "@cocurdex/shared";
import { logDaemonDiagnostic } from "../diagnostics";
import {
  PullRequestAccessError,
  type PullRequestProvider,
} from "./pull-requests";

const DAY_MS = 24 * 60 * 60_000;
const DEFAULT_DEADLINE_MS = 3 * DAY_MS;
const LIST_LIMIT = 100;
const NOTE_LIMIT = 2_000;

export const WAIT_POLL = {
  intervalMs: 60_000,
  /** Errors double the pause up to this. */
  maxIntervalMs: 15 * 60_000,
  /** Other events must not make us read the same pull request again at once. */
  minIntervalMs: 30_000,
} as const;

export interface WaitServiceDeps {
  repository: WaitRepository;
  providers: readonly PullRequestProvider[];
  /** What the assistant may read pull requests with. */
  token(personaId: string): Promise<string | null>;
  session(
    id: string,
  ): Promise<{ title: string; busy: boolean; outcome: string } | null>;
  issue(ref: string): Promise<IssueRecord | null>;
  goal(personaId: string, goal: string): Promise<string>;
  /** The goal waits for this, or no longer does. */
  onWaiting(wait: AssistantWait): Promise<void>;
  /** Null when it was cancelled. */
  onEnded(wait: AssistantWait, verdict: WaitVerdict | null): Promise<void>;
  /** Hands the failure to the work session; false when that is not possible. */
  resume(wait: AssistantWait, failure: string): Promise<boolean>;
  wake(wait: AssistantWait, key: string, content: string): Promise<void>;
  /** Asks the user to sign in, once for all waits it holds up. */
  requestSignIn(wait: AssistantWait): Promise<void>;
  announceChanged(): void;
  now?: () => Date;
}

function readKey(wait: AssistantWait) {
  return `${wait.personaId} ${wait.target}`;
}

function describe(wait: AssistantWait) {
  const what = {
    finished: "to finish",
    closed: "to be closed",
    status_changed: "to change status",
    checks_finished: "checks to finish",
    reviewed: "to be reviewed",
    merged: "to be merged",
  }[wait.condition];
  return `${wait.title} ${what}`;
}

export function waitLabel(wait: AssistantWait) {
  return describe(wait);
}

function eventText(wait: AssistantWait, text: string) {
  return [
    `[You waited for ${describe(wait)}. The user did not write this message.]`,
    text,
    ...(wait.note ? [`Your note: ${wait.note}`] : []),
  ].join("\n");
}

/** Watches what assistants wait for, so they do not have to keep asking. */
export class WaitService {
  private running = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private checking: Promise<void> | null = null;
  private checkAgain = false;
  private readonly retries = new Map<string, { at: number; pause: number }>();

  constructor(private readonly deps: WaitServiceDeps) {}

  start() {
    this.running = true;
    void this.check();
  }

  async stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.checking;
  }

  list(payload: ListWaitsPayload = {}) {
    const waits = this.deps.repository.list(
      payload.personaId ?? null,
      LIST_LIMIT,
    );
    return payload.all
      ? waits
      : waits.filter(
          (wait) => wait.status === "waiting" || wait.status === "unavailable",
        );
  }

  openFor(goalIssueId: string) {
    return this.deps.repository
      .listOpen()
      .filter((wait) => wait.goalIssueId === goalIssueId);
  }

  async create(payload: CreateWaitPayload): Promise<AssistantWait> {
    const conditions: readonly string[] = WAIT_CONDITIONS[payload.source] ?? [];
    if (!conditions.includes(payload.condition)) {
      throw new ReasonError(
        "payload.invalid",
        `A ${payload.source} can be waited for with: ${conditions.join(", ")}`,
      );
    }
    const now = this.now();
    const deadline = payload.deadlineAt
      ? Date.parse(payload.deadlineAt)
      : now.getTime() + DEFAULT_DEADLINE_MS;
    if (
      !(deadline > now.getTime()) ||
      deadline > now.getTime() + WAIT_MAX_DAYS * DAY_MS
    ) {
      throw new ReasonError(
        "payload.invalid",
        `The deadline must be within the next ${WAIT_MAX_DAYS} days.`,
      );
    }
    if (payload.check && !payload.goal) {
      throw new ReasonError("payload.invalid", "A check belongs to a goal.");
    }
    const subject = await this.subject(payload);
    const wait: AssistantWait = {
      id: crypto.randomUUID(),
      personaId: payload.personaId,
      goalIssueId: payload.goal
        ? await this.deps.goal(payload.personaId, payload.goal)
        : null,
      source: payload.source,
      ...subject,
      condition: payload.condition,
      checkId: payload.check ?? null,
      resumeSessionId: payload.resumeSession ?? null,
      note: payload.note?.trim().slice(0, NOTE_LIMIT) || null,
      failures: [],
      attemptLimit: WAIT_ATTEMPT_LIMIT,
      deadlineAt: new Date(deadline).toISOString(),
      status: "waiting",
      result: null,
      createdAt: now.toISOString(),
      resolvedAt: null,
    };
    const same = this.deps.repository
      .listOpen()
      .find(
        (open) =>
          open.personaId === wait.personaId &&
          open.source === wait.source &&
          open.target === wait.target &&
          open.condition === wait.condition &&
          open.goalIssueId === wait.goalIssueId,
      );
    if (same) return same;
    this.deps.repository.insert(wait);
    await this.deps.onWaiting(wait);
    this.deps.announceChanged();
    if (this.running) void this.check();
    return wait;
  }

  async cancel(id: string, personaId?: string | null) {
    const wait = this.deps.repository.get(id);
    if (!wait || (personaId && wait.personaId !== personaId)) {
      throw new ReasonError("wait.notFound", `Wait ${id} was not found`);
    }
    if (this.end(wait, "cancelled", null)) {
      await this.deps.onEnded(wait, null);
      this.deps.announceChanged();
    }
    return this.deps.repository.get(id) ?? wait;
  }

  cancelForGoal(goalIssueId: string) {
    for (const wait of this.openFor(goalIssueId)) {
      this.end(wait, "cancelled", null);
    }
  }

  forgetPersona(personaId: string) {
    this.deps.repository.deleteByPersona(personaId);
  }

  /** The user signed in again, so what was held up is looked at once more. */
  resumeUnavailable(personaId: string | null = null) {
    for (const wait of this.deps.repository.listOpen()) {
      if (wait.status !== "unavailable") continue;
      if (personaId && wait.personaId !== personaId) continue;
      this.deps.repository.update({ ...wait, status: "waiting" });
      this.retries.delete(readKey(wait));
    }
    this.deps.announceChanged();
    void this.check();
  }

  /** Something the daemon itself knows about changed. */
  poke(source: "session" | "issue", target: string) {
    if (!this.running) return;
    const concerned = this.deps.repository
      .listOpen()
      .some((wait) => wait.source === source && wait.target === target);
    if (concerned) void this.check();
  }

  check(): Promise<void> {
    this.checkAgain = true;
    this.checking ??= this.checkUntilQuiet()
      .catch((error: unknown) =>
        logDaemonDiagnostic("warn", "wait.checkFailed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      )
      .finally(() => {
        this.checking = null;
        this.schedule();
      });
    return this.checking;
  }

  private async checkUntilQuiet() {
    while (this.checkAgain) {
      this.checkAgain = false;
      await this.checkAll();
    }
  }

  private async checkAll() {
    const reads = new Map<string, Promise<PullRequestState | null>>();
    for (const wait of this.deps.repository.listOpen()) {
      if (!this.running) return;
      try {
        await this.checkOne(wait, reads);
      } catch (error) {
        logDaemonDiagnostic("warn", "wait.checkFailed", {
          waitId: wait.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  private async checkOne(
    wait: AssistantWait,
    reads: Map<string, Promise<PullRequestState | null>>,
  ) {
    const verdict: WaitVerdict =
      wait.status === "unavailable"
        ? { kind: "waiting" }
        : await this.verdict(wait, reads);
    if (verdict.kind !== "waiting") return this.settle(wait, verdict);
    if (verdict.baseline) {
      this.deps.repository.update({
        ...wait,
        baseline: { ...wait.baseline, ...verdict.baseline },
      });
    }
    if (Date.parse(wait.deadlineAt) > this.now().getTime()) return;
    const last = wait.failures.at(-1);
    await this.conclude(
      wait,
      "expired",
      { kind: "waiting" },
      [
        "The deadline passed and it did not happen.",
        ...(last ? [`The last failure: ${last.summary}`] : []),
        "Look at how things stand and decide what to do, or tell the user.",
      ].join(" "),
    );
  }

  private async verdict(
    wait: AssistantWait,
    reads: Map<string, Promise<PullRequestState | null>>,
  ): Promise<WaitVerdict> {
    if (wait.source === "session") {
      const session = await this.deps.session(wait.target);
      if (!session) {
        return { kind: "inconclusive", summary: "The session is gone." };
      }
      return session.busy
        ? { kind: "waiting" }
        : {
            kind: "success",
            summary: `The session ended: ${session.outcome}.`,
          };
    }
    if (wait.source === "issue") {
      const issue = await this.deps.issue(wait.target);
      return issue
        ? issueVerdict(wait, issue)
        : { kind: "inconclusive", summary: "The issue was deleted." };
    }
    const key = readKey(wait);
    const read = reads.get(key) ?? this.readPullRequest(wait);
    reads.set(key, read);
    try {
      const state = await read;
      return state
        ? pullRequestVerdict(wait, state, this.now())
        : { kind: "waiting" };
    } catch (error) {
      if (!(error instanceof PullRequestAccessError)) throw error;
      if (this.deps.repository.update({ ...wait, status: "unavailable" })) {
        await this.deps.requestSignIn(wait);
        this.deps.announceChanged();
      }
      return { kind: "waiting" };
    }
  }

  /** Null while the target is paused after errors, or not due yet. */
  private async readPullRequest(wait: AssistantWait) {
    const key = readKey(wait);
    const retry = this.retries.get(key);
    if (retry && retry.at > this.now().getTime()) return null;
    const provider = this.provider(wait.target);
    try {
      const state = await provider.read(
        wait.target,
        await this.deps.token(wait.personaId),
      );
      this.retries.set(key, {
        at: this.now().getTime() + WAIT_POLL.minIntervalMs,
        pause: WAIT_POLL.intervalMs,
      });
      return state;
    } catch (error) {
      if (error instanceof PullRequestAccessError) throw error;
      const pause = Math.min(
        (retry?.pause ?? WAIT_POLL.intervalMs) * 2,
        WAIT_POLL.maxIntervalMs,
      );
      this.retries.set(key, {
        at: this.now().getTime() + pause,
        pause,
      });
      logDaemonDiagnostic("warn", "wait.readFailed", {
        waitId: wait.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private async settle(
    wait: AssistantWait,
    verdict: Exclude<WaitVerdict, { kind: "waiting" }>,
  ) {
    if (verdict.kind !== "failure") {
      return this.conclude(wait, "matched", verdict, verdict.summary);
    }
    const failures = [
      ...wait.failures,
      { version: verdict.version, summary: verdict.summary },
    ];
    const next = { ...wait, failures };
    const mayResume =
      wait.resumeSessionId !== null && failures.length <= wait.attemptLimit;
    if (mayResume && this.deps.repository.update(next)) {
      if (await this.deps.resume(next, verdict.summary)) {
        this.deps.announceChanged();
        return;
      }
    }
    await this.conclude(
      next,
      "matched",
      verdict,
      failures.map((failure) => failure.summary).join("\n"),
    );
  }

  private async conclude(
    wait: AssistantWait,
    status: "matched" | "expired",
    verdict: WaitVerdict,
    text: string,
  ) {
    // It may have been cancelled while it was being checked.
    if (!this.isOpen(wait.id)) return;
    // Recorded first: the event's id keeps a repeat after a crash from waking the assistant twice.
    await this.deps.wake(wait, `wait-${wait.id}`, eventText(wait, text));
    if (!this.end(wait, status, text)) return;
    await this.deps.onEnded({ ...wait, status, result: text }, verdict);
    this.deps.announceChanged();
  }

  private isOpen(id: string) {
    const status = this.deps.repository.get(id)?.status;
    return status === "waiting" || status === "unavailable";
  }

  private end(
    wait: AssistantWait,
    status: "matched" | "expired" | "cancelled",
    result: string | null,
  ) {
    return this.deps.repository.update({
      ...wait,
      status,
      result,
      resolvedAt: this.now().toISOString(),
    });
  }

  private async subject(
    payload: CreateWaitPayload,
  ): Promise<Pick<AssistantWait, "target" | "title" | "baseline">> {
    if (payload.source === "session") {
      const session = await this.deps.session(payload.target);
      if (!session) {
        throw new ReasonError(
          "wait.targetNotFound",
          `No session matches "${payload.target}".`,
        );
      }
      return { target: payload.target, title: session.title, baseline: {} };
    }
    if (payload.source === "issue") {
      const issue = await this.deps.issue(payload.target);
      if (!issue) {
        throw new ReasonError(
          "wait.targetNotFound",
          `No issue matches "${payload.target}".`,
        );
      }
      return {
        target: issue.id,
        title: `${issue.identifier} ${issue.title}`,
        baseline: { status: issue.status },
      };
    }
    const provider = this.provider(payload.target);
    const target = provider.parse(payload.target) ?? payload.target;
    const state = await provider
      .read(target, await this.deps.token(payload.personaId))
      .catch((error: unknown) => {
        if (error instanceof PullRequestAccessError) return null;
        throw error;
      });
    return {
      target,
      title: target,
      baseline: state
        ? {
            headSha: state.headSha,
            ...(state.latestReview ? { reviewId: state.latestReview.id } : {}),
          }
        : {},
    };
  }

  private provider(reference: string) {
    const provider = this.deps.providers.find(
      (candidate) => candidate.parse(reference) !== null,
    );
    if (provider) return provider;
    throw new ReasonError(
      "wait.targetNotFound",
      "Name the pull request by its URL or as owner/repo#number.",
    );
  }

  private schedule() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.running) return;
    const open = this.deps.repository.listOpen();
    if (open.length === 0) return;
    const now = this.now().getTime();
    const polls = open.some(
      (wait) => wait.source === "pull_request" && wait.status === "waiting",
    );
    const deadline = Math.min(
      ...open.map((wait) => Date.parse(wait.deadlineAt)),
    );
    const pause = Math.min(
      Math.max(deadline - now, 1_000),
      polls ? WAIT_POLL.intervalMs : WAIT_POLL.maxIntervalMs,
    );
    this.timer = setTimeout(() => void this.check(), pause);
    this.timer.unref?.();
  }

  private now() {
    return this.deps.now?.() ?? new Date();
  }
}
