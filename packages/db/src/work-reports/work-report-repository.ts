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
  /** When the user last returned a session they had taken over to the assistant. */
  handedBackAt(sessionId: string): string | null;
  handBack(sessionId: string, at: string, now: string): void;
  delete(sessionId: string): void;
}
