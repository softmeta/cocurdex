import type { WorkReportRepository } from "@cocurdex/db";
import type { RoutineReport } from "@cocurdex/shared";

/** Reports that delegated work sessions make; stored so a restart between a run and its delivery keeps them. */
export class WorkReports {
  constructor(
    private readonly repository: WorkReportRepository,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  enroll(sessionId: string) {
    this.repository.enroll(sessionId, this.now());
  }

  isEnrolled(sessionId: string) {
    return this.repository.isEnrolled(sessionId);
  }

  record(sessionId: string, runId: string | null, report: RoutineReport) {
    this.repository.record(sessionId, runId, report, this.now());
  }

  handedBackAt(sessionId: string) {
    return this.repository.handedBackAt(sessionId);
  }

  /** Covers every message the user has written so far, even one stamped by a clock ahead of ours. */
  handBack(sessionId: string, lastDirectMessageAt: string) {
    const now = this.now();
    const at =
      Date.parse(lastDirectMessageAt) > Date.parse(now)
        ? lastDirectMessageAt
        : now;
    this.repository.handBack(sessionId, at, now);
  }

  forRun(sessionId: string, runId: string): RoutineReport | null {
    const recorded = this.repository.latest(sessionId);
    return recorded && recorded.runId === runId ? recorded.report : null;
  }
}
