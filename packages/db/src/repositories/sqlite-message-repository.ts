import type { DatabaseSync } from "node:sqlite";
import { mapMessage } from "../mappers";
import type { SqliteRow } from "../sqlite-types";
import { allocateTimelineSeq } from "../timeline-sequence";
import type { MessageRepository } from "./message-repository";
import { seqRangeClause } from "./timeline-seq-range";

export function createSqliteMessageRepository(
  database: DatabaseSync,
): MessageRepository {
  return {
    async list() {
      const rows = database
        .prepare(
          `SELECT * FROM messages
           ORDER BY created_at ASC`,
        )
        .all() as SqliteRow[];
      return rows.map(mapMessage);
    },
    async listBySessionId(sessionId) {
      const rows = database
        .prepare(
          `SELECT * FROM messages
           WHERE session_id = ?
           ORDER BY seq ASC`,
        )
        .all(sessionId) as SqliteRow[];
      return rows.map(mapMessage);
    },
    async listChangedSince(sessionId, changeSeq) {
      const rows = database
        .prepare(
          `SELECT * FROM messages
           WHERE session_id = ? AND change_seq > ?
           ORDER BY seq ASC`,
        )
        .all(sessionId, changeSeq) as SqliteRow[];
      return rows.map(mapMessage);
    },
    async listBySessionIdInSeqRange(sessionId, range) {
      const clause = seqRangeClause("seq", range);
      const rows = database
        .prepare(
          `SELECT * FROM messages
           WHERE session_id = ? AND ${clause.sql}
           ORDER BY seq ASC`,
        )
        .all(sessionId, ...clause.params) as SqliteRow[];
      return rows.map(mapMessage);
    },
    async getById(messageId) {
      const row = database
        .prepare(
          `SELECT * FROM messages
           WHERE id = ?`,
        )
        .get(messageId) as SqliteRow | undefined;
      return row ? mapMessage(row) : null;
    },
    async latestReplyBySessionId(sessionId) {
      const row = database
        .prepare(
          `SELECT * FROM messages
           WHERE session_id = ?
             AND role IN ('user', 'assistant')
             AND (kind IS NULL OR kind <> 'reasoning')
             AND content <> ''
             AND (origin_json IS NULL
               OR json_extract(origin_json, '$.kind') <> 'delegation')
           ORDER BY seq DESC
           LIMIT 1`,
        )
        .get(sessionId) as SqliteRow | undefined;
      return row ? mapMessage(row) : null;
    },
    async latestDirectUserMessageAt(sessionId) {
      const row = database
        .prepare(
          `SELECT MAX(created_at) AS at FROM messages
           WHERE session_id = ?
             AND role = 'user'
             AND origin_json IS NULL`,
        )
        .get(sessionId) as SqliteRow | undefined;
      return typeof row?.at === "string" ? row.at : null;
    },
    async append(message) {
      const existing = database
        .prepare("SELECT seq FROM messages WHERE id = ?")
        .get(message.id) as { seq?: number | null } | undefined;
      const seq = existing
        ? null
        : (message.seq ?? allocateTimelineSeq(database, message.sessionId));
      database
        .prepare(
          `INSERT INTO messages (
             id, session_id, role, kind, content, attachments_json, created_at,
             origin_json, seq, run_id
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             session_id = excluded.session_id,
             role = excluded.role,
             kind = excluded.kind,
             content = excluded.content,
             attachments_json = excluded.attachments_json,
             created_at = excluded.created_at,
             origin_json = excluded.origin_json,
             run_id = COALESCE(messages.run_id, excluded.run_id)`,
        )
        .run(
          message.id,
          message.sessionId,
          message.role,
          message.kind ?? null,
          message.content,
          JSON.stringify(message.attachments),
          message.createdAt,
          message.origin ? JSON.stringify(message.origin) : null,
          seq,
          message.runId ?? null,
        );
      return existing ? (existing.seq ?? null) : seq;
    },
    async moveToEnd(messageId, sessionId) {
      const seq = allocateTimelineSeq(database, sessionId);
      database
        .prepare("UPDATE messages SET seq = ? WHERE id = ? AND session_id = ?")
        .run(seq, messageId, sessionId);
      return seq;
    },
    async assignRun(messageId, runId) {
      database
        .prepare("UPDATE messages SET run_id = ? WHERE id = ?")
        .run(runId, messageId);
    },
    async update(message) {
      database
        .prepare(
          `UPDATE messages
           SET role = ?, kind = ?, content = ?, attachments_json = ?, created_at = ?
           WHERE id = ?`,
        )
        .run(
          message.role,
          message.kind ?? null,
          message.content,
          JSON.stringify(message.attachments),
          message.createdAt,
          message.id,
        );
    },
    async delete(messageId) {
      database.prepare("DELETE FROM messages WHERE id = ?").run(messageId);
    },
  };
}
