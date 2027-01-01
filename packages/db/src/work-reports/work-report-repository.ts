import type { DelegatedWorkMode, RoutineReport } from "@cocurdex/shared";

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
  /** When the user returned a session they took over; null again once they write in it. */
  handedBackAt(sessionId: string): string | null;
  handBack(sessionId: string, now: string): void;
  endHandBack(sessionId: string): void;
  mode(sessionId: string): DelegatedWorkMode | null;
  setMode(sessionId: string, mode: DelegatedWorkMode, now: string): void;
  delete(sessionId: string): void;
}
