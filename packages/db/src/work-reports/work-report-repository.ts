import type { RoutineReport } from "@cocurdex/shared";

export interface RecordedWorkReport {
  runId: string | null;
  report: RoutineReport;
}

/** Work sessions that report to an assistant, with the last report each one made. */
export interface WorkReportRepository {
  /** Marks a session as reporting before it has made any report. */
  enroll(sessionId: string, now: string): void;
  isEnrolled(sessionId: string): boolean;
  record(
    sessionId: string,
    runId: string | null,
    report: RoutineReport,
    now: string,
  ): void;
  latest(sessionId: string): RecordedWorkReport | null;
  delete(sessionId: string): void;
}
