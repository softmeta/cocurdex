import type { DatabaseSync } from "node:sqlite";
import type {
  AssistantBatch,
  AssistantEvent,
  BackgroundReport,
  MessageOrigin,
} from "@cocurdex/shared";
import { parseJson, type SqliteRow, toNullableString } from "../sqlite-types";

export interface AssistantEventRepository {
  has(id: string): boolean;
  /** False when the event was already recorded, so one delivered twice is handled once. */
  insert(event: AssistantEvent, status?: "pending" | "done"): boolean;
  pending(personaId: string): AssistantEvent[];
  waitingPersonas(): string[];
  /** Puts the events in a new batch, in one step. */
  open(batch: AssistantBatch, eventIds: readonly string[]): void;
  openBatch(personaId: string): AssistantBatch | null;
  batchForSession(sessionId: string): AssistantBatch | null;
  events(batchId: string): AssistantEvent[];
  saveBatch(batch: AssistantBatch): void;
  finish(batchId: string, at: string): void;
  sessionIds(personaId: string): string[];
  deleteByPersona(personaId: string): void;
}

function toEvent(row: SqliteRow): AssistantEvent {
  return {
    id: String(row.id),
    personaId: String(row.persona_id),
    urgent: Number(row.urgent) === 1,
    content: String(row.content),
    origin: parseJson<MessageOrigin | null>(row.origin_json, null),
    goalIssueId: toNullableString(row.goal_issue_id),
    createdAt: String(row.created_at),
  };
}

function toBatch(row: SqliteRow): AssistantBatch {
  return {
    id: String(row.id),
    personaId: String(row.persona_id),
    sessionId: toNullableString(row.session_id),
    attempts: Number(row.attempts),
    retryAt: toNullableString(row.retry_at),
    report: parseJson<BackgroundReport | null>(row.report_json, null),
    createdAt: String(row.created_at),
  };
}

export function createSqliteAssistantEventRepository(
  database: DatabaseSync,
): AssistantEventRepository {
  const rows = (sql: string, ...args: (string | number | null)[]) =>
    database.prepare(sql).all(...args) as SqliteRow[];
  const one = (sql: string, ...args: (string | number | null)[]) =>
    database.prepare(sql).get(...args) as SqliteRow | undefined;
  return {
    has: (id) =>
      one("SELECT 1 FROM assistant_events WHERE id = ?", id) !== undefined,
    insert(event, status = "pending") {
      const result = database
        .prepare(
          `INSERT OR IGNORE INTO assistant_events (
             id, persona_id, urgent, content, origin_json, goal_issue_id,
             status, created_at, handled_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          event.id,
          event.personaId,
          event.urgent ? 1 : 0,
          event.content,
          event.origin ? JSON.stringify(event.origin) : null,
          event.goalIssueId,
          status,
          event.createdAt,
          status === "done" ? event.createdAt : null,
        );
      return Number(result.changes) > 0;
    },
    pending: (personaId) =>
      rows(
        `SELECT * FROM assistant_events
         WHERE status = 'pending' AND persona_id = ?
         ORDER BY created_at ASC, rowid ASC`,
        personaId,
      ).map(toEvent),
    waitingPersonas: () =>
      rows(
        `SELECT persona_id FROM assistant_events WHERE status = 'pending'
         UNION SELECT persona_id FROM assistant_batches WHERE finished_at IS NULL`,
      ).map((row) => String(row.persona_id)),
    open(batch, eventIds) {
      database.exec("SAVEPOINT open_batch");
      try {
        this.saveBatch(batch);
        const claim = database.prepare(
          "UPDATE assistant_events SET status = 'claimed', batch_id = ? WHERE id = ?",
        );
        for (const id of eventIds) claim.run(batch.id, id);
        database.exec("RELEASE open_batch");
      } catch (error) {
        database.exec("ROLLBACK TO open_batch; RELEASE open_batch");
        throw error;
      }
    },
    openBatch(personaId) {
      const row = one(
        `SELECT * FROM assistant_batches
         WHERE persona_id = ? AND finished_at IS NULL
         ORDER BY created_at ASC LIMIT 1`,
        personaId,
      );
      return row ? toBatch(row) : null;
    },
    batchForSession(sessionId) {
      const row = one(
        `SELECT * FROM assistant_batches
         WHERE session_id = ? AND finished_at IS NULL LIMIT 1`,
        sessionId,
      );
      return row ? toBatch(row) : null;
    },
    events: (batchId) =>
      rows(
        `SELECT * FROM assistant_events WHERE batch_id = ?
         ORDER BY created_at ASC, rowid ASC`,
        batchId,
      ).map(toEvent),
    saveBatch(batch) {
      database
        .prepare(
          `INSERT INTO assistant_batches (
             id, persona_id, session_id, attempts, retry_at, report_json, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             session_id = excluded.session_id,
             attempts = excluded.attempts,
             retry_at = excluded.retry_at,
             report_json = excluded.report_json`,
        )
        .run(
          batch.id,
          batch.personaId,
          batch.sessionId,
          batch.attempts,
          batch.retryAt,
          batch.report ? JSON.stringify(batch.report) : null,
          batch.createdAt,
        );
    },
    finish(batchId, at) {
      database
        .prepare("UPDATE assistant_batches SET finished_at = ? WHERE id = ?")
        .run(at, batchId);
      database
        .prepare(
          "UPDATE assistant_events SET status = 'done', handled_at = ? WHERE batch_id = ?",
        )
        .run(at, batchId);
    },
    sessionIds: (personaId) =>
      rows(
        `SELECT DISTINCT session_id FROM assistant_batches
         WHERE persona_id = ? AND session_id IS NOT NULL`,
        personaId,
      ).map((row) => String(row.session_id)),
    deleteByPersona(personaId) {
      database
        .prepare("DELETE FROM assistant_events WHERE persona_id = ?")
        .run(personaId);
      database
        .prepare("DELETE FROM assistant_batches WHERE persona_id = ?")
        .run(personaId);
    },
  };
}
