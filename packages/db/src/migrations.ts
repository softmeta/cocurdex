import type { DatabaseSync } from "node:sqlite";
import {
  AGENT_REQUEST_DECISION_COLUMNS,
  createAgentRequestsSchemaSql,
} from "./agent-requests/schema";
import { createAssistantSchemaSql } from "./assistant/schema";
import { createDecksSchemaSql } from "./decks/deck-schema";
import {
  createDelegationsSchemaSql,
  DELEGATION_REMOTE_COLUMNS,
  DELEGATION_WORK_COLUMNS,
} from "./delegation/schema";
import { moveDurableTablesToOwnFile } from "./durable-database";
import { createEntityLinksSchemaSql } from "./entity-links/entity-link-schema";
import { createFollowUpsSchemaSql } from "./follow-ups/schema";
import {
  ADD_HOST_DEVICE_APPROVED_AT_SQL,
  ADD_HOST_DEVICE_PUBLIC_KEY_SQL,
  BACKFILL_HOST_DEVICE_APPROVED_AT_SQL,
  createHostAccessSchemaSql,
  HOST_DEVICE_PUBLIC_KEY_INDEX_SQL,
  HOST_DEVICE_PUSH_COLUMNS,
} from "./host-access/schema";
import {
  ensureIssueIndexes,
  migrateIssuesToAgentCore,
} from "./issues/issue-schema";
import { clearLegacyProviderSecrets } from "./legacy-provider-secrets";
import { createMemoryEntriesSchemaSql } from "./memory/schema";
import { migrateNotesToCollaborativeDocs } from "./notes/note-schema";
import { createOutboxSchemaSql } from "./outbox/schema";
import { migratePersonasToPi } from "./personal/migrate-personas-to-pi";
import {
  createPersonalAgentsSchemaSql,
  PERSONAL_AGENT_ALLOWED_SKILLS_COLUMN,
  PERSONAL_AGENT_TOOL_PROFILE_COLUMN,
  PERSONAL_AGENT_USER_ADDRESS_COLUMN,
  PERSONAL_AGENT_WORK_COLUMNS,
} from "./personal/schema";
import {
  createRoutinesSchemaSql,
  migrateRoutineReports,
} from "./routines/schema";
import {
  createCommandReceiptsSql,
  createProviderModelOverridesSql,
  createSchemaSql,
} from "./schema";
import { compactStoredDiffs } from "./stored-diff-compaction";
import { ensureSyncTracking } from "./sync/sync-tracking";
import { createTeamSchemaSql } from "./team/schema";
import { ensureTimelineSequence } from "./timeline-sequence";
import { createWorkReportsSchemaSql } from "./work-reports/schema";
import { createWorkspaceTrustSchemaSql } from "./workspace-trust/schema";

export const COCURDEX_APPLICATION_ID = 0x434f4355;
export const FIRST_MIGRATABLE_SCHEMA_VERSION = 5;
export const CURRENT_SCHEMA_VERSION = 61;

interface PragmaNumberRow {
  application_id?: number;
  user_version?: number;
}

interface TableCountRow {
  count?: number;
}

interface DatabaseState {
  applicationId: number;
  schemaVersion: number;
  tableCount: number;
}

export class UnsupportedDatabaseVersionError extends Error {
  readonly schemaVersion: number;

  constructor(schemaVersion: number) {
    super(
      `Cocurdex database schema version ${schemaVersion} is newer than the supported version ${CURRENT_SCHEMA_VERSION}`,
    );
    this.name = "UnsupportedDatabaseVersionError";
    this.schemaVersion = schemaVersion;
  }
}

