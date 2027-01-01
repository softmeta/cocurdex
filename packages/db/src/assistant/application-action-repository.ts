import type { DatabaseSync } from "node:sqlite";
import type {
  ApplicationAction,
  ApplicationActionBasis,
  ApplicationActionState,
  ApplicationGrant,
  ApplicationRisk,
  ApplicationRule,
} from "@cocurdex/shared";
import { type SqliteRow, toNullableString } from "../sqlite-types";

export interface ApplicationActionRepository {
  get(id: string): ApplicationAction | null;
  findByRequest(requestId: string): ApplicationAction | null;
  /** The latest action for exactly these arguments. */
  latest(match: {
    personaId: string;
    connectionId: string;
    tool: string;
    argsHash: string;
  }): ApplicationAction | null;
  list(filter: {
    personaId: string | null;
    goalIssueId: string | null;
    limit: number;
  }): ApplicationAction[];
  save(action: ApplicationAction): void;
  /** Takes an approval for one call; false when it was already used. */
  claim(id: string): boolean;
  /** Calls a stopped daemon never heard back from. */
  markInterrupted(at: string): void;
  grants(personaId: string): ApplicationGrant[];
  saveGrant(grant: ApplicationGrant): void;
  deleteGrant(grant: Omit<ApplicationGrant, "rule" | "createdAt">): void;
  deleteByPersona(personaId: string): void;
}

function toAction(row: SqliteRow): ApplicationAction {
  return {
    id: String(row.id),
    personaId: String(row.persona_id),
    sessionId: String(row.session_id),
    goalIssueId: toNullableString(row.goal_issue_id),
    connectionId: String(row.connection_id),
    connectionRevision: String(row.connection_revision),
    applicationName: String(row.application_name),
    tool: String(row.tool),
    argsHash: String(row.args_hash),
    argsPreview: String(row.args_preview),
    risk: String(row.risk) as ApplicationRisk,
    basis: toNullableString(row.basis) as ApplicationActionBasis | null,
    requestId: toNullableString(row.request_id),
    state: String(row.state) as ApplicationActionState,
    error: toNullableString(row.error),
    createdAt: String(row.created_at),
    finishedAt: toNullableString(row.finished_at),
  };
}

function toGrant(row: SqliteRow): ApplicationGrant {
  return {
    personaId: String(row.persona_id),
    connectionId: String(row.connection_id),
    tool: String(row.tool),
    goalIssueId: String(row.goal_issue_id) || null,
    rule: String(row.rule) as ApplicationRule,
    createdAt: String(row.created_at),
  };
}

export function createSqliteApplicationActionRepository(
  database: DatabaseSync,
): ApplicationActionRepository {
  const rows = (sql: string, ...args: (string | number | null)[]) =>
    database.prepare(sql).all(...args) as SqliteRow[];
  const first = (sql: string, ...args: string[]) => {
    const [row] = rows(sql, ...args);
    return row ? toAction(row) : null;
  };
  return {
    get: (id) => first("SELECT * FROM application_actions WHERE id = ?", id),
    findByRequest: (requestId) =>
      first(
        "SELECT * FROM application_actions WHERE request_id = ? ORDER BY rowid DESC LIMIT 1",
        requestId,
      ),
    latest: (match) =>
      first(
        `SELECT * FROM application_actions
         WHERE persona_id = ? AND connection_id = ? AND tool = ? AND args_hash = ?
         ORDER BY created_at DESC, rowid DESC LIMIT 1`,
        match.personaId,
        match.connectionId,
        match.tool,
        match.argsHash,
      ),
    list: ({ personaId, goalIssueId, limit }) =>
      rows(
        `SELECT * FROM application_actions
         WHERE (?1 IS NULL OR persona_id = ?1)
           AND (?2 IS NULL OR goal_issue_id = ?2)
         ORDER BY created_at DESC, rowid DESC LIMIT ?3`,
        personaId,
        goalIssueId,
        limit,
      ).map(toAction),
    save(action) {
      database
        .prepare(
          `INSERT INTO application_actions (
             id, persona_id, session_id, goal_issue_id, connection_id,
             connection_revision, application_name, tool, args_hash,
             args_preview, risk, basis, request_id, state, error, created_at,
             finished_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             basis = excluded.basis,
             request_id = excluded.request_id,
             state = excluded.state,
             error = excluded.error,
             finished_at = excluded.finished_at`,
        )
        .run(
          action.id,
          action.personaId,
          action.sessionId,
          action.goalIssueId,
          action.connectionId,
          action.connectionRevision,
          action.applicationName,
          action.tool,
          action.argsHash,
          action.argsPreview,
          action.risk,
          action.basis,
          action.requestId,
          action.state,
          action.error,
          action.createdAt,
          action.finishedAt,
        );
    },
    claim(id) {
      const result = database
        .prepare(
          "UPDATE application_actions SET state = 'running' WHERE id = ? AND state = 'approved'",
        )
        .run(id);
      return Number(result.changes) > 0;
    },
    markInterrupted(at) {
      database
        .prepare(
          "UPDATE application_actions SET state = 'unknown', finished_at = ? WHERE state = 'running'",
        )
        .run(at);
    },
    grants: (personaId) =>
      rows(
        "SELECT * FROM application_grants WHERE persona_id = ? ORDER BY created_at ASC",
        personaId,
      ).map(toGrant),
    saveGrant(grant) {
      database
        .prepare(
          `INSERT INTO application_grants (
             persona_id, connection_id, tool, goal_issue_id, rule, created_at
           ) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(persona_id, connection_id, tool, goal_issue_id)
           DO UPDATE SET rule = excluded.rule, created_at = excluded.created_at`,
        )
        .run(
          grant.personaId,
          grant.connectionId,
          grant.tool,
          grant.goalIssueId ?? "",
          grant.rule,
          grant.createdAt,
        );
    },
    deleteGrant(grant) {
      database
        .prepare(
          `DELETE FROM application_grants
           WHERE persona_id = ? AND connection_id = ? AND tool = ? AND goal_issue_id = ?`,
        )
        .run(
          grant.personaId,
          grant.connectionId,
          grant.tool,
          grant.goalIssueId ?? "",
        );
    },
    deleteByPersona(personaId) {
      for (const table of ["application_actions", "application_grants"]) {
        database
          .prepare(`DELETE FROM ${table} WHERE persona_id = ?`)
          .run(personaId);
      }
    },
  };
}
