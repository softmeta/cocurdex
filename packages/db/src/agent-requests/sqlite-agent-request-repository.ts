import type { DatabaseSync } from "node:sqlite";
import {
  AGENT_REQUEST_KINDS,
  AGENT_REQUEST_STATUSES,
  type AgentRequestRecord,
} from "@cocurdex/shared";
import type { SqliteRow } from "../sqlite-types";
import type { AgentRequestRepository } from "./agent-request-repository";

function nullableString(value: unknown) {
  return typeof value === "string" ? value : null;
}

function mapAgentRequest(row: SqliteRow): AgentRequestRecord {
  return {
    id: String(row.id),
    sessionId: String(row.session_id),
    kind: AGENT_REQUEST_KINDS.find((kind) => kind === row.kind) ?? "other",
    key: String(row.request_key),
    title: String(row.title),
    detail: String(row.detail),
    status:
      AGENT_REQUEST_STATUSES.find((status) => status === row.status) ??
      "withdrawn",
    note: nullableString(row.note),
    createdAt: String(row.created_at),
    resolvedAt: nullableString(row.resolved_at),
    notifiedAt: nullableString(row.notified_at),
  };
}

export function createSqliteAgentRequestRepository(
  database: DatabaseSync,
): AgentRequestRepository {
  const select = (sql: string, ...values: string[]) =>
    (database.prepare(sql).all(...values) as SqliteRow[]).map(mapAgentRequest);
  return {
    getById(id) {
      return select("SELECT * FROM agent_requests WHERE id = ?", id)[0] ?? null;
    },
    findOpen(sessionId, key) {
      return (
        select(
          "SELECT * FROM agent_requests WHERE session_id = ? AND request_key = ? AND status = 'open'",
          sessionId,
          key,
        )[0] ?? null
      );
    },
    listOpen() {
      return select(
        "SELECT * FROM agent_requests WHERE status = 'open' ORDER BY created_at ASC, id ASC",
      );
    },
    listBySession(sessionId) {
      return select(
        "SELECT * FROM agent_requests WHERE session_id = ? ORDER BY created_at ASC, id ASC",
        sessionId,
      );
    },
    listUnnotified() {
      return select(
        "SELECT * FROM agent_requests WHERE status IN ('done', 'declined') AND notified_at IS NULL ORDER BY resolved_at ASC, id ASC",
      );
    },
    insert(request) {
      database
        .prepare(
          `INSERT INTO agent_requests (
             id, session_id, kind, request_key, title, detail, status, note,
             created_at, resolved_at, notified_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          request.id,
          request.sessionId,
          request.kind,
          request.key,
          request.title,
          request.detail,
          request.status,
          request.note,
          request.createdAt,
          request.resolvedAt,
          request.notifiedAt,
        );
    },
    close(id, status, note, at) {
      const result = database
        .prepare(
          "UPDATE agent_requests SET status = ?, note = ?, resolved_at = ? WHERE id = ? AND status = 'open'",
        )
        .run(status, note, at, id);
      return Number(result.changes) > 0;
    },
    markNotified(id, at) {
      database
        .prepare("UPDATE agent_requests SET notified_at = ? WHERE id = ?")
        .run(at, id);
    },
  };
}