function readDatabaseState(database: DatabaseSync): DatabaseState {
  const applicationId = database.prepare("PRAGMA application_id").get() as
    | PragmaNumberRow
    | undefined;
  const userVersion = database.prepare("PRAGMA user_version").get() as
    | PragmaNumberRow
    | undefined;
  const tableCount = database
    .prepare(
      `SELECT COUNT(*) AS count
       FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
    )
    .get() as TableCountRow | undefined;

  return {
    applicationId: applicationId?.application_id ?? 0,
    schemaVersion: userVersion?.user_version ?? 0,
    tableCount: tableCount?.count ?? 0,
  };
}

export function shouldRecreateDatabase(database: DatabaseSync): boolean {
  const { applicationId, tableCount } = readDatabaseState(database);
  if (tableCount === 0) {
    return false;
  }
  return applicationId !== COCURDEX_APPLICATION_ID;
}

interface TableInfoRow {
  name?: string;
}

function hasColumn(database: DatabaseSync, table: string, column: string) {
  const columns = database.prepare(`PRAGMA table_info(${table})`).all() as
    | TableInfoRow[]
    | undefined;
  return Boolean(columns?.some((entry) => entry.name === column));
}

type MigrationStep = (database: DatabaseSync) => void;

function migrateWorkspacesToRootPaths(database: DatabaseSync): void {
  if (!hasColumn(database, "workspaces", "root_path")) {
    return;
  }
  database.exec(`
    CREATE TABLE workspaces_migrated (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      root_paths TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_opened_at TEXT NOT NULL,
      sort_order REAL NOT NULL DEFAULT 0
    )
  `);
  database.exec(`
    INSERT INTO workspaces_migrated (
      id, name, root_paths, created_at, updated_at, last_opened_at, sort_order
    )
    SELECT
      id, name, json_array(root_path), created_at, updated_at, last_opened_at,
      sort_order
    FROM workspaces
  `);
  database.exec("DROP TABLE workspaces");
  database.exec("ALTER TABLE workspaces_migrated RENAME TO workspaces");
}

function migrateCollaborationModeToSessionModeId(database: DatabaseSync): void {
  for (const table of ["sessions", "agent_roles"]) {
    if (!hasColumn(database, table, "collaboration_mode")) {
      continue;
    }
    if (!hasColumn(database, table, "session_mode_id")) {
      database.exec(`ALTER TABLE ${table} ADD COLUMN session_mode_id TEXT`);
    }
    database.exec(
      `UPDATE ${table} SET session_mode_id = 'plan'
       WHERE collaboration_mode = 'plan' AND session_mode_id IS NULL`,
    );
    database.exec(`ALTER TABLE ${table} DROP COLUMN collaboration_mode`);
  }
}

function migrateWorktreeEnvironmentProposals(database: DatabaseSync): void {
  for (const column of [
    "proposed_setup_script",
    "proposed_cleanup_script",
    "proposed_rationale",
    "proposed_at",
  ]) {
    if (!hasColumn(database, "workspace_worktree_environments", column)) {
      database.exec(
        `ALTER TABLE workspace_worktree_environments ADD COLUMN ${column} TEXT`,
      );
    }
  }
}

function migratePendingSettingsChanges(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS pending_settings_changes (
      id TEXT PRIMARY KEY,
      key TEXT NOT NULL,
      value_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `);
}

function migrateWorkspaceActions(database: DatabaseSync): void {
  if (!hasColumn(database, "workspace_worktree_environments", "actions_json")) {
    database.exec(
      "ALTER TABLE workspace_worktree_environments ADD COLUMN actions_json TEXT NOT NULL DEFAULT '[]'",
    );
  }
}

function tableExists(database: DatabaseSync, table: string): boolean {
  return Boolean(
    database
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(table),
  );
}

