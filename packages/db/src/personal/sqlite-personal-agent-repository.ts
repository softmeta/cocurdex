import type { DatabaseSync } from "node:sqlite";
import {
  normalizeAssistantAutonomy,
  normalizePersonalAgentAllowedSkills,
  normalizePersonalAgentToolProfile,
} from "@cocurdex/shared";
import type { SqliteRow } from "../sqlite-types";
import type {
  PersonalAgentRepository,
  PersonalAgentRow,
} from "./personal-agent-repository";

function nullableString(value: unknown) {
  return typeof value === "string" ? value : null;
}

function parseAllowedSkills(value: unknown): string[] | null {
  if (typeof value !== "string") return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed)
      ? normalizePersonalAgentAllowedSkills(parsed)
      : null;
  } catch {
    return null;
  }
}

function mapPersonalAgent(row: SqliteRow): PersonalAgentRow {
  return {
    id: String(row.id),
    roleId: String(row.role_id),
    homeSessionId: String(row.home_session_id),
    soul: nullableString(row.soul),
    userAddress: nullableString(row.user_address),
    toolProfile: normalizePersonalAgentToolProfile(
      nullableString(row.tool_profile),
    ),
    allowedSkills: parseAllowedSkills(row.allowed_skills_json),
    isDefault: Number(row.is_default) === 1,
    pinnedAt: nullableString(row.pinned_at),
    mutedAt: nullableString(row.muted_at),
    sortOrder: Number(row.sort_order),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    autonomy: normalizeAssistantAutonomy(nullableString(row.autonomy)),
    autonomyNoticeAt: nullableString(row.autonomy_notice_at),
    background: Number(row.background) === 1,
    backgroundSessionId: nullableString(row.background_session_id),
    queuePausedAt: nullableString(row.queue_paused_at),
    queueLimit: Number(row.queue_limit),
    relayRoleIds: parseAllowedSkills(row.relay_roles_json) ?? [],
  };
}

export function createSqlitePersonalAgentRepository(
  database: DatabaseSync,
): PersonalAgentRepository {
  const one = (sql: string, value: string | number) => {
    const row = database.prepare(sql).get(value) as SqliteRow | undefined;
    return row ? mapPersonalAgent(row) : null;
  };
  return {
    list() {
      const rows = database
        .prepare(
          "SELECT * FROM personal_agents ORDER BY sort_order ASC, created_at ASC",
        )
        .all() as SqliteRow[];
      return rows.map(mapPersonalAgent);
    },
    getById(id) {
      return one("SELECT * FROM personal_agents WHERE id = ?", id);
    },
    findByRole(roleId) {
      return one("SELECT * FROM personal_agents WHERE role_id = ?", roleId);
    },
    findByHomeSession(sessionId) {
      return one(
        "SELECT * FROM personal_agents WHERE home_session_id = ?",
        sessionId,
      );
    },
    findByBackgroundSession(sessionId) {
      return one(
        "SELECT * FROM personal_agents WHERE background_session_id = ?",
        sessionId,
      );
    },
    getDefault() {
      return one("SELECT * FROM personal_agents WHERE is_default = ?", 1);
    },
    upsert(agent) {
      database
        .prepare(
          `INSERT INTO personal_agents (
             id, role_id, home_session_id, soul, user_address, tool_profile,
             allowed_skills_json, is_default, pinned_at, muted_at, sort_order,
             created_at, updated_at, autonomy, autonomy_notice_at, background,
             background_session_id, queue_paused_at, queue_limit,
             relay_roles_json
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             soul = excluded.soul,
             user_address = excluded.user_address,
             tool_profile = excluded.tool_profile,
             allowed_skills_json = excluded.allowed_skills_json,
             is_default = excluded.is_default,
             pinned_at = excluded.pinned_at,
             muted_at = excluded.muted_at,
             sort_order = excluded.sort_order,
             updated_at = excluded.updated_at,
             autonomy = excluded.autonomy,
             autonomy_notice_at = excluded.autonomy_notice_at,
             background = excluded.background,
             background_session_id = excluded.background_session_id,
             queue_paused_at = excluded.queue_paused_at,
             queue_limit = excluded.queue_limit,
             relay_roles_json = excluded.relay_roles_json`,
        )
        .run(
          agent.id,
          agent.roleId,
          agent.homeSessionId,
          agent.soul,
          agent.userAddress,
          normalizePersonalAgentToolProfile(agent.toolProfile),
          agent.allowedSkills === null
            ? null
            : JSON.stringify(agent.allowedSkills),
          agent.isDefault ? 1 : 0,
          agent.pinnedAt,
          agent.mutedAt,
          agent.sortOrder,
          agent.createdAt,
          agent.updatedAt,
          agent.autonomy,
          agent.autonomyNoticeAt,
          agent.background ? 1 : 0,
          agent.backgroundSessionId,
          agent.queuePausedAt,
          agent.queueLimit,
          JSON.stringify(agent.relayRoleIds),
        );
    },
    delete(id) {
      database.prepare("DELETE FROM personal_agents WHERE id = ?").run(id);
    },
  };
}
