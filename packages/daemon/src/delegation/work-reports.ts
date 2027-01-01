import type { WorkReportRepository } from "@cocurdex/db";
import type { DelegatedWorkMode, RoutineReport } from "@cocurdex/shared";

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

  isHandedBack(sessionId: string) {
    return this.repository.handedBackAt(sessionId) !== null;
  }

  handBack(sessionId: string) {
    this.repository.handBack(sessionId, this.now());
  }

  endHandBack(sessionId: string) {
    this.repository.endHandBack(sessionId);
  }

  mode(sessionId: string) {
    return this.repository.mode(sessionId);
  }

  setMode(sessionId: string, mode: DelegatedWorkMode) {
    this.repository.setMode(sessionId, mode, this.now());
  }

  forRun(sessionId: string, runId: string): RoutineReport | null {
    const recorded = this.repository.latest(sessionId);
    return recorded && recorded.runId === runId ? recorded.report : null;
  }
}
