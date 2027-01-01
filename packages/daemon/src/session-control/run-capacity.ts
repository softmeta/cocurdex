import {
  type AgentId,
  type AgentRunLimits,
  decideRunAdmission,
  delegatedRunTimeoutMs,
  isDelegatedSession,
  type RunAdmission,
  type RunLimit,
  type RunRecord,
  type RunSource,
  type SessionRecord,
} from "@cocurdex/shared";
import { RunAdmissionQueue } from "./run-admission-queue";

export interface RunCapacityDeps {
  readLimits(): Promise<AgentRunLimits>;
  activeRuns(): readonly Pick<RunRecord, "sessionId" | "agentType">[];
  getSession(sessionId: string): Promise<SessionRecord | null>;
  hasActiveRun(sessionId: string): boolean;
  dispatchQueued(sessionId: string): Promise<unknown>;
  expireRun(sessionId: string, runId: string, reason: string): Promise<void>;
  track(work: Promise<unknown>): void;
  onError(error: unknown): void;
}

export class RunCapacity {
  private readonly queue = new RunAdmissionQueue();
  private readonly deadlines = new Map<string, ReturnType<typeof setTimeout>>();
  private pass: Promise<void> = Promise.resolve();
  private readonly heldBy = new Map<string, RunLimit | null>();
  /** Runs let through that have not started yet, so parallel starts cannot share one slot. */
  private readonly reserved = new Map<string, AgentId>();
  private closed = false;

  constructor(private readonly deps: RunCapacityDeps) {}

  /** Takes a slot for the run until `settle`, or names the limit it must wait on. */
  async admit(
    session: Pick<SessionRecord, "id" | "agentType">,
    source: RunSource,
  ): Promise<RunAdmission> {
    if (source === "user") return { admit: true };
    const limits = await this.deps.readLimits();
    const taken = new Map(this.reserved);
    for (const run of this.deps.activeRuns()) {
      if (run.agentType) taken.set(run.sessionId, run.agentType);
    }
    taken.delete(session.id);
    const verdict = decideRunAdmission({
      agentType: session.agentType,
      activeAgentTypes: [...taken.values()],
      limits,
    });
    if (verdict.admit) this.reserved.set(session.id, session.agentType);
    return verdict;
  }

  /** The admitted run started or failed to; from here on only an active run holds the slot. */
  settle(sessionId: string) {
    this.reserved.delete(sessionId);
  }

  hold(sessionId: string, limit: RunLimit | null) {
    this.queue.enqueue(sessionId);
    this.heldBy.set(sessionId, limit);
  }

  /** The limit a held session waits on, or null when it is not waiting for a slot. */
  limitOn(sessionId: string): RunLimit | null {
    if (!this.isHeld(sessionId) || this.deps.hasActiveRun(sessionId)) {
      return null;
    }
    return this.heldBy.get(sessionId) ?? "host";
  }

  /** Starts held sessions that fit now, oldest first. */
  startWaiting() {
    if (this.queue.waiting().length === 0 || this.closed) return;
    this.pass = this.pass
      .then(() => this.admitWaiting())
      .catch((error: unknown) => this.deps.onError(error));
    this.deps.track(this.pass);
  }

  isHeld(sessionId: string) {
    return this.queue.isWaiting(sessionId);
  }

  whenAdmitted(sessionId: string) {
    return this.queue.whenAdmitted(sessionId);
  }

  release(sessionId: string, reason: Error) {
    this.queue.cancel(sessionId, reason);
  }

  async armDeadline(session: SessionRecord, runId: string) {
    if (!isDelegatedSession(session)) return;
    const limits = await this.deps.readLimits();
    const timeoutMs = delegatedRunTimeoutMs(limits);
    if (timeoutMs === null || this.closed) return;
    const reason = `Run timed out after ${limits.delegatedRunTimeoutMinutes} minutes`;
    const timer = setTimeout(() => {
      this.deadlines.delete(runId);
      this.deps.track(
        this.deps
          .expireRun(session.id, runId, reason)
          .catch((error: unknown) => this.deps.onError(error)),
      );
    }, timeoutMs);
    timer.unref?.();
    this.deadlines.set(runId, timer);
  }

  onRunEnded(run: RunRecord) {
    const timer = this.deadlines.get(run.id);
    if (timer) clearTimeout(timer);
    this.deadlines.delete(run.id);
    this.startWaiting();
  }

  close(reason: Error) {
    this.closed = true;
    for (const timer of this.deadlines.values()) clearTimeout(timer);
    this.deadlines.clear();
    this.queue.cancelAll(reason);
  }

  private async admitWaiting() {
    for (const sessionId of this.queue.waiting()) {
      if (this.closed) return;
      if (this.deps.hasActiveRun(sessionId)) continue;
      const session = await this.deps.getSession(sessionId);
      if (!session || session.archivedAt) {
        this.queue.cancel(sessionId, new Error("Session is gone"));
        continue;
      }
      const verdict = await this.admit(session, "assistant");
      if (!verdict.admit) {
        this.heldBy.set(sessionId, verdict.limit);
        continue;
      }
      try {
        await this.deps.dispatchQueued(sessionId);
        this.queue.admitted(sessionId);
      } catch (error) {
        this.queue.cancel(
          sessionId,
          error instanceof Error ? error : new Error(String(error)),
        );
      } finally {
        this.settle(sessionId);
      }
    }
  }
}
