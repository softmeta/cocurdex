const MINUTE_MS = 60_000;
const CHECK_INTERVAL_MS = MINUTE_MS;

export const WORK_STALL_MARK_MS = 30 * MINUTE_MS;
export const WORK_STALL_NOTIFY_MS = 60 * MINUTE_MS;

export interface WorkStallMonitorDependencies {
  hasActiveRun(sessionId: string): boolean;
  waitingFor(sessionId: string): unknown;
  /** Whether an assistant is responsible for the session, so nobody else is watching it. */
  watches(sessionId: string): Promise<boolean>;
  announceChanged(): void;
  notify(sessionId: string, since: string): Promise<void>;
  onFailed(error: unknown): void;
  now?(): number;
}

interface Activity {
  at: number;
  marked: boolean;
  notified: boolean;
}

/** Notices delegated turns that run without any output or tool activity. */
export class WorkStallMonitor {
  private readonly activity = new Map<string, Activity>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly deps: WorkStallMonitorDependencies) {}

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.check().catch((error: unknown) => this.deps.onFailed(error));
    }, CHECK_INTERVAL_MS);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  onAgentEvent(event: { type: string; sessionId: string }) {
    const previous = this.activity.get(event.sessionId);
    if (!this.deps.hasActiveRun(event.sessionId)) {
      this.activity.delete(event.sessionId);
    } else {
      this.activity.set(event.sessionId, {
        at: this.now(),
        marked: false,
        notified: false,
      });
    }
    if (previous?.marked) this.deps.announceChanged();
  }

  /** When a running turn went quiet, once that is long enough to matter. */
  stalledSince(sessionId: string): string | null {
    const entry = this.activity.get(sessionId);
    if (!entry || !this.deps.hasActiveRun(sessionId)) return null;
    if (this.deps.waitingFor(sessionId)) return null;
    return this.now() - entry.at >= WORK_STALL_MARK_MS
      ? new Date(entry.at).toISOString()
      : null;
  }

  async check() {
    for (const [sessionId, entry] of [...this.activity]) {
      if (this.deps.waitingFor(sessionId)) {
        // Time the user takes to answer is not the agent's silence.
        this.activity.set(sessionId, { ...entry, at: this.now() });
        continue;
      }
      const since = this.stalledSince(sessionId);
      if (!since || (entry.marked && entry.notified)) continue;
      if (!(await this.deps.watches(sessionId))) continue;
      if (this.activity.get(sessionId) !== entry) continue;
      const due = this.now() - entry.at >= WORK_STALL_NOTIFY_MS;
      const notify = due && !entry.notified;
      this.activity.set(sessionId, {
        ...entry,
        marked: true,
        notified: entry.notified || notify,
      });
      if (!entry.marked) this.deps.announceChanged();
      if (notify) await this.deps.notify(sessionId, since);
    }
  }

  private now() {
    return this.deps.now?.() ?? Date.now();
  }
}
