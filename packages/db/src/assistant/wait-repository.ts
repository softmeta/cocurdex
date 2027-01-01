import type { DatabaseSync } from "node:sqlite";
import type {
  AssistantWait,
  WaitCondition,
  WaitFailure,
  WaitSource,
} from "@cocurdex/shared";
import { WAIT_STATUSES } from "@cocurdex/shared";
import { parseJson, type SqliteRow, toNullableString } from "../sqlite-types";

export interface WaitRepository {
  get(id: string): AssistantWait | null;
  /** Waiting and unavailable ones, oldest first. */
  listOpen(): AssistantWait[];
  list(personaId: string | null, limit: number): AssistantWait[];
  insert(wait: AssistantWait): void;
  /** Saves a wait that is still open; false when something else ended it first. */
  update(wait: AssistantWait): boolean;
  deleteByPersona(personaId: string): void;
}

function toWait(row: SqliteRow): AssistantWait {
  return {
    id: String(row.id),
    personaId: String(row.persona_id),
    goalIssueId: toNullableString(row.goal_issue_id),
    source: String(row.source) as WaitSource,
    target: String(row.target),
    title: String(row.title),
    condition: String(row.condition) as WaitCondition,
    baseline: parseJson<Record<string, string>>(row.baseline_json, {}),
    checkId: toNullableString(row.check_id),
    resumeSessionId: toNullableString(row.resume_session_id),
    note: toNullableString(row.note),
    failures: parseJson<WaitFailure[]>(row.failures_json, []),
    attemptLimit: Number(row.attempt_limit),
    deadlineAt: String(row.deadline_at),
    status:
      WAIT_STATUSES.find((status) => status === row.status) ?? "cancelled",
    result: toNullableString(row.result),
    createdAt: String(row.created_at),
    resolvedAt: toNullableString(row.resolved_at),
  };
}

const OPEN = "status IN ('waiting', 'unavailable')";

export function createSqliteWaitRepository(
  database: DatabaseSync,
): WaitRepository {
  const rows = (sql: string, ...args: (string | number | null)[]) =>
    (database.prepare(sql).all(...args) as SqliteRow[]).map(toWait);
  return {
    get: (id) =>
      rows("SELECT * FROM assistant_waits WHERE id = ?", id)[0] ?? null,
    listOpen: () =>
      rows(
        `SELECT * FROM assistant_waits WHERE ${OPEN} ORDER BY created_at ASC, rowid ASC`,
      ),
    list: (personaId, limit) =>
      rows(
        `SELECT * FROM assistant_waits WHERE (?1 IS NULL OR persona_id = ?1)
         ORDER BY created_at DESC, rowid DESC LIMIT ?2`,
        personaId,
        limit,
      ),
    insert(wait) {
      database
        .prepare(
          `INSERT INTO assistant_waits (
             id, persona_id, goal_issue_id, source, target, title, condition,
             baseline_json, check_id, resume_session_id, note, failures_json,
             attempt_limit, deadline_at, status, result, created_at, resolved_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          wait.id,
          wait.personaId,
          wait.goalIssueId,
          wait.source,
          wait.target,
          wait.title,
          wait.condition,
          JSON.stringify(wait.baseline),
          wait.checkId,
          wait.resumeSessionId,
          wait.note,
          JSON.stringify(wait.failures),
          wait.attemptLimit,
          wait.deadlineAt,
          wait.status,
          wait.result,
          wait.createdAt,
          wait.resolvedAt,
        );
    },
    update(wait) {
      const result = database
        .prepare(
          `UPDATE assistant_waits
           SET baseline_json = ?, failures_json = ?, status = ?, result = ?,
               resolved_at = ?
           WHERE id = ? AND ${OPEN}`,
        )
        .run(
          JSON.stringify(wait.baseline),
          JSON.stringify(wait.failures),
          wait.status,
          wait.result,
          wait.resolvedAt,
          wait.id,
        );
      return Number(result.changes) > 0;
    },
    deleteByPersona(personaId) {
      database
        .prepare("DELETE FROM assistant_waits WHERE persona_id = ?")
        .run(personaId);
    },
  };
}
