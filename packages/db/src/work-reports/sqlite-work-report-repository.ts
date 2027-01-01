import type { DatabaseSync } from "node:sqlite";
import {
  DELEGATED_WORK_MODES,
  type RoutineReportStatus,
  type WorkReport,
} from "@cocurdex/shared";
import type { SqliteRow } from "../sqlite-types";
import type {
  RecordedWorkReport,
  WorkReportRepository,
} from "./work-report-repository";

const REPORT_STATUSES: ReadonlySet<string> = new Set<RoutineReportStatus>([
  "ready",
  "dropped",
  "needs_you",
  "blocked",
  "failed",
]);

function parseReport(json: unknown): WorkReport | null {
  if (typeof json !== "string") return null;
  try {
    const value = JSON.parse(json) as Record<string, unknown>;
    if (typeof value.status !== "string") return null;
    if (!REPORT_STATUSES.has(value.status)) return null;
    return {
      status: value.status as RoutineReportStatus,
      summary: typeof value.summary === "string" ? value.summary : "",
      question: typeof value.question === "string" ? value.question : null,
      ...(Array.isArray(value.checks)
        ? { checks: value.checks as WorkReport["checks"] }
        : {}),
      ...(value.deliverable === true ? { deliverable: true } : {}),
      ...(Array.isArray(value.verify)
        ? { verify: value.verify.map(String) }
        : {}),
    };
  } catch {
    return null;
  }
}

export function createSqliteWorkReportRepository(
  database: DatabaseSync,
): WorkReportRepository {
  const enroll = database.prepare(`
    INSERT INTO work_reports (session_id, run_id, report_json, updated_at)
    VALUES (?, NULL, NULL, ?)
    ON CONFLICT(session_id) DO NOTHING
  `);
  const record = database.prepare(`
    INSERT INTO work_reports (session_id, run_id, report_json, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET
      run_id = excluded.run_id,
      report_json = excluded.report_json,
      updated_at = excluded.updated_at
  `);
  const get = database.prepare(
    "SELECT run_id, report_json FROM work_reports WHERE session_id = ?",
  );
  const getHandedBack = database.prepare(
    "SELECT handed_back_at FROM work_reports WHERE session_id = ?",
  );
  const handBack = database.prepare(`
    INSERT INTO work_reports (session_id, updated_at, handed_back_at)
    VALUES (?, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET
      handed_back_at = excluded.handed_back_at
  `);
  const endHandBack = database.prepare(
    "UPDATE work_reports SET handed_back_at = NULL WHERE session_id = ?",
  );
  const getMode = database.prepare(
    "SELECT mode FROM work_reports WHERE session_id = ?",
  );
  const setMode = database.prepare(`
    INSERT INTO work_reports (session_id, updated_at, mode)
    VALUES (?, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET mode = excluded.mode
  `);
  const remove = database.prepare(
    "DELETE FROM work_reports WHERE session_id = ?",
  );

  return {
    enroll(sessionId, now) {
      enroll.run(sessionId, now);
    },
    isEnrolled(sessionId) {
      return get.get(sessionId) !== undefined;
    },
    record(sessionId, runId, report, now) {
      record.run(sessionId, runId, JSON.stringify(report), now);
    },
    latest(sessionId): RecordedWorkReport | null {
      const row = get.get(sessionId) as SqliteRow | undefined;
      const report = parseReport(row?.report_json);
      if (!row || !report) return null;
      return {
        runId: typeof row.run_id === "string" ? row.run_id : null,
        report,
      };
    },
    handedBackAt(sessionId) {
      const row = getHandedBack.get(sessionId) as SqliteRow | undefined;
      return typeof row?.handed_back_at === "string"
        ? row.handed_back_at
        : null;
    },
    handBack(sessionId, now) {
      handBack.run(sessionId, now, now);
    },
    endHandBack(sessionId) {
      endHandBack.run(sessionId);
    },
    mode(sessionId) {
      const row = getMode.get(sessionId) as SqliteRow | undefined;
      return DELEGATED_WORK_MODES.find((mode) => mode === row?.mode) ?? null;
    },
    setMode(sessionId, mode, now) {
      setMode.run(sessionId, now, mode);
    },
    delete(sessionId) {
      remove.run(sessionId);
    },
  };
}