interface LegacyIssueColumnRow {
  view_id: string;
  field: string;
  id: string;
  title: string;
  color: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

const DEFAULT_ISSUE_VIEW_ID = "project";

function migrateIssueColumnsToGlobal(database: DatabaseSync): void {
  if (!tableExists(database, "issue_view_columns")) {
    return;
  }
  const rows = database
    .prepare(
      `SELECT c.*
       FROM issue_view_columns c
       LEFT JOIN issue_views v ON v.id = c.view_id
       ORDER BY c.view_id = ? DESC, v.created_at, c.view_id, c.sort_order, c.id`,
    )
    .all(DEFAULT_ISSUE_VIEW_ID) as unknown as LegacyIssueColumnRow[];
  const insert = database.prepare(
    `INSERT INTO issue_columns (
       field, id, title, color, sort_order, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(field, id) DO NOTHING`,
  );
  const maxOrder = database.prepare(
    "SELECT COALESCE(MAX(sort_order), -1000) AS sort_order FROM issue_columns WHERE field = ?",
  );
  for (const row of rows) {
    const sortOrder =
      row.view_id === DEFAULT_ISSUE_VIEW_ID
        ? row.sort_order
        : (maxOrder.get(row.field) as { sort_order: number }).sort_order + 1000;
    insert.run(
      row.field,
      row.id,
      row.title,
      row.color,
      sortOrder,
      row.created_at,
      row.updated_at,
    );
  }
  database.exec("DROP TABLE issue_view_columns");
  repointOrphanIssueValues(database);
}

function repointOrphanIssueValues(database: DatabaseSync): void {
  for (const [field, fallbackSql] of [
    [
      "status",
      "SELECT id FROM issue_columns WHERE field = 'status' ORDER BY sort_order, id LIMIT 1",
    ],
    [
      "priority",
      `SELECT id FROM issue_columns WHERE field = 'priority'
       ORDER BY id = 'none' DESC, sort_order DESC, id LIMIT 1`,
    ],
  ] as const) {
    const fallback = database.prepare(fallbackSql).get() as
      | { id: string }
      | undefined;
    if (!fallback) {
      continue;
    }
    database
      .prepare(
        `UPDATE issues SET ${field} = ?
         WHERE ${field} NOT IN (
           SELECT id FROM issue_columns WHERE field = '${field}'
         )`,
      )
      .run(fallback.id);
  }
}

function migrateTeamTasksOffIssues(database: DatabaseSync): void {
  if (hasColumn(database, "team_tasks", "issue_id")) {
    const assignee = hasColumn(database, "issues", "assignee_session_id")
      ? "i.assignee_session_id"
      : "NULL";
    database.exec("ALTER TABLE team_tasks RENAME TO team_tasks_legacy");
    database.exec(createTeamSchemaSql());
    database.exec(
      `INSERT OR IGNORE INTO team_tasks (
         id, team_id, title, description, status, assignee_session_id,
         blocked_by_json, evidence, revision, created_at, updated_at
       )
       SELECT i.id, l.team_id, i.title, NULLIF(i.description_markdown, ''),
         CASE WHEN i.status IN ('backlog', 'doing', 'review', 'done')
           THEN i.status ELSE 'backlog' END,
         ${assignee}, l.blocked_by_json, l.evidence, 1, i.created_at,
         l.updated_at
       FROM team_tasks_legacy l
       JOIN issues i ON i.id = l.issue_id`,
    );
    database.exec("DROP TABLE team_tasks_legacy");
  }
  if (hasColumn(database, "teams", "issue_view_id")) {
    database
      .prepare(
        `DELETE FROM issue_views
         WHERE id != ? AND id IN (SELECT issue_view_id FROM teams)`,
      )
      .run(DEFAULT_ISSUE_VIEW_ID);
    database.exec("ALTER TABLE teams DROP COLUMN issue_view_id");
  }
  if (hasColumn(database, "issues", "assignee_session_id")) {
    database.exec("ALTER TABLE issues DROP COLUMN assignee_session_id");
  }
}

const ACP_AGENT_IDS_MOVED_TO_REGISTRY = ["cursor", "devin", "grok-build"];

function hasTable(database: DatabaseSync, table: string) {
  return Boolean(
    database
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(table),
  );
}

function migrateAcpAgentIdsToRegistry(database: DatabaseSync): void {
  const ids = ACP_AGENT_IDS_MOVED_TO_REGISTRY.map((id) => `'${id}'`).join(", ");
  const renameColumn = (table: string, column: string) => {
    if (hasTable(database, table) && hasColumn(database, table, column)) {
      database.exec(
        `UPDATE ${table} SET ${column} = 'acp:' || ${column} WHERE ${column} IN (${ids})`,
      );
    }
  };
  const renameJsonField = (table: string, column: string, field: string) => {
    if (!hasTable(database, table) || !hasColumn(database, table, column)) {
      return;
    }
    database.exec(
      `UPDATE ${table}
       SET ${column} = json_set(${column}, '$.${field}', 'acp:' || json_extract(${column}, '$.${field}'))
       WHERE json_valid(${column}) AND json_extract(${column}, '$.${field}') IN (${ids})`,
    );
  };

  renameColumn("sessions", "agent_type");
  renameJsonField("sessions", "provider_snapshot_json", "providerId");
  renameColumn("agent_roles", "agent_id");
  renameColumn("agent_roles", "provider_id");
  renameColumn("agent_provider_defaults", "agent_id");
  renameColumn("agent_provider_defaults", "provider_id");
  for (const field of ["agentId", "providerId"]) {
    if (hasTable(database, "app_settings")) {
      database.exec(
        `UPDATE app_settings
         SET value_json = json_set(value_json, '$.${field}', 'acp:' || json_extract(value_json, '$.${field}'))
         WHERE key IN ('commitMessageModel', 'titleModel')
           AND json_valid(value_json)
           AND json_extract(value_json, '$.${field}') IN (${ids})`,
      );
    }
  }
  if (hasTable(database, "agent_capability_cache")) {
    database.exec(
      `DELETE FROM agent_capability_cache WHERE agent_id IN (${ids})`,
    );
  }
}

function migrateAgentRoleAvatars(database: DatabaseSync): void {
  if (
    hasTable(database, "agent_roles") &&
    !hasColumn(database, "agent_roles", "avatar_json")
  ) {
    database.exec("ALTER TABLE agent_roles ADD COLUMN avatar_json TEXT");
  }
}

function migrateAgentRoleDescriptions(database: DatabaseSync): void {
  if (
    hasTable(database, "agent_roles") &&
    !hasColumn(database, "agent_roles", "description")
  ) {
    database.exec("ALTER TABLE agent_roles ADD COLUMN description TEXT");
  }
}

function dropStandaloneChatTables(database: DatabaseSync): void {
  database.exec("DROP TABLE IF EXISTS conversation_messages");
  database.exec("DROP TABLE IF EXISTS conversations");
}

function migrateTeamRosters(database: DatabaseSync): void {
  if (
    hasTable(database, "teams") &&
    !hasColumn(database, "teams", "roster_json")
  ) {
    database.exec("ALTER TABLE teams ADD COLUMN roster_json TEXT");
  }
}

function baselineSessionAttentionVisits(database: DatabaseSync): void {
  if (!hasTable(database, "session_attention")) {
    return;
  }
  database.exec(
    `UPDATE session_attention
     SET last_visited_at = latest_result_at
     WHERE last_visited_at IS NULL
       AND latest_result_at IS NOT NULL
       AND result_disposition = 'automatic'`,
  );
}

function migrateTurnStatsStopReason(database: DatabaseSync): void {
  if (
    hasTable(database, "message_turn_stats") &&
    !hasColumn(database, "message_turn_stats", "stop_reason")
  ) {
    database.exec("ALTER TABLE message_turn_stats ADD COLUMN stop_reason TEXT");
  }
}

function migrateSessionRuns(database: DatabaseSync): void {
  for (const table of ["messages", "tool_calls"]) {
    if (!hasColumn(database, table, "run_id")) {
      database.exec(
        `ALTER TABLE ${table} ADD COLUMN run_id TEXT REFERENCES runs(id) ON DELETE SET NULL`,
      );
    }
  }
}

function addSessionPins(database: DatabaseSync): void {
  if (!hasColumn(database, "sessions", "pinned_at")) {
    database.exec("ALTER TABLE sessions ADD COLUMN pinned_at TEXT");
  }
}

function addToolCallResultRefs(database: DatabaseSync): void {
  if (!hasColumn(database, "tool_calls", "result_ref")) {
    database.exec("ALTER TABLE tool_calls ADD COLUMN result_ref TEXT");
  }
}

function createCommandReceipts(database: DatabaseSync): void {
  database.exec(createCommandReceiptsSql());
}

function createDecksTable(database: DatabaseSync): void {
  database.exec(createDecksSchemaSql());
}

function createPersonalAgentsTable(database: DatabaseSync): void {
  database.exec(createPersonalAgentsSchemaSql());
}

function createPushOutboxTable(database: DatabaseSync): void {
  database.exec(createOutboxSchemaSql());
}

function createDelegationsTable(database: DatabaseSync): void {
  database.exec(createDelegationsSchemaSql());
}

function addRemoteDelegations(database: DatabaseSync): void {
  for (const [column, type] of DELEGATION_REMOTE_COLUMNS) {
    if (!hasColumn(database, "delegations", column)) {
      database.exec(`ALTER TABLE delegations ADD COLUMN ${column} ${type}`);
    }
  }
}

function addPersonalAgentUserAddress(database: DatabaseSync): void {
  if (
    !hasColumn(database, "personal_agents", PERSONAL_AGENT_USER_ADDRESS_COLUMN)
  ) {
    database.exec(
      `ALTER TABLE personal_agents ADD COLUMN ${PERSONAL_AGENT_USER_ADDRESS_COLUMN} TEXT`,
    );
  }
}

function addPersonalAgentCapabilities(database: DatabaseSync): void {
  if (
    !hasColumn(database, "personal_agents", PERSONAL_AGENT_TOOL_PROFILE_COLUMN)
  ) {
    database.exec(
      `ALTER TABLE personal_agents ADD COLUMN ${PERSONAL_AGENT_TOOL_PROFILE_COLUMN} TEXT NOT NULL DEFAULT 'full'`,
    );
  }
  if (
    !hasColumn(
      database,
      "personal_agents",
      PERSONAL_AGENT_ALLOWED_SKILLS_COLUMN,
    )
  ) {
    database.exec(
      `ALTER TABLE personal_agents ADD COLUMN ${PERSONAL_AGENT_ALLOWED_SKILLS_COLUMN} TEXT`,
    );
  }
}

function addColumns(
  database: DatabaseSync,
  table: string,
  columns: Readonly<Record<string, string>>,
) {
  for (const [column, type] of Object.entries(columns)) {
    if (!hasColumn(database, table, column)) {
      database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
  }
}

function addAssistantWork(database: DatabaseSync): void {
  database.exec(createWorkReportsSchemaSql());
  for (const column of ["handed_back_at", "mode"]) {
    if (!hasColumn(database, "work_reports", column)) {
      database.exec(`ALTER TABLE work_reports ADD COLUMN ${column} TEXT`);
    }
  }
  addColumns(database, "delegations", DELEGATION_WORK_COLUMNS);
  addColumns(database, "personal_agents", PERSONAL_AGENT_WORK_COLUMNS);
  addColumns(database, "follow_ups", { goal_issue_id: "TEXT" });
  addColumns(database, "agent_requests", AGENT_REQUEST_DECISION_COLUMNS);
  database.exec(createAssistantSchemaSql());
}

const RETIRED_WORKFLOW_TABLES = [
  "workflow_actions",
  "workflow_suspensions",
  "workflow_gate_decisions",
  "workflow_artifacts",
  "workflow_attempts",
  "workflow_step_runs",
  "workflow_runs",
  "workflow_definitions",
];

function retireLegacyTables(database: DatabaseSync): void {
  clearLegacyProviderSecrets(database);
  for (const table of RETIRED_WORKFLOW_TABLES) {
    database.exec(`DROP TABLE IF EXISTS ${table}`);
  }
}

function createFollowUpsTable(database: DatabaseSync): void {
  database.exec(createFollowUpsSchemaSql());
}

// Work another computer started before enrollment existed is enrolled from its briefing's origin,
// so that computer can still archive it.
function createWorkReportsTable(database: DatabaseSync): void {
  database.exec(createWorkReportsSchemaSql());
  database
    .prepare(`
      INSERT OR IGNORE INTO work_reports (session_id, run_id, report_json, updated_at)
      SELECT DISTINCT session_id, NULL, NULL, ?
      FROM messages
      WHERE json_valid(origin_json) AND json_extract(origin_json, '$.kind') = 'remoteHost'
    `)
    .run(new Date().toISOString());
}

// Workspaces that existed before trust was recorded were already in use, so they stay trusted.
function createWorkspaceTrustTable(database: DatabaseSync): void {
  database.exec(createWorkspaceTrustSchemaSql());
  database.exec(`
    INSERT OR IGNORE INTO workspace_trust (workspace_id, trusted_at)
    SELECT id, created_at FROM workspaces
  `);
}

function createAgentRequestsTable(database: DatabaseSync): void {
  database.exec(createAgentRequestsSchemaSql());
}

function createMemoryEntriesTables(database: DatabaseSync): void {
  database.exec(createMemoryEntriesSchemaSql());
}

// rsrs was the only external memory library before entries could link to
// several, so every existing link belongs to it.
function linkMemoryEntriesPerProvider(database: DatabaseSync): void {
  database.exec(createMemoryEntriesSchemaSql());
  if (!hasColumn(database, "memory_entries", "remote_id")) return;
  database.exec(`
    INSERT OR IGNORE INTO memory_entry_links (entry_id, provider, remote_id)
    SELECT id, 'rsrs', remote_id FROM memory_entries WHERE remote_id IS NOT NULL;
    DROP INDEX IF EXISTS idx_memory_entries_remote;
    ALTER TABLE memory_entries DROP COLUMN remote_id;
  `);
}

function createRoutinesTables(database: DatabaseSync): void {
  database.exec(createRoutinesSchemaSql());
}

function createProviderModelOverrides(database: DatabaseSync): void {
  database.exec(createProviderModelOverridesSql());
}

function createEntityLinksTable(database: DatabaseSync): void {
  database.exec(createEntityLinksSchemaSql());
}

function createHostAccessTables(database: DatabaseSync): void {
  database.exec(createHostAccessSchemaSql());
}

function addHostDevicePublicKeys(database: DatabaseSync): void {
  if (!hasColumn(database, "host_devices", "public_key")) {
    database.exec(ADD_HOST_DEVICE_PUBLIC_KEY_SQL);
  }
  database.exec(HOST_DEVICE_PUBLIC_KEY_INDEX_SQL);
}

function addHostDevicePush(database: DatabaseSync): void {
  for (const column of HOST_DEVICE_PUSH_COLUMNS) {
    if (!hasColumn(database, "host_devices", column)) {
      database.exec(`ALTER TABLE host_devices ADD COLUMN ${column} TEXT`);
    }
  }
}

function widenIssueViewGrouping(database: DatabaseSync): void {
  if (hasColumn(database, "issue_views", "display_json")) {
    return;
  }
  database.exec(`
    CREATE TABLE issue_views_next (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      icon TEXT,
      group_by TEXT NOT NULL CHECK (
        group_by IN ('status', 'priority', 'label', 'workspace', 'parent')
      ),
      layout TEXT NOT NULL CHECK (layout IN ('board', 'list')),
      filters_json TEXT NOT NULL DEFAULT '[]',
      display_json TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO issue_views_next (
      id, title, icon, group_by, layout, filters_json, revision,
      created_at, updated_at
    )
    SELECT id, title, icon, group_by, layout, filters_json, revision,
      created_at, updated_at
    FROM issue_views;
    DROP TABLE issue_views;
    ALTER TABLE issue_views_next RENAME TO issue_views;
  `);
}

function addHostDeviceApproval(database: DatabaseSync): void {
  if (!hasColumn(database, "host_devices", "approved_at")) {
    database.exec(ADD_HOST_DEVICE_APPROVED_AT_SQL);
  }
  database.exec(BACKFILL_HOST_DEVICE_APPROVED_AT_SQL);
}

function migrateProviderThreadsPerAgent(database: DatabaseSync): void {
  if (!hasColumn(database, "runs", "agent_type")) {
    database.exec("ALTER TABLE runs ADD COLUMN agent_type TEXT");
  }
  database.exec(
    `UPDATE runs SET agent_type = (
       SELECT agent_type FROM sessions WHERE sessions.id = runs.session_id
     ) WHERE agent_type IS NULL`,
  );
  if (hasColumn(database, "agent_provider_sessions", "agent_type")) return;
  database.exec(`
    CREATE TABLE agent_provider_sessions_next (
      session_id TEXT NOT NULL,
      agent_type TEXT NOT NULL,
      provider_session_id TEXT,
      provider_state_json TEXT NOT NULL,
      provider_version TEXT,
      resumable INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (session_id, agent_type),
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );
    INSERT INTO agent_provider_sessions_next (
      session_id, agent_type, provider_session_id, provider_state_json,
      provider_version, resumable, updated_at
    )
    SELECT provider.session_id, sessions.agent_type, provider.provider_session_id,
      provider.provider_state_json, provider.provider_version,
      provider.resumable, provider.updated_at
    FROM agent_provider_sessions AS provider
    JOIN sessions ON sessions.id = provider.session_id;
    DROP TABLE agent_provider_sessions;
    ALTER TABLE agent_provider_sessions_next RENAME TO agent_provider_sessions;
  `);
}

function allowNativeContextTransfers(database: DatabaseSync): void {
  const table = database
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'context_transfers'",
    )
    .get() as { sql?: string } | undefined;
  if (!table?.sql || table.sql.includes("'native'")) return;
  database.exec(`
    CREATE TABLE context_transfers_next (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('fork', 'agent_switch')),
      source_session_id TEXT NOT NULL,
      target_session_id TEXT NOT NULL,
      source_message_id TEXT,
      source_agent_types_json TEXT NOT NULL DEFAULT '[]',
      target_agent_type TEXT,
      status TEXT NOT NULL CHECK (status IN ('pending', 'consumed')),
      strategy TEXT CHECK (strategy IN ('full', 'delta', 'native')),
      covered_message_count INTEGER NOT NULL DEFAULT 0,
      handoff_text TEXT,
      consumed_by_message_id TEXT,
      created_at TEXT NOT NULL,
      consumed_at TEXT,
      FOREIGN KEY (target_session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );
    INSERT INTO context_transfers_next SELECT
      id, kind, source_session_id, target_session_id, source_message_id,
      source_agent_types_json, target_agent_type, status, strategy,
      covered_message_count, handoff_text, consumed_by_message_id,
      created_at, consumed_at
    FROM context_transfers;
    DROP TABLE context_transfers;
    ALTER TABLE context_transfers_next RENAME TO context_transfers;
    CREATE INDEX IF NOT EXISTS idx_context_transfers_target
      ON context_transfers(target_session_id, created_at);
  `);
}

function invalidateAntigravityContextUsage(database: DatabaseSync) {
  database.exec(`
    UPDATE session_usage
    SET usage_json = json_set(usage_json, '$.contextTokensUsed', NULL)
    WHERE session_id IN (
      SELECT id FROM sessions WHERE agent_type = 'acp:antigravity-acp'
    )
      AND CASE WHEN json_valid(usage_json)
        THEN json_type(usage_json, '$.contextTokensUsed') IS NOT NULL
        ELSE 0
      END
  `);
}

function addScriptRunAgentCallKeys(database: DatabaseSync) {
  if (!hasColumn(database, "script_run_agents", "call_key")) {
    database.exec("ALTER TABLE script_run_agents ADD COLUMN call_key TEXT");
  }
}

function addIssueViewPins(database: DatabaseSync) {
  if (!hasColumn(database, "issue_views", "pinned_at")) {
    database.exec("ALTER TABLE issue_views ADD COLUMN pinned_at TEXT");
  }
}

function orderNoteSiblingsByTitle(database: DatabaseSync) {
  const notes = database
    .prepare("SELECT id, parent_id, workspace_id, title FROM notes")
    .all() as {
    id: string;
    parent_id: string | null;
    workspace_id: string | null;
    title: string;
  }[];
  const groups = new Map<string, typeof notes>();
  for (const note of notes) {
    const key =
      note.parent_id === null
        ? `workspace:${note.workspace_id ?? ""}`
        : `parent:${note.parent_id}`;
    groups.set(key, [...(groups.get(key) ?? []), note]);
  }
  const update = database.prepare(
    "UPDATE notes SET sort_order = ? WHERE id = ?",
  );
  for (const siblings of groups.values()) {
    siblings
      .toSorted(
        (left, right) =>
          (left.title || left.id).localeCompare(right.title || right.id) ||
          left.id.localeCompare(right.id),
      )
      .forEach((note, index) => {
        update.run((index + 1) * 1000, note.id);
      });
  }
}

function rebuildPaginationIndexes(database: DatabaseSync): void {
  database.exec(`
    DROP INDEX IF EXISTS idx_push_outbox_next_attempt;
    CREATE INDEX IF NOT EXISTS idx_push_outbox_next_attempt
      ON push_outbox(next_attempt_at, created_at);
    DROP INDEX IF EXISTS idx_routine_runs_routine_started;
    CREATE INDEX IF NOT EXISTS idx_routine_runs_routine_started
      ON routine_runs(routine_id, started_at DESC, id DESC);
  `);
}

const MIGRATION_STEPS = new Map<number, MigrationStep>([
  [5, migrateWorkspacesToRootPaths],
  [6, migrateCollaborationModeToSessionModeId],
  [7, migrateWorktreeEnvironmentProposals],
  [8, migratePendingSettingsChanges],
  [9, ensureTimelineSequence],
  [10, migrateWorkspaceActions],
  [11, migrateIssueColumnsToGlobal],
  [12, migrateTeamTasksOffIssues],
  [13, migrateAcpAgentIdsToRegistry],
  [14, migrateAgentRoleAvatars],
  [15, migrateAgentRoleDescriptions],
  [16, dropStandaloneChatTables],
  [17, migrateTeamRosters],
  [18, migrateIssuesToAgentCore],
  [19, migrateNotesToCollaborativeDocs],
  [20, baselineSessionAttentionVisits],
  [21, migrateTurnStatsStopReason],
  [22, migrateSessionRuns],
  [23, createHostAccessTables],
  [24, migrateProviderThreadsPerAgent],
  [25, allowNativeContextTransfers],
  [26, addSessionPins],
  [27, compactStoredDiffs],
  [28, addToolCallResultRefs],
  [29, createCommandReceipts],
  [30, ensureSyncTracking],
  [31, createDecksTable],
  [32, createEntityLinksTable],
  [33, addHostDevicePublicKeys],
  [34, addHostDevicePush],
  [35, createProviderModelOverrides],
  [36, addHostDeviceApproval],
  [37, widenIssueViewGrouping],
  [38, createPersonalAgentsTable],
  [39, createRoutinesTables],
  [40, migratePersonasToPi],
  [41, migrateRoutineReports],
  [42, createPushOutboxTable],
  [43, createDelegationsTable],
  [44, invalidateAntigravityContextUsage],
  [45, addRemoteDelegations],
  [46, addPersonalAgentUserAddress],
  [47, createFollowUpsTable],
  [48, createMemoryEntriesTables],
  [49, addScriptRunAgentCallKeys],
  [50, addIssueViewPins],
  [51, orderNoteSiblingsByTitle],
  [52, linkMemoryEntriesPerProvider],
  [53, createAgentRequestsTable],
  [54, moveDurableTablesToOwnFile],
  [55, createWorkReportsTable],
  [56, createWorkspaceTrustTable],
  [57, rebuildPaginationIndexes],
  [58, addPersonalAgentCapabilities],
  [59, addAssistantWork],
  [60, retireLegacyTables],
]);

function runMigrationStep(database: DatabaseSync, step: MigrationStep): void {
  database.exec("PRAGMA foreign_keys = OFF");
  database.exec("BEGIN");
  try {
    step(database);
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  } finally {
    database.exec("PRAGMA foreign_keys = ON");
  }
}

function isCocurdexDatabase(state: DatabaseState): boolean {
  return (
    state.tableCount > 0 && state.applicationId === COCURDEX_APPLICATION_ID
  );
}

export function hasPendingMigration(database: DatabaseSync): boolean {
  const state = readDatabaseState(database);
  return (
    isCocurdexDatabase(state) && state.schemaVersion < CURRENT_SCHEMA_VERSION
  );
}

function migrateDatabase(database: DatabaseSync, state: DatabaseState): void {
  if (!isCocurdexDatabase(state)) {
    return;
  }
  for (
    let version = state.schemaVersion;
    version < CURRENT_SCHEMA_VERSION;
    version++
  ) {
    const step = MIGRATION_STEPS.get(version);
    if (!step) {
      throw new Error(
        `Missing Cocurdex migration from schema version ${version}`,
      );
    }
    runMigrationStep(database, step);
  }
}

export function initializeDatabase(database: DatabaseSync): void {
  const state = readDatabaseState(database);
  if (
    isCocurdexDatabase(state) &&
    state.schemaVersion > CURRENT_SCHEMA_VERSION
  ) {
    throw new UnsupportedDatabaseVersionError(state.schemaVersion);
  }
  database.exec(createSchemaSql());
  addHostDevicePublicKeys(database);
  if (!hasColumn(database, "sessions", "permission_mode")) {
    database.exec("ALTER TABLE sessions ADD COLUMN permission_mode TEXT");
  }
  if (!hasColumn(database, "sessions", "agent_role_id")) {
    database.exec("ALTER TABLE sessions ADD COLUMN agent_role_id TEXT");
  }
  if (!hasColumn(database, "tool_calls", "subagent_json")) {
    database.exec("ALTER TABLE tool_calls ADD COLUMN subagent_json TEXT");
  }
  if (!hasColumn(database, "agent_roles", "model_name")) {
    database.exec("ALTER TABLE agent_roles ADD COLUMN model_name TEXT");
  }
  if (!hasColumn(database, "sessions", "worktree_path")) {
    database.exec("ALTER TABLE sessions ADD COLUMN worktree_path TEXT");
  }
  if (!hasColumn(database, "sessions", "peer_inbound")) {
    database.exec(
      "ALTER TABLE sessions ADD COLUMN peer_inbound TEXT NOT NULL DEFAULT 'deliver'",
    );
  }
  if (!hasColumn(database, "messages", "origin_json")) {
    database.exec("ALTER TABLE messages ADD COLUMN origin_json TEXT");
  }
  for (const column of [
    "proposed_setup_script",
    "proposed_cleanup_script",
    "proposed_rationale",
    "proposed_at",
  ]) {
    if (!hasColumn(database, "workspace_worktree_environments", column)) {
      database.exec(
        `ALTER TABLE workspace_worktree_environments ADD COLUMN ${column} TEXT`,
      );
    }
  }
  if (!hasColumn(database, "workspaces", "sort_order")) {
    database.exec(
      "ALTER TABLE workspaces ADD COLUMN sort_order REAL NOT NULL DEFAULT 0",
    );
    const rows = database
      .prepare("SELECT id FROM workspaces ORDER BY created_at ASC, id ASC")
      .all() as { id?: string }[];
    const update = database.prepare(
      "UPDATE workspaces SET sort_order = ? WHERE id = ?",
    );
    for (const [index, row] of rows.entries()) {
      if (row.id) {
        update.run((index + 1) * 1000, row.id);
      }
    }
  }

  migrateDatabase(database, state);
  runMigrationStep(database, ensureTimelineSequence);
  runMigrationStep(database, ensureSyncTracking);
  ensureIssueIndexes(database);
  database.exec(createEntityLinksSchemaSql());

  database.exec(`PRAGMA application_id = ${COCURDEX_APPLICATION_ID}`);
  database.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION}`);
}
