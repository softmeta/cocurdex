import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { createSqliteAgentRequestRepository } from "@cocurdex/db/internal/agent-requests/sqlite-agent-request-repository";
import { createSqliteMemoryEntriesRepository } from "@cocurdex/db/internal/memory/sqlite-memory-entries-repository";
import {
  COCURDEX_APPLICATION_ID,
  CURRENT_SCHEMA_VERSION,
  initializeDatabase,
  UnsupportedDatabaseVersionError,
} from "@cocurdex/db/internal/migrations";
import { createSqlitePersonalAgentRepository } from "@cocurdex/db/internal/personal/sqlite-personal-agent-repository";
import { createSqliteMessageTurnStatsRepository } from "@cocurdex/db/internal/repositories/sqlite-message-turn-stats-repository";
import { createSqliteWorkReportRepository } from "@cocurdex/db/internal/work-reports/sqlite-work-report-repository";
import { createSqliteWorkspaceTrustRepository } from "@cocurdex/db/internal/workspace-trust/sqlite-workspace-trust-repository";
import { noteDocToMarkdown } from "@cocurdex/note-doc";
import { describe, expect, it } from "vitest";

function seedVersionFiveDatabase() {
  const database = new DatabaseSync(":memory:");
  database.exec(`
    CREATE TABLE workspaces (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      root_path TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_opened_at TEXT NOT NULL
    );

    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      title TEXT NOT NULL,
      agent_type TEXT NOT NULL,
      session_kind TEXT NOT NULL DEFAULT 'main',
      parent_session_id TEXT,
      parent_tool_call_id TEXT,
      status TEXT NOT NULL,
      write_mode TEXT NOT NULL,
      collaboration_mode TEXT NOT NULL DEFAULT 'default',
      permission_mode TEXT,
      provider_snapshot_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_message_at TEXT,
      archived_at TEXT,
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
      FOREIGN KEY (parent_session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );

    INSERT INTO workspaces (
      id, name, root_path, created_at, updated_at, last_opened_at
    ) VALUES (
      'workspace-1', 'repo-a', '/tmp/repo-a', '2026-08-01T00:00:00.000Z',
      '2026-08-01T00:00:00.000Z', '2026-08-01T00:00:00.000Z'
    );

    INSERT INTO sessions (
      id, workspace_id, title, agent_type, status, write_mode,
      collaboration_mode, created_at, updated_at
    ) VALUES
      (
        'session-1', 'workspace-1', 'Plan the migration', 'codex', 'idle',
        'read-only', 'plan', '2026-08-01T00:00:00.000Z',
        '2026-08-01T00:00:00.000Z'
      ),
      (
        'session-2', 'workspace-1', 'Default mode', 'codex', 'idle',
        'read-only', 'default', '2026-08-01T00:00:00.000Z',
        '2026-08-01T00:00:00.000Z'
      );

    PRAGMA application_id = ${COCURDEX_APPLICATION_ID};
    PRAGMA user_version = 5;
  `);
  return database;
}

function tableShape(database: DatabaseSync, table: string) {
  return {
    columns: database
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((column) => ({
        name: column.name,
        type: column.type,
        notNull: column.notnull,
        defaultValue: column.dflt_value,
        primaryKey: column.pk,
      })),
    indexes: database
      .prepare(`PRAGMA index_list(${table})`)
      .all()
      .map((index) => ({
        name: String(index.name),
        unique: index.unique,
        origin: index.origin,
      }))
      .sort((left, right) => left.name.localeCompare(right.name)),
  };
}

function seedVersionElevenIssueDatabase() {
  const database = new DatabaseSync(":memory:");
  initializeDatabase(database);
  const now = "2026-09-01T00:00:00.000Z";
  database.exec(`
    DROP TABLE issue_columns;
    CREATE TABLE issue_view_columns (
      view_id TEXT NOT NULL,
      field TEXT NOT NULL,
      id TEXT NOT NULL,
      title TEXT NOT NULL,
      color TEXT,
      sort_order INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (view_id, field, id)
    );
    INSERT INTO issue_views (
      id, title, group_by, layout, created_at, updated_at
    ) VALUES
      ('project', 'Project view', 'status', 'board', '${now}', '${now}'),
      ('sprint', 'Sprint', 'status', 'board', '${now}', '${now}');
    INSERT INTO issue_view_columns VALUES
      ('project', 'status', 'backlog', 'Inbox', NULL, 0, '${now}', '${now}'),
      ('project', 'status', 'done', 'Done', NULL, 1000, '${now}', '${now}'),
      ('project', 'priority', 'none', 'No priority', NULL, 0, '${now}', '${now}'),
      ('sprint', 'status', 'backlog', 'Backlog', NULL, 0, '${now}', '${now}'),
      ('sprint', 'status', 'col-blocked', 'Blocked', NULL, 500, '${now}', '${now}');
    INSERT INTO issues (
      id, title, status, priority, created_at, updated_at
    ) VALUES
      ('issue-blocked', 'Blocked work', 'col-blocked', 'none', '${now}', '${now}'),
      ('issue-orphan', 'Deleted column', 'col-gone', 'urgent', '${now}', '${now}'),
      ('issue-done', 'Shipped', 'done', 'none', '${now}', '${now}');
    INSERT INTO notes (
      id, kind, title, body_markdown, sort_order, created_at, updated_at
    ) VALUES ('note-1', 'note', 'Kept', 'Body', 0, '${now}', '${now}');
    PRAGMA user_version = 11;
  `);
  return database;
}

function seedVersionTwelveTeamDatabase() {
  const database = new DatabaseSync(":memory:");
  initializeDatabase(database);
  const now = "2026-10-01T00:00:00.000Z";
  database.exec(`
    ALTER TABLE issues ADD COLUMN assignee_session_id TEXT;
    ALTER TABLE teams ADD COLUMN issue_view_id TEXT NOT NULL DEFAULT '';
    DROP TABLE team_tasks;
    CREATE TABLE team_tasks (
      team_id TEXT NOT NULL,
      issue_id TEXT NOT NULL,
      blocked_by_json TEXT NOT NULL,
      evidence TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (team_id, issue_id)
    );
    INSERT INTO workspaces (
      id, name, root_paths, created_at, updated_at, last_opened_at
    ) VALUES ('w-1', 'repo', '["/tmp/repo"]', '${now}', '${now}', '${now}');
    INSERT INTO sessions (
      id, workspace_id, title, agent_type, status, write_mode, created_at,
      updated_at
    ) VALUES (
      'lead', 'w-1', 'Lead', 'codex', 'idle', 'native-write', '${now}', '${now}'
    );
    INSERT INTO issue_views (
      id, title, group_by, layout, created_at, updated_at
    ) VALUES
      ('project', 'Project view', 'status', 'board', '${now}', '${now}'),
      ('view-team', 'team:lead', 'status', 'board', '${now}', '${now}');
    INSERT INTO teams (
      id, lead_session_id, workspace_id, issue_view_id, status, created_at,
      updated_at
    ) VALUES ('team-1', 'lead', 'w-1', 'view-team', 'active', '${now}', '${now}');
    INSERT INTO issues (
      id, title, description_markdown, status, priority, assignee_session_id,
      created_at, updated_at
    ) VALUES
      ('task-design', 'Design', 'Write it down', 'review', 'none', 'lead',
       '${now}', '${now}'),
      ('task-build', 'Build', '', 'backlog', 'none', NULL, '${now}', '${now}'),
      ('user-issue', 'Ship billing', '', 'backlog', 'none', NULL,
       '${now}', '${now}');
    INSERT INTO team_tasks VALUES
      ('team-1', 'task-design', '[]', 'tests pass', '${now}'),
      ('team-1', 'task-build', '["task-design"]', NULL, '${now}');
    INSERT INTO notes (
      id, kind, title, body_markdown, sort_order, created_at, updated_at
    ) VALUES ('note-1', 'note', 'Kept', 'Body', 0, '${now}', '${now}');
    PRAGMA user_version = 12;
  `);
  return database;
}

describe("initializeDatabase", () => {
  it("moves agent team tasks out of issues and keeps user data", () => {
    const database = seedVersionTwelveTeamDatabase();

    initializeDatabase(database);

    expect(
      database
        .prepare(
          `SELECT id, team_id, title, description, status,
             assignee_session_id, blocked_by_json, evidence
           FROM team_tasks ORDER BY id`,
        )
        .all(),
    ).toEqual([
      {
        id: "task-build",
        team_id: "team-1",
        title: "Build",
        description: null,
        status: "backlog",
        assignee_session_id: null,
        blocked_by_json: '["task-design"]',
        evidence: null,
      },
      {
        id: "task-design",
        team_id: "team-1",
        title: "Design",
        description: "Write it down",
        status: "review",
        assignee_session_id: "lead",
        blocked_by_json: "[]",
        evidence: "tests pass",
      },
    ]);
    expect(database.prepare("SELECT id FROM issues ORDER BY id").all()).toEqual(
      [{ id: "task-build" }, { id: "task-design" }, { id: "user-issue" }],
    );
    expect(
      database.prepare("SELECT id FROM issue_views ORDER BY id").all(),
    ).toEqual([{ id: "project" }]);
    expect(database.prepare("SELECT id, status FROM teams").all()).toEqual([
      { id: "team-1", status: "active" },
    ]);
    expect(
      database.prepare("SELECT id, body_markdown FROM notes").all(),
    ).toEqual([{ id: "note-1", body_markdown: "Body" }]);
    expect(database.prepare("SELECT id FROM sessions").all()).toEqual([
      { id: "lead" },
    ]);
    expect(
      tableShape(database, "issues").columns.map((c) => c.name),
    ).not.toContain("assignee_session_id");
    expect(
      tableShape(database, "teams").columns.map((c) => c.name),
    ).not.toContain("issue_view_id");
  });

  it("merges per-view issue columns into one global set", () => {
    const database = seedVersionElevenIssueDatabase();

    initializeDatabase(database);

    expect(
      database
        .prepare(
          "SELECT field, id, title FROM issue_columns ORDER BY field, sort_order",
        )
        .all(),
    ).toEqual([
      { field: "priority", id: "none", title: "No priority" },
      { field: "status", id: "backlog", title: "Inbox" },
      { field: "status", id: "done", title: "Done" },
      { field: "status", id: "col-blocked", title: "Blocked" },
    ]);
    expect(
      database
        .prepare("SELECT id, title, status, priority FROM issues ORDER BY id")
        .all(),
    ).toEqual([
      {
        id: "issue-blocked",
        title: "Blocked work",
        status: "col-blocked",
        priority: "none",
      },
      { id: "issue-done", title: "Shipped", status: "done", priority: "none" },
      {
        id: "issue-orphan",
        title: "Deleted column",
        status: "backlog",
        priority: "none",
      },
    ]);
    expect(
      database
        .prepare(
          "SELECT name FROM sqlite_master WHERE name = 'issue_view_columns'",
        )
        .get(),
    ).toBeUndefined();
    expect(
      database.prepare("SELECT id, body_markdown FROM notes").all(),
    ).toEqual([{ id: "note-1", body_markdown: "Body" }]);
  });

  it("keeps workspaces and sessions when upgrading a version 5 database", () => {
    const database = seedVersionFiveDatabase();

    initializeDatabase(database);

    expect(
      database
        .prepare("SELECT id, name, root_paths, sort_order FROM workspaces")
        .all(),
    ).toEqual([
      {
        id: "workspace-1",
        name: "repo-a",
        root_paths: JSON.stringify(["/tmp/repo-a"]),
        sort_order: 1000,
      },
    ]);
    expect(
      database.prepare("SELECT id, session_mode_id FROM sessions").all(),
    ).toEqual([
      { id: "session-1", session_mode_id: "plan" },
      { id: "session-2", session_mode_id: null },
    ]);
  });

  it("keeps cascading session deletes after rebuilding workspaces", () => {
    const database = seedVersionFiveDatabase();

    initializeDatabase(database);
    database.exec("DELETE FROM workspaces WHERE id = 'workspace-1'");

    expect(
      database.prepare("SELECT COUNT(*) AS count FROM sessions").get(),
    ).toEqual({ count: 0 });
  });

  it("rebuilds workspaces with the current schema and no legacy unique root path", () => {
    const migrated = seedVersionFiveDatabase();
    initializeDatabase(migrated);
    const fresh = new DatabaseSync(":memory:");
    initializeDatabase(fresh);

    expect(tableShape(migrated, "workspaces")).toEqual(
      tableShape(fresh, "workspaces"),
    );
    expect(
      migrated
        .prepare("PRAGMA foreign_key_list(notes)")
        .all()
        .map((row) => row.table),
    ).toContain("workspaces");
    expect(migrated.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(
      migrated
        .prepare(
          "SELECT name FROM sqlite_master WHERE sql LIKE '%workspaces_migrated%'",
        )
        .all(),
    ).toEqual([]);
    expect(() =>
      migrated.exec(`
        INSERT INTO workspaces (
          id, name, root_paths, created_at, updated_at, last_opened_at,
          sort_order
        ) VALUES (
          'workspace-2', 'repo-b', '["/tmp/repo-a"]', '2026-08-01T00:00:00.000Z',
          '2026-08-01T00:00:00.000Z', '2026-08-01T00:00:00.000Z', 2000
        )
      `),
    ).not.toThrow();
  });

  it("moves built-in ACP agent ids onto their registry ids and keeps the rows", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    const now = "2026-10-05T00:00:00.000Z";
    database.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Repo', '["/repo"]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, provider_snapshot_json, created_at, updated_at)
      VALUES
        ('s-grok', 'w1', 'Grok work', 'grok-build', 'idle', 'native-write',
         '{"providerId":"grok-build","modelId":"grok-4.6"}', '${now}', '${now}'),
        ('s-codex', 'w1', 'Codex work', 'codex', 'idle', 'read-only',
         '{"providerId":"codex","modelId":"gpt-5.5"}', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's-grok', 'user', 'hello', '[]', '${now}');
      INSERT INTO agent_roles (id, name, agent_id, provider_id, created_at, updated_at)
      VALUES ('r1', 'Reviewer', 'devin', 'devin', '${now}', '${now}');
      INSERT INTO agent_provider_defaults (agent_id, provider_id, model_id, created_at, updated_at)
      VALUES ('cursor', 'cursor', 'auto', '${now}', '${now}');
      INSERT INTO app_settings (key, value_json, updated_at)
      VALUES ('commitMessageModel', '{"agentId":"grok-build","providerId":"grok-build","modelId":"grok-4.6"}', '${now}');
    `);
    database.exec(`PRAGMA user_version = 13`);

    initializeDatabase(database);

    expect(
      database
        .prepare(
          "SELECT id, agent_type, json_extract(provider_snapshot_json, '$.providerId') AS provider FROM sessions ORDER BY id",
        )
        .all(),
    ).toEqual([
      { id: "s-codex", agent_type: "codex", provider: "codex" },
      {
        id: "s-grok",
        agent_type: "acp:grok-build",
        provider: "acp:grok-build",
      },
    ]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
    expect(
      database.prepare("SELECT agent_id, provider_id FROM agent_roles").get(),
    ).toEqual({ agent_id: "acp:devin", provider_id: "acp:devin" });
    expect(
      database
        .prepare("SELECT agent_id, provider_id FROM agent_provider_defaults")
        .get(),
    ).toEqual({ agent_id: "acp:cursor", provider_id: "acp:cursor" });
    expect(
      JSON.parse(
        (
          database
            .prepare(
              "SELECT value_json FROM app_settings WHERE key = 'commitMessageModel'",
            )
            .get() as { value_json: string }
        ).value_json,
      ),
    ).toEqual({
      agentId: "acp:grok-build",
      providerId: "acp:grok-build",
      modelId: "grok-4.6",
    });
  });

  it("adds avatar_json to agent roles from version 14 and keeps user data", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec("ALTER TABLE agent_roles DROP COLUMN avatar_json");
    const now = "2026-10-06T00:00:00.000Z";
    database.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Repo', '["/repo"]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, agent_role_id, created_at, updated_at)
      VALUES ('s1', 'w1', 'Role work', 'pi', 'idle', 'read-only', 'r1', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO notes (id, kind, title, body_markdown, created_at, updated_at)
      VALUES ('n1', 'note', 'Spec', 'body', '${now}', '${now}');
      INSERT INTO issues (id, title, workspace_id, created_at, updated_at)
      VALUES ('i1', 'Ship avatars', 'w1', '${now}', '${now}');
      INSERT INTO agent_roles (id, name, agent_id, model_id, skill_ids_json, created_at, updated_at)
      VALUES ('r1', 'Reviewer', 'pi', 'deepseek', '["review"]', '${now}', '${now}');
      PRAGMA user_version = 14;
    `);

    initializeDatabase(database);

    expect(
      database
        .prepare(
          "SELECT id, name, model_id, skill_ids_json, avatar_json FROM agent_roles",
        )
        .all(),
    ).toEqual([
      {
        id: "r1",
        name: "Reviewer",
        model_id: "deepseek",
        skill_ids_json: '["review"]',
        avatar_json: null,
      },
    ]);
    expect(
      database.prepare("SELECT id, agent_role_id FROM sessions").all(),
    ).toEqual([{ id: "s1", agent_role_id: "r1" }]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
    expect(database.prepare("SELECT title FROM notes").all()).toEqual([
      { title: "Spec" },
    ]);
    expect(database.prepare("SELECT title FROM issues").all()).toEqual([
      { title: "Ship avatars" },
    ]);
    expect(database.prepare("SELECT name FROM workspaces").all()).toEqual([
      { name: "Repo" },
    ]);
  });

  it("adds description to agent roles from version 15 and keeps user data", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec("ALTER TABLE agent_roles DROP COLUMN description");
    const now = "2026-10-06T00:00:00.000Z";
    database.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Repo', '["/repo"]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, agent_role_id, created_at, updated_at)
      VALUES ('s1', 'w1', 'Role work', 'pi', 'idle', 'read-only', 'r1', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO notes (id, kind, title, body_markdown, created_at, updated_at)
      VALUES ('n1', 'note', 'Spec', 'body', '${now}', '${now}');
      INSERT INTO issues (id, title, workspace_id, created_at, updated_at)
      VALUES ('i1', 'Describe roles', 'w1', '${now}', '${now}');
      INSERT INTO agent_roles (id, name, agent_id, model_id, avatar_json, created_at, updated_at)
      VALUES ('r1', 'Reviewer', 'pi', 'deepseek', '{"kind":"initial","color":"red"}', '${now}', '${now}');
      PRAGMA user_version = 15;
    `);

    initializeDatabase(database);

    expect(
      database
        .prepare("SELECT id, name, avatar_json, description FROM agent_roles")
        .all(),
    ).toEqual([
      {
        id: "r1",
        name: "Reviewer",
        avatar_json: '{"kind":"initial","color":"red"}',
        description: null,
      },
    ]);
    expect(
      database.prepare("SELECT id, agent_role_id FROM sessions").all(),
    ).toEqual([{ id: "s1", agent_role_id: "r1" }]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
    expect(database.prepare("SELECT title FROM notes").all()).toEqual([
      { title: "Spec" },
    ]);
    expect(database.prepare("SELECT title FROM issues").all()).toEqual([
      { title: "Describe roles" },
    ]);
  });

  it("drops the standalone chat tables from version 16 and keeps user data", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    const now = "2026-10-07T00:00:00.000Z";
    database.exec(`
      CREATE TABLE conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE conversation_messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content_json TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
      );
      INSERT INTO conversations (id, title, provider_id, model_id, created_at, updated_at)
      VALUES ('c1', 'Old chat', 'openai', 'gpt-5', '${now}', '${now}');
      INSERT INTO conversation_messages (id, conversation_id, role, content_json, status, created_at, updated_at)
      VALUES ('cm1', 'c1', 'user', '[]', 'completed', '${now}', '${now}');
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Repo', '["/repo"]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Agent work', 'pi', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO notes (id, kind, title, body_markdown, created_at, updated_at)
      VALUES ('n1', 'note', 'Spec', 'body', '${now}', '${now}');
      INSERT INTO issues (id, title, workspace_id, created_at, updated_at)
      VALUES ('i1', 'Chat on pi', 'w1', '${now}', '${now}');
      PRAGMA user_version = 16;
    `);

    initializeDatabase(database);

    expect(
      database
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'conversation%'",
        )
        .all(),
    ).toEqual([]);
    expect(database.prepare("SELECT title FROM sessions").all()).toEqual([
      { title: "Agent work" },
    ]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
    expect(database.prepare("SELECT title FROM notes").all()).toEqual([
      { title: "Spec" },
    ]);
    expect(database.prepare("SELECT title FROM issues").all()).toEqual([
      { title: "Chat on pi" },
    ]);
  });

  it("adds roster_json to teams from version 17 and keeps user data", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec("ALTER TABLE teams DROP COLUMN roster_json");
    const now = "2026-10-07T00:00:00.000Z";
    database.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Repo', '["/repo"]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Lead', 'codex', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO notes (id, kind, title, body_markdown, created_at, updated_at)
      VALUES ('n1', 'note', 'Spec', 'body', '${now}', '${now}');
      INSERT INTO issues (id, title, workspace_id, created_at, updated_at)
      VALUES ('i1', 'Roster teams', 'w1', '${now}', '${now}');
      INSERT INTO teams (id, lead_session_id, workspace_id, status, created_at, updated_at)
      VALUES ('t1', 's1', 'w1', 'active', '${now}', '${now}');
      PRAGMA user_version = 17;
    `);

    initializeDatabase(database);

    expect(
      database
        .prepare("SELECT id, lead_session_id, status, roster_json FROM teams")
        .all(),
    ).toEqual([
      {
        id: "t1",
        lead_session_id: "s1",
        status: "active",
        roster_json: null,
      },
    ]);
    expect(database.prepare("SELECT title FROM sessions").all()).toEqual([
      { title: "Lead" },
    ]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
    expect(database.prepare("SELECT title FROM notes").all()).toEqual([
      { title: "Spec" },
    ]);
    expect(database.prepare("SELECT title FROM issues").all()).toEqual([
      { title: "Roster teams" },
    ]);
  });

  it("numbers issues and types status columns from version 18 and keeps user data", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    const now = "2026-10-08T00:00:00.000Z";
    database.exec(`
      DROP TABLE issue_sessions;
      DROP TABLE issue_relations;
      DROP TABLE issue_label_links;
      DROP TABLE issue_events;
      DROP TABLE issues;
      CREATE TABLE issues (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        description_markdown TEXT NOT NULL DEFAULT '',
        color TEXT,
        status TEXT NOT NULL DEFAULT 'backlog',
        priority TEXT NOT NULL DEFAULT 'none',
        workspace_id TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        revision INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE SET NULL
      );
      ALTER TABLE issue_columns DROP COLUMN category;
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Repo', '["/repo"]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Lead', 'codex', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO notes (id, kind, title, body_markdown, created_at, updated_at)
      VALUES ('n1', 'note', 'Spec', 'body', '${now}', '${now}');
      INSERT INTO issue_columns (field, id, title, color, sort_order, created_at, updated_at)
      VALUES
        ('status', 'backlog', 'Backlog', NULL, 0, '${now}', '${now}'),
        ('status', 'doing', 'Doing', NULL, 1000, '${now}', '${now}'),
        ('status', 'blocked', 'Blocked', NULL, 1500, '${now}', '${now}'),
        ('status', 'done', 'Done', NULL, 2000, '${now}', '${now}'),
        ('priority', 'none', 'No priority', NULL, 0, '${now}', '${now}');
      INSERT INTO issues (id, title, status, workspace_id, created_at, updated_at)
      VALUES
        ('i-late', 'Second', 'doing', 'w1', '2026-10-02T00:00:00.000Z', '${now}'),
        ('i-early', 'First', 'done', NULL, '2026-10-01T00:00:00.000Z', '2026-10-05T00:00:00.000Z');
      PRAGMA user_version = 18;
    `);

    initializeDatabase(database);

    expect(
      database
        .prepare(
          "SELECT id, number, space_id, parent_id, completed_at FROM issues ORDER BY number",
        )
        .all(),
    ).toEqual([
      {
        id: "i-early",
        number: 1,
        space_id: "local",
        parent_id: null,
        completed_at: "2026-10-05T00:00:00.000Z",
      },
      {
        id: "i-late",
        number: 2,
        space_id: "local",
        parent_id: null,
        completed_at: null,
      },
    ]);
    expect(
      database
        .prepare(
          "SELECT id, category FROM issue_columns WHERE field = 'status' ORDER BY sort_order",
        )
        .all(),
    ).toEqual([
      { id: "backlog", category: "backlog" },
      { id: "doing", category: "started" },
      { id: "blocked", category: "unstarted" },
      { id: "done", category: "completed" },
    ]);
    expect(database.prepare("SELECT title FROM sessions").all()).toEqual([
      { title: "Lead" },
    ]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
    expect(database.prepare("SELECT title FROM notes").all()).toEqual([
      { title: "Spec" },
    ]);
    expect(
      database
        .prepare("SELECT title, workspace_id FROM issues ORDER BY number")
        .all(),
    ).toEqual([
      { title: "First", workspace_id: null },
      { title: "Second", workspace_id: "w1" },
    ]);
  });

  it("backfills collaborative note docs from version 19 and keeps user data", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec("ALTER TABLE notes DROP COLUMN doc_state");
    database.exec("ALTER TABLE notes DROP COLUMN space_id");
    const now = "2026-10-08T00:00:00.000Z";
    database.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Repo', '["/repo"]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Lead', 'codex', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO issues (id, title, workspace_id, created_at, updated_at)
      VALUES ('i1', 'Collab notes', 'w1', '${now}', '${now}');
      INSERT INTO notes (id, kind, title, body_markdown, revision, created_at, updated_at)
      VALUES
        ('f1', 'folder', 'Specs', '', 1, '${now}', '${now}'),
        ('n1', 'note', 'Plan', '# Plan

- [ ] sync', 4, '${now}', '${now}');
      PRAGMA user_version = 19;
    `);

    initializeDatabase(database);

    const notes = database
      .prepare(
        "SELECT id, title, body_markdown, revision, space_id, doc_state FROM notes ORDER BY id",
      )
      .all() as {
      id: string;
      title: string;
      body_markdown: string;
      revision: number;
      space_id: string;
      doc_state: Uint8Array | null;
    }[];
    expect(notes.map(({ doc_state: _doc, ...note }) => note)).toEqual([
      {
        id: "f1",
        title: "Specs",
        body_markdown: "",
        revision: 1,
        space_id: "local",
      },
      {
        id: "n1",
        title: "Plan",
        body_markdown: "# Plan\n\n- [ ] sync",
        revision: 4,
        space_id: "local",
      },
    ]);
    expect(notes[0]?.doc_state).toBeNull();
    expect(noteDocToMarkdown(notes[1]?.doc_state as Uint8Array)).toBe(
      "# Plan\n\n- [ ] sync",
    );
    expect(database.prepare("SELECT title FROM sessions").all()).toEqual([
      { title: "Lead" },
    ]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
    expect(database.prepare("SELECT title FROM issues").all()).toEqual([
      { title: "Collab notes" },
    ]);
  });

  it("marks earlier session results as visited from version 20 and keeps user data", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    const now = "2026-10-08T00:00:00.000Z";
    const result = "2026-10-07T12:00:00.000Z";
    const visit = "2026-10-06T12:00:00.000Z";
    database.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Repo', '["/repo"]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES
        ('s1', 'w1', 'Never visited', 'codex', 'idle', 'read-only', '${now}', '${now}'),
        ('s2', 'w1', 'Visited earlier', 'codex', 'idle', 'read-only', '${now}', '${now}'),
        ('s3', 'w1', 'Marked unread', 'codex', 'idle', 'read-only', '${now}', '${now}'),
        ('s4', 'w1', 'No result', 'codex', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO session_attention (session_id, last_visited_at, latest_result_at, result_disposition, updated_at)
      VALUES
        ('s1', NULL, '${result}', 'automatic', '${now}'),
        ('s2', '${visit}', '${result}', 'automatic', '${now}'),
        ('s3', NULL, '${result}', 'unread', '${now}'),
        ('s4', NULL, NULL, 'automatic', '${now}');
      PRAGMA user_version = 20;
    `);

    initializeDatabase(database);

    expect(
      database
        .prepare(
          "SELECT session_id, last_visited_at, result_disposition FROM session_attention ORDER BY session_id",
        )
        .all(),
    ).toEqual([
      {
        session_id: "s1",
        last_visited_at: result,
        result_disposition: "automatic",
      },
      {
        session_id: "s2",
        last_visited_at: visit,
        result_disposition: "automatic",
      },
      { session_id: "s3", last_visited_at: null, result_disposition: "unread" },
      {
        session_id: "s4",
        last_visited_at: null,
        result_disposition: "automatic",
      },
    ]);
    expect(
      database.prepare("SELECT title FROM sessions ORDER BY id").all(),
    ).toEqual([
      { title: "Never visited" },
      { title: "Visited earlier" },
      { title: "Marked unread" },
      { title: "No result" },
    ]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
  });

  it("adds stop_reason to turn stats from version 21 and keeps user data", async () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec("ALTER TABLE message_turn_stats DROP COLUMN stop_reason");
    const now = "2026-10-09T00:00:00.000Z";
    database.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Repo', '["/repo"]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Explain', 'codex', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES
        ('m1', 's1', 'user', 'hello', '[]', '${now}'),
        ('m2', 's1', 'assistant', 'hi', '[]', '${now}');
      INSERT INTO message_turn_stats (message_id, session_id, duration_ms, usage_json, completed_at)
      VALUES ('m2', 's1', 1200, NULL, '${now}');
      INSERT INTO notes (id, kind, title, body_markdown, created_at, updated_at)
      VALUES ('n1', 'note', 'Spec', 'body', '${now}', '${now}');
      INSERT INTO issues (id, title, workspace_id, created_at, updated_at)
      VALUES ('i1', 'Stop marker', 'w1', '${now}', '${now}');
      PRAGMA user_version = 21;
    `);

    initializeDatabase(database);

    const turnStats = createSqliteMessageTurnStatsRepository(database);
    expect(await turnStats.listBySessionId("s1")).toEqual({
      m2: {
        type: "turn.completed",
        sessionId: "s1",
        messageId: "m2",
        durationMs: 1200,
        usage: undefined,
        completedAt: now,
      },
    });
    await turnStats.upsert({
      type: "turn.completed",
      sessionId: "s1",
      messageId: "m1",
      durationMs: 300,
      stopReason: "cancelled",
      completedAt: now,
    });
    expect((await turnStats.listBySessionId("s1")).m1?.stopReason).toBe(
      "cancelled",
    );
    expect(database.prepare("SELECT title FROM sessions").all()).toEqual([
      { title: "Explain" },
    ]);
    expect(
      database.prepare("SELECT content FROM messages ORDER BY id").all(),
    ).toEqual([{ content: "hello" }, { content: "hi" }]);
    expect(database.prepare("SELECT title FROM notes").all()).toEqual([
      { title: "Spec" },
    ]);
    expect(database.prepare("SELECT title FROM issues").all()).toEqual([
      { title: "Stop marker" },
    ]);
  });

  it("adds runs and run ids from version 22 and keeps user data", async () => {
    const database = new DatabaseSync(":memory:");
    database.exec(
      readFileSync(
        createRequire(import.meta.url).resolve(
          "@cocurdex/test-fixtures/db/schema-v22.sql",
        ),
        "utf8",
      ),
    );
    const now = "2026-10-11T00:00:00.000Z";
    database.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Repo', '["/repo"]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Explain', 'codex', 'running', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO tool_calls (id, session_id, title, status, content_json, locations_json, started_at, updated_at)
      VALUES ('t1', 's1', 'Read', 'completed', '[]', '[]', '${now}', '${now}');
      INSERT INTO notes (id, kind, title, body_markdown, created_at, updated_at)
      VALUES ('n1', 'note', 'Spec', 'body', '${now}', '${now}');
      INSERT INTO issues (id, title, workspace_id, created_at, updated_at)
      VALUES ('i1', 'Runs', 'w1', '${now}', '${now}');
    `);

    initializeDatabase(database);

    const fresh = new DatabaseSync(":memory:");
    initializeDatabase(fresh);
    for (const table of ["messages", "tool_calls", "runs"]) {
      expect(tableShape(database, table)).toEqual(tableShape(fresh, table));
    }
    expect(database.prepare("SELECT id, run_id FROM messages").all()).toEqual([
      { id: "m1", run_id: null },
    ]);
    expect(database.prepare("SELECT id, run_id FROM tool_calls").all()).toEqual(
      [{ id: "t1", run_id: null }],
    );
    expect(database.prepare("SELECT status FROM sessions").all()).toEqual([
      { status: "running" },
    ]);
    expect(database.prepare("SELECT title FROM notes").all()).toEqual([
      { title: "Spec" },
    ]);
    expect(database.prepare("SELECT title FROM issues").all()).toEqual([
      { title: "Runs" },
    ]);
  });

  it("adds host access tables from version 23 and keeps user data", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec(`
      DROP TABLE host_pairings;
      DROP TABLE host_devices;
      DROP TABLE host_access_audit;
    `);
    const now = "2026-10-11T00:00:00.000Z";
    database.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Repo', '["/repo"]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Explain', 'codex', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO notes (id, kind, title, body_markdown, created_at, updated_at)
      VALUES ('n1', 'note', 'Spec', 'body', '${now}', '${now}');
      INSERT INTO issues (id, title, workspace_id, created_at, updated_at)
      VALUES ('i1', 'Pairing', 'w1', '${now}', '${now}');
      PRAGMA user_version = 23;
    `);

    initializeDatabase(database);

    const fresh = new DatabaseSync(":memory:");
    initializeDatabase(fresh);
    for (const table of [
      "host_devices",
      "host_pairings",
      "host_access_audit",
    ]) {
      expect(tableShape(database, table)).toEqual(tableShape(fresh, table));
    }
    expect(database.prepare("SELECT title FROM sessions").all()).toEqual([
      { title: "Explain" },
    ]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
    expect(database.prepare("SELECT title FROM notes").all()).toEqual([
      { title: "Spec" },
    ]);
    expect(database.prepare("SELECT title FROM issues").all()).toEqual([
      { title: "Pairing" },
    ]);
  });

  it("keys provider threads by agent from version 24 and keeps user data", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec(`
      DROP TABLE agent_provider_sessions;
      DROP TABLE context_transfers;
      ALTER TABLE runs DROP COLUMN agent_type;
      CREATE TABLE agent_provider_sessions (
        session_id TEXT PRIMARY KEY,
        provider_session_id TEXT,
        provider_state_json TEXT NOT NULL,
        provider_version TEXT,
        resumable INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );
    `);
    const now = "2026-10-12T00:00:00.000Z";
    database.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Repo', '["/repo"]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Explain', 'codex', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO runs (id, session_id, trigger_message_id, status, started_at)
      VALUES ('r1', 's1', 'm1', 'completed', '${now}');
      INSERT INTO agent_provider_sessions (
        session_id, provider_session_id, provider_state_json, resumable, updated_at
      ) VALUES ('s1', 'thread-1', '{"model":"gpt"}', 1, '${now}');
      INSERT INTO notes (id, kind, title, body_markdown, created_at, updated_at)
      VALUES ('n1', 'note', 'Spec', 'body', '${now}', '${now}');
      INSERT INTO issues (id, title, workspace_id, created_at, updated_at)
      VALUES ('i1', 'Handoff', 'w1', '${now}', '${now}');
      PRAGMA user_version = 24;
    `);

    initializeDatabase(database);

    const fresh = new DatabaseSync(":memory:");
    initializeDatabase(fresh);
    for (const table of [
      "agent_provider_sessions",
      "runs",
      "context_transfers",
    ]) {
      expect(tableShape(database, table)).toEqual(tableShape(fresh, table));
    }
    expect(
      database
        .prepare(
          "SELECT session_id, agent_type, provider_session_id, provider_state_json, resumable FROM agent_provider_sessions",
        )
        .all(),
    ).toEqual([
      {
        session_id: "s1",
        agent_type: "codex",
        provider_session_id: "thread-1",
        provider_state_json: '{"model":"gpt"}',
        resumable: 1,
      },
    ]);
    expect(database.prepare("SELECT id, agent_type FROM runs").all()).toEqual([
      { id: "r1", agent_type: "codex" },
    ]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
    expect(database.prepare("SELECT title FROM sessions").all()).toEqual([
      { title: "Explain" },
    ]);
    expect(database.prepare("SELECT title FROM notes").all()).toEqual([
      { title: "Spec" },
    ]);
    expect(database.prepare("SELECT title FROM issues").all()).toEqual([
      { title: "Handoff" },
    ]);
  });

  it("accepts native context transfers from version 25 and keeps user data", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec(`
      DROP TABLE context_transfers;
      CREATE TABLE context_transfers (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('fork', 'agent_switch')),
        source_session_id TEXT NOT NULL,
        target_session_id TEXT NOT NULL,
        source_message_id TEXT,
        source_agent_types_json TEXT NOT NULL DEFAULT '[]',
        target_agent_type TEXT,
        status TEXT NOT NULL CHECK (status IN ('pending', 'consumed')),
        strategy TEXT CHECK (strategy IN ('full', 'delta')),
        covered_message_count INTEGER NOT NULL DEFAULT 0,
        handoff_text TEXT,
        consumed_by_message_id TEXT,
        created_at TEXT NOT NULL,
        consumed_at TEXT,
        FOREIGN KEY (target_session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );
    `);
    const now = "2026-10-12T00:00:00.000Z";
    database.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Repo', '["/repo"]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Explain', 'codex', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO context_transfers (
        id, kind, source_session_id, target_session_id, status, strategy,
        covered_message_count, handoff_text, created_at
      ) VALUES ('t1', 'agent_switch', 's1', 's1', 'consumed', 'full', 1, 'handoff', '${now}');
      INSERT INTO notes (id, kind, title, body_markdown, created_at, updated_at)
      VALUES ('n1', 'note', 'Spec', 'body', '${now}', '${now}');
      INSERT INTO issues (id, title, workspace_id, created_at, updated_at)
      VALUES ('i1', 'Handoff', 'w1', '${now}', '${now}');
      PRAGMA user_version = 25;
    `);

    initializeDatabase(database);

    database.exec(`
      INSERT INTO context_transfers (
        id, kind, source_session_id, target_session_id, status, strategy, created_at
      ) VALUES ('t2', 'fork', 's1', 's1', 'consumed', 'native', '${now}');
    `);
    expect(
      database
        .prepare(
          "SELECT id, strategy, handoff_text FROM context_transfers ORDER BY id",
        )
        .all(),
    ).toEqual([
      { id: "t1", strategy: "full", handoff_text: "handoff" },
      { id: "t2", strategy: "native", handoff_text: null },
    ]);
    expect(
      database
        .prepare(
          "SELECT name FROM sqlite_master WHERE name = 'idx_context_transfers_target'",
        )
        .all(),
    ).toHaveLength(1);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
    expect(database.prepare("SELECT title FROM sessions").all()).toEqual([
      { title: "Explain" },
    ]);
    expect(database.prepare("SELECT title FROM notes").all()).toEqual([
      { title: "Spec" },
    ]);
    expect(database.prepare("SELECT title FROM issues").all()).toEqual([
      { title: "Handoff" },
    ]);
  });

  it("adds session pins from version 26 and keeps user data", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec("ALTER TABLE sessions DROP COLUMN pinned_at");
    const now = "2026-10-12T00:00:00.000Z";
    database.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Repo', '["/repo"]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Explain', 'codex', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO notes (id, kind, title, body_markdown, created_at, updated_at)
      VALUES ('n1', 'note', 'Spec', 'body', '${now}', '${now}');
      INSERT INTO issues (id, title, workspace_id, created_at, updated_at)
      VALUES ('i1', 'Pins', 'w1', '${now}', '${now}');
      PRAGMA user_version = 26;
    `);

    initializeDatabase(database);

    expect(
      database.prepare("SELECT id, title, pinned_at FROM sessions").all(),
    ).toEqual([{ id: "s1", title: "Explain", pinned_at: null }]);
    expect(database.prepare("SELECT name FROM workspaces").all()).toEqual([
      { name: "Repo" },
    ]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
    expect(database.prepare("SELECT title FROM notes").all()).toEqual([
      { title: "Spec" },
    ]);
    expect(database.prepare("SELECT title FROM issues").all()).toEqual([
      { title: "Pins" },
    ]);
  });

  it("adds decks from version 31 and keeps user data", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec("DROP TABLE decks");
    const now = "2026-10-19T00:00:00.000Z";
    database.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Repo', '["/repo"]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Explain', 'codex', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO notes (id, kind, title, body_markdown, created_at, updated_at)
      VALUES ('n1', 'note', 'Spec', 'body', '${now}', '${now}');
      INSERT INTO issues (id, title, workspace_id, created_at, updated_at)
      VALUES ('i1', 'Decks', 'w1', '${now}', '${now}');
      PRAGMA user_version = 31;
    `);

    initializeDatabase(database);

    database.exec(`
      INSERT INTO decks (id, workspace_id, title, content_json, slide_count, created_at, updated_at)
      VALUES ('d1', 'w1', 'Pitch', '{}', 0, '${now}', '${now}');
    `);
    expect(
      database.prepare("SELECT id, title, revision FROM decks").all(),
    ).toEqual([{ id: "d1", title: "Pitch", revision: 1 }]);
    expect(database.prepare("SELECT title FROM sessions").all()).toEqual([
      { title: "Explain" },
    ]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
    expect(database.prepare("SELECT title FROM notes").all()).toEqual([
      { title: "Spec" },
    ]);
    expect(database.prepare("SELECT title FROM issues").all()).toEqual([
      { title: "Decks" },
    ]);
  });

  it("adds workspace trust from version 56, trusting existing workspaces, and keeps user data", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    const now = "2026-12-02T00:00:00.000Z";
    database.exec(`
      DROP TABLE workspace_trust;
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Shop', '[]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Fix checkout', 'pi', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      PRAGMA user_version = 56;
    `);

    initializeDatabase(database);

    const trust = createSqliteWorkspaceTrustRepository(database);
    expect(trust.trustedAt("w1")).toBe(now);
    database.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w2', 'Cloned', '[]', '${now}', '${now}', '${now}');
    `);
    expect(trust.trustedAt("w2")).toBeNull();
    expect(database.prepare("SELECT title FROM sessions").all()).toEqual([
      { title: "Fix checkout" },
    ]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
  });

  it("adds work reports from version 55 and keeps user data", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    const now = "2026-12-02T00:00:00.000Z";
    database.exec(`
      DROP TABLE work_reports;
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Shop', '[]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Fix checkout', 'pi', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s2', 'w1', 'Remote task', 'pi', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, origin_json, created_at)
      VALUES ('m2', 's2', 'user', 'brief', '[]', '{"kind":"remoteHost","hostName":"Studio","senderName":"Ada"}', '${now}');
      PRAGMA user_version = 55;
    `);

    initializeDatabase(database);

    const reports = createSqliteWorkReportRepository(database);
    expect(reports.isEnrolled("s2")).toBe(true);
    expect(reports.isEnrolled("s1")).toBe(false);
    const report = {
      status: "ready" as const,
      summary: "Done",
      question: null,
    };
    reports.record("s1", "r1", report, now);
    expect(reports.latest("s1")).toEqual({ runId: "r1", report });
    expect(
      database.prepare("SELECT title FROM sessions ORDER BY id").all(),
    ).toEqual([{ title: "Fix checkout" }, { title: "Remote task" }]);
    expect(
      database.prepare("SELECT content FROM messages ORDER BY id").all(),
    ).toEqual([{ content: "hello" }, { content: "brief" }]);
  });

  it("adds agent requests from version 53, one open per session and key, and keeps user data", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    const now = "2026-11-29T00:00:00.000Z";
    database.exec(`
      DROP TABLE agent_requests;
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Shop', '[]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Coach', 'pi', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      PRAGMA user_version = 53;
    `);

    initializeDatabase(database);

    const requests = createSqliteAgentRequestRepository(database);
    const request = {
      id: "q1",
      sessionId: "s1",
      kind: "sign-in" as const,
      key: "mcp:linear",
      title: "Sign in to Linear",
      detail: "The Linear MCP server needs a sign-in.",
      status: "open" as const,
      note: null,
      createdAt: now,
      resolvedAt: null,
      notifiedAt: null,
      options: [],
      recommended: null,
      reason: null,
      answer: null,
      goalIssueId: null,
      expiresAt: null,
      remindedAt: null,
      supersededBy: null,
      background: false,
    };
    requests.insert(request);
    expect(() => requests.insert({ ...request, id: "q2" })).toThrow();
    expect(requests.close("q1", "done", null, now)).toBe(true);
    requests.insert({ ...request, id: "q3" });
    expect(requests.listOpen().map((open) => open.id)).toEqual(["q3"]);
    expect(database.prepare("SELECT title FROM sessions").all()).toEqual([
      { title: "Coach" },
    ]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
  });

  it("moves rsrs links into per-provider links from version 52 and keeps memories", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    const now = "2026-11-28T00:00:00.000Z";
    database.exec(`
      DROP TABLE memory_entry_links;
      ALTER TABLE memory_entries ADD COLUMN remote_id TEXT;
      CREATE INDEX idx_memory_entries_remote
        ON memory_entries(remote_id) WHERE remote_id IS NOT NULL;
      INSERT INTO memory_entries (id, title, content, created_at, updated_at, remote_id) VALUES
        ('m1', 'Release flow', 'Tag beta first', '${now}', '${now}', 'r-1'),
        ('m2', 'Tea', 'Green tea', '${now}', '${now}', NULL);
      PRAGMA user_version = 52;
    `);

    initializeDatabase(database);

    const entries = createSqliteMemoryEntriesRepository(database);
    expect(entries.findByRemoteId("rsrs", "r-1")?.title).toBe("Release flow");
    expect([...entries.remoteIds("rsrs")]).toEqual([["m1", "r-1"]]);
    expect(entries.remoteIds("ai-memory").size).toBe(0);
    expect(
      entries
        .all()
        .map((entry) => entry.id)
        .sort(),
    ).toEqual(["m1", "m2"]);
  });

  it("orders note siblings by title from version 51 and keeps notes", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    const now = "2026-11-20T00:00:00.000Z";
    database.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Shop', '[]', '${now}', '${now}', '${now}');
      INSERT INTO notes (id, workspace_id, parent_id, kind, title, body_markdown, sort_order, revision, created_at, updated_at) VALUES
        ('r1', 'w1', NULL, 'note', 'Roadmap', 'Plan', 1000, 3, '${now}', '${now}'),
        ('r2', 'w1', NULL, 'note', 'Discount math', 'Math', 2000, 1, '${now}', '${now}'),
        ('c1', 'w1', 'r1', 'note', 'zeta', '', 1000, 1, '${now}', '${now}'),
        ('c2', 'w1', 'r1', 'note', 'Alpha', '', 2000, 1, '${now}', '${now}'),
        ('p1', NULL, NULL, 'note', 'Scratchpad', 'Ideas', 3000, 1, '${now}', '${now}');
      PRAGMA user_version = 51;
    `);

    initializeDatabase(database);

    const rows = database
      .prepare(
        "SELECT id, title, body_markdown, revision, updated_at FROM notes ORDER BY parent_id IS NOT NULL, parent_id, workspace_id, sort_order",
      )
      .all();
    expect(rows.map((row) => row.id)).toEqual(["p1", "r2", "r1", "c2", "c1"]);
    expect(rows.find((row) => row.id === "r1")).toMatchObject({
      body_markdown: "Plan",
      revision: 3,
      updated_at: now,
    });
  });

  it("adds issue view pins from version 50 and keeps views and issues", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec("ALTER TABLE issue_views DROP COLUMN pinned_at");
    const now = "2026-11-17T00:00:00.000Z";
    database.exec(`
      INSERT INTO issue_views (id, title, group_by, layout, filters_json, created_at, updated_at)
      VALUES ('v1', 'Mine', 'priority', 'list', '[{"field":"priority","op":"eq","value":"high"}]', '${now}', '${now}');
      PRAGMA user_version = 50;
    `);

    initializeDatabase(database);

    expect(
      database
        .prepare(
          "SELECT id, title, group_by, filters_json, pinned_at FROM issue_views WHERE id = 'v1'",
        )
        .all(),
    ).toEqual([
      {
        id: "v1",
        title: "Mine",
        group_by: "priority",
        filters_json: '[{"field":"priority","op":"eq","value":"high"}]',
        pinned_at: null,
      },
    ]);
  });

  it("adds script run call keys from version 49 and keeps script runs", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec("ALTER TABLE script_run_agents DROP COLUMN call_key");
    const now = "2026-11-16T00:00:00.000Z";
    database.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Shop', '[]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Lead', 'pi', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO script_runs (id, workspace_id, requester_session_id, name, script, status, max_agents, agent_count, created_at)
      VALUES ('r1', 'w1', 's1', 'audit', 'return 1;', 'completed', 5, 1, '${now}');
      INSERT INTO script_run_agents (id, run_id, session_id, label, status, result_json, created_at)
      VALUES ('a1', 'r1', 's1', 'agent-1', 'completed', '"ok"', '${now}');
      PRAGMA user_version = 49;
    `);

    initializeDatabase(database);

    expect(
      database
        .prepare(
          "SELECT id, status, result_json, call_key FROM script_run_agents",
        )
        .all(),
    ).toEqual([
      { id: "a1", status: "completed", result_json: '"ok"', call_key: null },
    ]);
    expect(database.prepare("SELECT name FROM script_runs").all()).toEqual([
      { name: "audit" },
    ]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
  });

  it("adds the memory store from version 48 and keeps sessions, notes, and issues", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec(`
      DROP TABLE memory_fts;
      DROP TABLE memory_entry_history;
      DROP TABLE memory_entries;
    `);
    const now = "2026-11-15T00:00:00.000Z";
    database.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Shop', '[]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Explain', 'pi', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO notes (id, kind, title, body_markdown, sort_order, created_at, updated_at)
      VALUES ('n1', 'note', 'Spec', 'Body', 0, '${now}', '${now}');
      INSERT INTO issues (id, title, status, priority, created_at, updated_at)
      VALUES ('i1', 'Decks', 'backlog', 'none', '${now}', '${now}');
      PRAGMA user_version = 48;
    `);

    initializeDatabase(database);

    const entries = createSqliteMemoryEntriesRepository(database);
    entries.insert(
      {
        id: "e1",
        project: null,
        title: "发版流程",
        content: "先打 beta 标签，验证后再转正",
        kind: null,
        importance: "important",
        tags: [],
        parentId: null,
        supersedes: [],
        supersededBy: null,
        seeAlso: [],
        device: null,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      },
      { actor: null, at: now },
    );
    expect(
      entries
        .search({
          indexedTerms: ["发版流"],
          shortTerms: [],
          project: null,
          limit: 5,
        })
        .map((entry) => entry.id),
    ).toEqual(["e1"]);
    expect(database.prepare("SELECT title FROM sessions").all()).toEqual([
      { title: "Explain" },
    ]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
    expect(database.prepare("SELECT title FROM notes").all()).toEqual([
      { title: "Spec" },
    ]);
    expect(database.prepare("SELECT title FROM issues").all()).toEqual([
      { title: "Decks" },
    ]);
  });

  it("adds follow-ups from version 47 and keeps personas and messages", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec("DROP TABLE follow_ups");
    const now = "2026-11-15T00:00:00.000Z";
    database.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Personal', '[]', '${now}', '${now}', '${now}');
      INSERT INTO agent_roles (id, name, agent_id, created_at, updated_at)
      VALUES ('r1', 'Coach', 'pi', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Coach', 'pi', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO personal_agents (id, role_id, home_session_id, soul, is_default, created_at, updated_at)
      VALUES ('p1', 'r1', 's1', 'Calm', 1, '${now}', '${now}');
      PRAGMA user_version = 47;
    `);

    initializeDatabase(database);

    database.exec(`
      INSERT INTO follow_ups (id, agent_id, due_at, note, created_at)
      VALUES ('f1', 'p1', '${now}', 'Check the reply', '${now}');
    `);
    expect(database.prepare("SELECT id, status FROM follow_ups").all()).toEqual(
      [{ id: "f1", status: "pending" }],
    );
    expect(
      database.prepare("SELECT id, soul FROM personal_agents").all(),
    ).toEqual([{ id: "p1", soul: "Calm" }]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
  });

  it("adds the persona user address from version 46 and keeps personas", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec("ALTER TABLE personal_agents DROP COLUMN user_address");
    const now = "2026-11-13T00:00:00.000Z";
    database.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Personal', '[]', '${now}', '${now}', '${now}');
      INSERT INTO agent_roles (id, name, agent_id, created_at, updated_at)
      VALUES ('r1', 'Coach', 'pi', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Coach', 'pi', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO personal_agents (id, role_id, home_session_id, soul, is_default, created_at, updated_at)
      VALUES ('p1', 'r1', 's1', 'Calm', 1, '${now}', '${now}');
      PRAGMA user_version = 46;
    `);

    initializeDatabase(database);

    expect(
      database
        .prepare(
          "SELECT id, soul, is_default, user_address FROM personal_agents",
        )
        .all(),
    ).toEqual([{ id: "p1", soul: "Calm", is_default: 1, user_address: null }]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
  });

  it("adds remote delegation columns from version 45 and keeps delegations", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    const now = "2026-11-11T00:00:00.000Z";
    database.exec(`
      DROP TABLE delegations;
      CREATE TABLE delegations (
        work_session_id TEXT PRIMARY KEY,
        persona_id TEXT NOT NULL,
        requester_session_id TEXT NOT NULL,
        team_template_id TEXT,
        created_at TEXT NOT NULL
      );
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Personal', '[]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Coach', 'pi', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO delegations (work_session_id, persona_id, requester_session_id, team_template_id, created_at)
      VALUES ('s2', 'p1', 's1', NULL, '${now}');
      PRAGMA user_version = 45;
    `);

    initializeDatabase(database);

    expect(
      database
        .prepare(
          "SELECT work_session_id, persona_id, remote_host_id, remote_json FROM delegations",
        )
        .all(),
    ).toEqual([
      {
        work_session_id: "s2",
        persona_id: "p1",
        remote_host_id: null,
        remote_json: null,
      },
    ]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
  });

  it("adds delegations from version 43 and keeps user data", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec("DROP TABLE delegations;");
    const now = "2026-11-06T00:00:00.000Z";
    database.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Personal', '[]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Coach', 'pi', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO push_outbox (id, target_handle, plaintext, collapse_id, expires_at, attempts, next_attempt_at, created_at)
      VALUES ('o1', 'h1', '{}', 'c1', 1, 0, '${now}', '${now}');
      PRAGMA user_version = 43;
    `);

    initializeDatabase(database);

    database.exec(`
      INSERT INTO delegations (work_session_id, persona_id, requester_session_id, team_template_id, created_at)
      VALUES ('s2', 'p1', 's1', NULL, '${now}');
    `);
    expect(
      database.prepare("SELECT work_session_id FROM delegations").all(),
    ).toEqual([{ work_session_id: "s2" }]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
    expect(database.prepare("SELECT id FROM push_outbox").all()).toEqual([
      { id: "o1" },
    ]);
  });

  it("adds the push outbox from version 42 and keeps user data", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec("DROP TABLE push_outbox;");
    const now = "2026-11-06T00:00:00.000Z";
    database.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Personal', '[]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Coach', 'pi', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      PRAGMA user_version = 42;
    `);

    initializeDatabase(database);

    database.exec(`
      INSERT INTO push_outbox (id, target_handle, plaintext, collapse_id, expires_at, attempts, next_attempt_at, created_at)
      VALUES ('o1', 'h1', '{}', 'c1', 1, 0, '${now}', '${now}');
    `);
    expect(database.prepare("SELECT id FROM push_outbox").all()).toEqual([
      { id: "o1" },
    ]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
  });

  it("adds routine reports from version 41 and retires ask access", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec(
      "ALTER TABLE routine_runs DROP COLUMN outcome; ALTER TABLE routine_runs DROP COLUMN question;",
    );
    const now = "2026-11-06T00:00:00.000Z";
    database.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Personal', '[]', '${now}', '${now}', '${now}');
      INSERT INTO agent_roles (id, name, agent_id, created_at, updated_at)
      VALUES ('r1', 'Coach', 'pi', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Coach', 'pi', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO personal_agents (id, role_id, home_session_id, soul, is_default, created_at, updated_at)
      VALUES ('p1', 'r1', 's1', 'Calm', 1, '${now}', '${now}');
      INSERT INTO routines (id, agent_id, name, prompt, schedule_json, time_zone, access, created_at, updated_at)
      VALUES
        ('rt1', 'p1', 'Morning', 'Plan my day', '{"kind":"interval","minutes":60}', 'UTC', 'ask', '${now}', '${now}'),
        ('rt2', 'p1', 'Deploy', 'Ship it', '{"kind":"interval","minutes":60}', 'UTC', 'full', '${now}', '${now}');
      INSERT INTO routine_runs (id, routine_id, trigger, status, summary, started_at)
      VALUES ('run1', 'rt1', 'manual', 'succeeded', 'Three meetings', '${now}');
      PRAGMA user_version = 41;
    `);

    initializeDatabase(database);

    expect(
      database.prepare("SELECT id, access FROM routines ORDER BY id").all(),
    ).toEqual([
      { id: "rt1", access: "read-and-draft" },
      { id: "rt2", access: "full" },
    ]);
    expect(
      database
        .prepare("SELECT id, summary, outcome, question FROM routine_runs")
        .all(),
    ).toEqual([
      { id: "run1", summary: "Three meetings", outcome: null, question: null },
    ]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
  });

  it("moves personal agents onto pi from version 40 and keeps user data", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    const now = "2026-11-06T00:00:00.000Z";
    database.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Personal', '[]', '${now}', '${now}', '${now}');
      INSERT INTO provider_configs (id, name, base_url, created_at, updated_at)
      VALUES ('openrouter', 'OpenRouter', 'https://example.invalid', '${now}', '${now}');
      INSERT INTO provider_models (provider_id, model_id, name, api, source, created_at, updated_at)
      VALUES
        ('openrouter', 'kept-model', 'Kept', 'openai-completions', 'manual', '${now}', '${now}'),
        ('openrouter', 'default-model', 'Default', 'openai-completions', 'manual', '${now}', '${now}');
      INSERT INTO agent_provider_defaults (agent_id, provider_id, model_id, created_at, updated_at)
      VALUES ('pi', 'openrouter', 'default-model', '${now}', '${now}');
      INSERT INTO agent_roles (id, name, agent_id, provider_id, model_id, model_name, instructions, reasoning_effort, thinking_level, created_at, updated_at)
      VALUES
        ('r1', 'Coach', 'codex', 'openrouter', 'kept-model', 'Kept', 'Be brief', 'high', 'low', '${now}', '${now}'),
        ('r2', 'Scout', 'claude-agent', 'anthropic', 'claude-native', 'Native', NULL, NULL, NULL, '${now}', '${now}'),
        ('r3', 'Reviewer', 'codex', 'openai', 'gpt-x', 'GPT', NULL, 'high', NULL, '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, session_mode_id, permission_mode, provider_snapshot_json, created_at, updated_at)
      VALUES
        ('s1', 'w1', 'Coach', 'codex', 'idle', 'read-only', 'plan', 'auto', '{"providerId":"openrouter"}', '${now}', '${now}'),
        ('s2', 'w1', 'Scout', 'pi', 'idle', 'read-only', NULL, NULL, '{"providerId":"openrouter"}', '${now}', '${now}'),
        ('s3', 'w1', 'Morning', 'codex', 'idle', 'read-only', NULL, NULL, '{"providerId":"openai"}', '${now}', '${now}'),
        ('s4', 'w1', 'Work', 'codex', 'idle', 'read-only', NULL, NULL, '{"providerId":"openai"}', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO personal_agents (id, role_id, home_session_id, soul, is_default, created_at, updated_at)
      VALUES
        ('p1', 'r1', 's1', 'Calm', 1, '${now}', '${now}'),
        ('p2', 'r2', 's2', NULL, 0, '${now}', '${now}');
      INSERT INTO routines (id, agent_id, name, prompt, schedule_json, time_zone, session_id, created_at, updated_at)
      VALUES ('rt1', 'p1', 'Morning', 'Plan my day', '{"kind":"interval","minutes":60}', 'UTC', 's3', '${now}', '${now}');
      PRAGMA user_version = 40;
    `);

    initializeDatabase(database);

    expect(
      database
        .prepare(
          "SELECT id, agent_id, provider_id, model_id, model_name, instructions, reasoning_effort, thinking_level FROM agent_roles ORDER BY id",
        )
        .all(),
    ).toEqual([
      {
        id: "r1",
        agent_id: "pi",
        provider_id: "openrouter",
        model_id: "kept-model",
        model_name: "Kept",
        instructions: "Be brief",
        reasoning_effort: null,
        thinking_level: "low",
      },
      {
        id: "r2",
        agent_id: "pi",
        provider_id: "openrouter",
        model_id: "default-model",
        model_name: null,
        instructions: null,
        reasoning_effort: null,
        thinking_level: null,
      },
      {
        id: "r3",
        agent_id: "codex",
        provider_id: "openai",
        model_id: "gpt-x",
        model_name: "GPT",
        instructions: null,
        reasoning_effort: "high",
        thinking_level: null,
      },
    ]);
    expect(
      database
        .prepare(
          "SELECT id, agent_type, session_mode_id, permission_mode, provider_snapshot_json FROM sessions ORDER BY id",
        )
        .all(),
    ).toEqual([
      {
        id: "s1",
        agent_type: "pi",
        session_mode_id: null,
        permission_mode: null,
        provider_snapshot_json: null,
      },
      {
        id: "s2",
        agent_type: "pi",
        session_mode_id: null,
        permission_mode: null,
        provider_snapshot_json: '{"providerId":"openrouter"}',
      },
      {
        id: "s3",
        agent_type: "pi",
        session_mode_id: null,
        permission_mode: null,
        provider_snapshot_json: null,
      },
      {
        id: "s4",
        agent_type: "codex",
        session_mode_id: null,
        permission_mode: null,
        provider_snapshot_json: '{"providerId":"openai"}',
      },
    ]);
    expect(
      database
        .prepare("SELECT id, soul FROM personal_agents ORDER BY id")
        .all(),
    ).toEqual([
      { id: "p1", soul: "Calm" },
      { id: "p2", soul: null },
    ]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
  });

  it("adds routines from version 39 and keeps personal agents", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec("DROP TABLE routine_runs; DROP TABLE routines;");
    const now = "2026-11-05T00:00:00.000Z";
    database.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Personal', '[]', '${now}', '${now}', '${now}');
      INSERT INTO agent_roles (id, name, agent_id, created_at, updated_at)
      VALUES ('r1', 'Coach', 'pi', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Coach', 'pi', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO personal_agents (id, role_id, home_session_id, soul, is_default, created_at, updated_at)
      VALUES ('p1', 'r1', 's1', 'Calm', 1, '${now}', '${now}');
      PRAGMA user_version = 39;
    `);

    initializeDatabase(database);

    database.exec(`
      INSERT INTO routines (id, agent_id, name, prompt, schedule_json, time_zone, created_at, updated_at)
      VALUES ('rt1', 'p1', 'Morning', 'Plan my day', '{"kind":"interval","minutes":60}', 'UTC', '${now}', '${now}');
      INSERT INTO routine_runs (id, routine_id, trigger, status, started_at)
      VALUES ('run1', 'rt1', 'manual', 'succeeded', '${now}');
    `);
    expect(
      database
        .prepare("SELECT access, deliver, failure_count FROM routines")
        .all(),
    ).toEqual([
      { access: "read-and-draft", deliver: "inbox", failure_count: 0 },
    ]);
    expect(
      database.prepare("SELECT id, soul FROM personal_agents").all(),
    ).toEqual([{ id: "p1", soul: "Calm" }]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
  });

  it("adds personal agents from version 38 and keeps user data", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec("DROP TABLE personal_agents");
    const now = "2026-11-05T00:00:00.000Z";
    database.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Repo', '["/repo"]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Explain', 'codex', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO notes (id, kind, title, body_markdown, created_at, updated_at)
      VALUES ('n1', 'note', 'Spec', 'body', '${now}', '${now}');
      INSERT INTO issues (id, title, workspace_id, created_at, updated_at)
      VALUES ('i1', 'Assistant', 'w1', '${now}', '${now}');
      INSERT INTO agent_roles (id, name, agent_id, created_at, updated_at)
      VALUES ('r1', 'Coach', 'pi', '${now}', '${now}'),
             ('r2', 'Writer', 'pi', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s2', 'w1', 'Draft', 'pi', 'idle', 'read-only', '${now}', '${now}');
      PRAGMA user_version = 38;
    `);

    initializeDatabase(database);

    const insertAgent = (id: string, row: string, isDefault: number) =>
      database.exec(`
        INSERT INTO personal_agents (id, role_id, home_session_id, is_default, created_at, updated_at)
        VALUES ('${id}', 'r${row}', 's${row}', ${isDefault}, '${now}', '${now}');
      `);
    insertAgent("p1", "1", 1);
    expect(
      database
        .prepare("SELECT id, is_default, sort_order FROM personal_agents")
        .all(),
    ).toEqual([{ id: "p1", is_default: 1, sort_order: 0 }]);
    expect(() => insertAgent("p2", "2", 1)).toThrow();
    insertAgent("p2", "2", 0);
    expect(database.prepare("SELECT name FROM agent_roles").all()).toEqual([
      { name: "Coach" },
      { name: "Writer" },
    ]);
    expect(database.prepare("SELECT title FROM sessions").all()).toEqual([
      { title: "Explain" },
      { title: "Draft" },
    ]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
    expect(database.prepare("SELECT title FROM notes").all()).toEqual([
      { title: "Spec" },
    ]);
    expect(database.prepare("SELECT title FROM issues").all()).toEqual([
      { title: "Assistant" },
    ]);
  });

  it("adds entity links from version 32 and cleans them up on delete", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec("DROP TABLE entity_links");
    const now = "2026-10-21T00:00:00.000Z";
    database.exec(`
      INSERT INTO notes (id, kind, title, body_markdown, created_at, updated_at)
      VALUES ('n1', 'note', 'Spec', 'body', '${now}', '${now}');
      INSERT INTO issues (id, title, created_at, updated_at)
      VALUES ('i1', 'Links', '${now}', '${now}');
      PRAGMA user_version = 32;
    `);

    initializeDatabase(database);

    database.exec(`
      INSERT INTO entity_links (source_kind, source_id, target_kind, target_id, created_at)
      VALUES ('issue', 'i1', 'note', 'n1', '${now}');
    `);
    expect(database.prepare("SELECT title FROM notes").all()).toEqual([
      { title: "Spec" },
    ]);
    database.exec("DELETE FROM notes WHERE id = 'n1'");
    expect(database.prepare("SELECT * FROM entity_links").all()).toEqual([]);
    expect(database.prepare("SELECT title FROM issues").all()).toEqual([
      { title: "Links" },
    ]);
  });

  it("adds device public keys from version 33 and keeps paired devices", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec(`
      ALTER TABLE host_devices DROP COLUMN approved_at;
      ALTER TABLE host_devices DROP COLUMN push_platform;
      ALTER TABLE host_devices DROP COLUMN push_handle;
      ALTER TABLE host_devices DROP COLUMN push_updated_at;
      DROP INDEX idx_host_devices_public_key;
      ALTER TABLE host_devices DROP COLUMN public_key;
    `);
    const now = "2026-10-31T00:00:00.000Z";
    database.exec(`
      INSERT INTO host_devices (id, label, token_hash, scopes_json, created_at)
      VALUES ('d1', 'Pixel', 'token-hash', '["read"]', '${now}');
      INSERT INTO notes (id, kind, title, body_markdown, created_at, updated_at)
      VALUES ('n1', 'note', 'Spec', 'body', '${now}', '${now}');
      INSERT INTO issues (id, title, created_at, updated_at)
      VALUES ('i1', 'Keys', '${now}', '${now}');
      PRAGMA user_version = 33;
    `);

    initializeDatabase(database);

    const fresh = new DatabaseSync(":memory:");
    initializeDatabase(fresh);
    expect(tableShape(database, "host_devices")).toEqual(
      tableShape(fresh, "host_devices"),
    );
    expect(
      database
        .prepare("SELECT id, label, token_hash, public_key FROM host_devices")
        .all(),
    ).toEqual([
      { id: "d1", label: "Pixel", token_hash: "token-hash", public_key: null },
    ]);
    expect(database.prepare("SELECT title FROM notes").all()).toEqual([
      { title: "Spec" },
    ]);
    expect(database.prepare("SELECT title FROM issues").all()).toEqual([
      { title: "Keys" },
    ]);
  });

  it("adds device push columns from version 34 and keeps paired devices", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec(`
      ALTER TABLE host_devices DROP COLUMN approved_at;
      ALTER TABLE host_devices DROP COLUMN push_platform;
      ALTER TABLE host_devices DROP COLUMN push_handle;
      ALTER TABLE host_devices DROP COLUMN push_updated_at;
    `);
    const now = "2026-11-01T00:00:00.000Z";
    database.exec(`
      INSERT INTO host_devices
        (id, label, token_hash, public_key, scopes_json, created_at)
      VALUES ('d1', 'iPhone', 'public-key:pk', 'pk', '["read"]', '${now}');
      INSERT INTO notes (id, kind, title, body_markdown, created_at, updated_at)
      VALUES ('n1', 'note', 'Spec', 'body', '${now}', '${now}');
      INSERT INTO issues (id, title, created_at, updated_at)
      VALUES ('i1', 'Push', '${now}', '${now}');
      PRAGMA user_version = 34;
    `);

    initializeDatabase(database);

    const fresh = new DatabaseSync(":memory:");
    initializeDatabase(fresh);
    expect(tableShape(database, "host_devices")).toEqual(
      tableShape(fresh, "host_devices"),
    );
    expect(
      database
        .prepare("SELECT id, label, public_key, push_handle FROM host_devices")
        .all(),
    ).toEqual([
      { id: "d1", label: "iPhone", public_key: "pk", push_handle: null },
    ]);
    expect(database.prepare("SELECT title FROM notes").all()).toEqual([
      { title: "Spec" },
    ]);
    expect(database.prepare("SELECT title FROM issues").all()).toEqual([
      { title: "Push" },
    ]);
  });

  it("adds provider model overrides from version 35 and keeps provider data", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    const now = "2026-11-03T00:00:00.000Z";
    database.exec(`
      DROP TABLE provider_model_overrides;
      INSERT INTO provider_configs (id, name, base_url, created_at, updated_at)
      VALUES ('xiaomi-token-plan-cn', 'Xiaomi', 'https://example.invalid', '${now}', '${now}');
      INSERT INTO provider_models
        (provider_id, model_id, name, api, enabled, source, created_at, updated_at)
      VALUES ('xiaomi-token-plan-cn', 'mimo', 'MiMo', 'openai-completions', 0, 'api', '${now}', '${now}');
      INSERT INTO notes (id, kind, title, body_markdown, created_at, updated_at)
      VALUES ('n1', 'note', 'Spec', 'body', '${now}', '${now}');
      INSERT INTO issues (id, title, created_at, updated_at)
      VALUES ('i1', 'Params', '${now}', '${now}');
      PRAGMA user_version = 35;
    `);

    initializeDatabase(database);

    const fresh = new DatabaseSync(":memory:");
    initializeDatabase(fresh);
    expect(tableShape(database, "provider_model_overrides")).toEqual(
      tableShape(fresh, "provider_model_overrides"),
    );
    expect(
      database.prepare("SELECT model_id, enabled FROM provider_models").all(),
    ).toEqual([{ model_id: "mimo", enabled: 0 }]);
    expect(database.prepare("SELECT title FROM notes").all()).toEqual([
      { title: "Spec" },
    ]);
    expect(database.prepare("SELECT title FROM issues").all()).toEqual([
      { title: "Params" },
    ]);
  });

  it("approves existing devices and keeps pending pairings from version 36", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec(`
      ALTER TABLE host_devices DROP COLUMN approved_at;
    `);
    const now = "2026-11-03T00:00:00.000Z";
    const later = "2026-11-03T00:30:00.000Z";
    database.exec(`
      INSERT INTO host_devices
        (id, label, token_hash, public_key, scopes_json, created_at)
      VALUES ('d1', 'iPhone', 'public-key:pk', 'pk', '["read"]', '${now}');
      INSERT INTO host_pairings
        (id, label, code_hash, scopes_json, created_at, expires_at)
      VALUES ('p1', 'Browser', 'hash', '["read"]', '${now}', '${later}');
      INSERT INTO notes (id, kind, title, body_markdown, created_at, updated_at)
      VALUES ('n1', 'note', 'Spec', 'body', '${now}', '${now}');
      INSERT INTO issues (id, title, created_at, updated_at)
      VALUES ('i1', 'Approval', '${now}', '${now}');
      PRAGMA user_version = 36;
    `);

    initializeDatabase(database);

    const fresh = new DatabaseSync(":memory:");
    initializeDatabase(fresh);
    for (const table of ["host_devices", "host_pairings"]) {
      expect(tableShape(database, table)).toEqual(tableShape(fresh, table));
    }
    expect(
      database.prepare("SELECT id, approved_at FROM host_devices").all(),
    ).toEqual([{ id: "d1", approved_at: now }]);
    expect(database.prepare("SELECT id FROM host_pairings").all()).toEqual([
      { id: "p1" },
    ]);
    expect(database.prepare("SELECT title FROM notes").all()).toEqual([
      { title: "Spec" },
    ]);
    expect(database.prepare("SELECT title FROM issues").all()).toEqual([
      { title: "Approval" },
    ]);
  });

  it("keeps issue views and allows derived grouping from version 37", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    const now = "2026-11-04T00:00:00.000Z";
    database.exec(`
      DROP TABLE issue_views;
      CREATE TABLE issue_views (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        icon TEXT,
        group_by TEXT NOT NULL CHECK (group_by IN ('status', 'priority')),
        layout TEXT NOT NULL CHECK (layout IN ('board', 'list')),
        filters_json TEXT NOT NULL DEFAULT '[]',
        revision INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO issue_views
        (id, title, group_by, layout, filters_json, revision, created_at, updated_at)
      VALUES ('v1', 'Mine', 'priority', 'list', '[{"field":"priority","op":"eq","value":"high"}]', 4, '${now}', '${now}');
      INSERT INTO notes (id, kind, title, body_markdown, created_at, updated_at)
      VALUES ('n1', 'note', 'Spec', 'body', '${now}', '${now}');
      INSERT INTO issues (id, title, created_at, updated_at)
      VALUES ('i1', 'Grouping', '${now}', '${now}');
      PRAGMA user_version = 37;
    `);

    initializeDatabase(database);

    const fresh = new DatabaseSync(":memory:");
    initializeDatabase(fresh);
    expect(tableShape(database, "issue_views")).toEqual(
      tableShape(fresh, "issue_views"),
    );
    expect(
      database
        .prepare(
          "SELECT id, title, group_by, layout, filters_json, display_json, revision FROM issue_views",
        )
        .all(),
    ).toEqual([
      {
        id: "v1",
        title: "Mine",
        group_by: "priority",
        layout: "list",
        filters_json: '[{"field":"priority","op":"eq","value":"high"}]',
        display_json: null,
        revision: 4,
      },
    ]);
    database.exec("UPDATE issue_views SET group_by = 'label' WHERE id = 'v1'");
    expect(database.prepare("SELECT title FROM notes").all()).toEqual([
      { title: "Spec" },
    ]);
    expect(database.prepare("SELECT title FROM issues").all()).toEqual([
      { title: "Grouping" },
    ]);
  });

  it("keeps an up-to-date database that carries a stale version marker", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec("CREATE TABLE legacy_sentinel (id TEXT)");
    database.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION - 1}`);

    initializeDatabase(database);

    const sentinel = database
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'legacy_sentinel'",
      )
      .get();
    const version = database.prepare("PRAGMA user_version").get();
    expect(sentinel).toEqual({ name: "legacy_sentinel" });
    expect(version).toEqual({ user_version: CURRENT_SCHEMA_VERSION });
  });

  it("refuses a database written by a newer schema version", () => {
    const database = new DatabaseSync(":memory:");
    database.exec(`
      CREATE TABLE workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        root_paths TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_opened_at TEXT NOT NULL,
        sort_order REAL NOT NULL DEFAULT 0
      );
    `);
    database.exec(`PRAGMA application_id = ${COCURDEX_APPLICATION_ID}`);
    database.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION + 1}`);

    expect(() => initializeDatabase(database)).toThrow(
      UnsupportedDatabaseVersionError,
    );
  });

  it("adds permission_mode onto an existing sessions table", () => {
    const database = new DatabaseSync(":memory:");
    database.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        title TEXT NOT NULL,
        agent_type TEXT NOT NULL,
        session_kind TEXT NOT NULL DEFAULT 'main',
        status TEXT NOT NULL,
        write_mode TEXT NOT NULL,
        session_mode_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    initializeDatabase(database);

    const columns = database.prepare("PRAGMA table_info(sessions)").all() as {
      name?: string;
    }[];
    expect(columns.map((column) => column.name)).toContain("permission_mode");
  });

  it("adds agent_role_id onto an existing sessions table", () => {
    const database = new DatabaseSync(":memory:");
    database.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        title TEXT NOT NULL,
        agent_type TEXT NOT NULL,
        session_kind TEXT NOT NULL DEFAULT 'main',
        status TEXT NOT NULL,
        write_mode TEXT NOT NULL,
        session_mode_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    initializeDatabase(database);

    const columns = database.prepare("PRAGMA table_info(sessions)").all() as {
      name?: string;
    }[];
    expect(columns.map((column) => column.name)).toContain("agent_role_id");
  });

  it("adds subagent_json onto an existing tool_calls table", () => {
    const database = new DatabaseSync(":memory:");
    database.exec(`
      CREATE TABLE tool_calls (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL,
        content_json TEXT NOT NULL,
        locations_json TEXT NOT NULL,
        started_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    initializeDatabase(database);

    const columns = database.prepare("PRAGMA table_info(tool_calls)").all() as {
      name?: string;
    }[];
    expect(columns.map((column) => column.name)).toContain("subagent_json");
  });

  it("adds worktree_path onto an existing sessions table", () => {
    const database = new DatabaseSync(":memory:");
    database.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        title TEXT NOT NULL,
        agent_type TEXT NOT NULL,
        session_kind TEXT NOT NULL DEFAULT 'main',
        status TEXT NOT NULL,
        write_mode TEXT NOT NULL,
        session_mode_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    initializeDatabase(database);

    const columns = database.prepare("PRAGMA table_info(sessions)").all() as {
      name?: string;
    }[];
    expect(columns.map((column) => column.name)).toContain("worktree_path");
  });

  it("adds sort_order onto an existing workspaces table", () => {
    const database = new DatabaseSync(":memory:");
    database.exec(`
      CREATE TABLE workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        root_path TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_opened_at TEXT NOT NULL
      );
    `);
    database
      .prepare(
        `INSERT INTO workspaces (
           id, name, root_path, created_at, updated_at, last_opened_at
         ) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "later",
        "later",
        "/tmp/later",
        "2026-04-20T10:00:00.000Z",
        "2026-04-20T10:00:00.000Z",
        "2026-04-20T10:00:00.000Z",
      );
    database
      .prepare(
        `INSERT INTO workspaces (
           id, name, root_path, created_at, updated_at, last_opened_at
         ) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "earlier",
        "earlier",
        "/tmp/earlier",
        "2026-04-20T09:00:00.000Z",
        "2026-04-20T09:00:00.000Z",
        "2026-04-20T09:00:00.000Z",
      );

    initializeDatabase(database);

    const rows = database
      .prepare("SELECT id, sort_order FROM workspaces ORDER BY sort_order ASC")
      .all() as { id?: string; sort_order?: number }[];
    expect(rows).toEqual([
      { id: "earlier", sort_order: 1000 },
      { id: "later", sort_order: 2000 },
    ]);
  });

  it("adds actions_json while keeping worktree scripts from version 10", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    database.exec(`
      ALTER TABLE workspace_worktree_environments DROP COLUMN actions_json;
      INSERT INTO workspaces (
        id, name, root_paths, created_at, updated_at, last_opened_at
      ) VALUES (
        'workspace-1', 'repo', '["/tmp/repo"]', '2026-09-01T00:00:00.000Z',
        '2026-09-01T00:00:00.000Z', '2026-09-01T00:00:00.000Z'
      );
      INSERT INTO workspace_worktree_environments (
        workspace_id, setup_script, cleanup_script, updated_at
      ) VALUES (
        'workspace-1', 'pnpm install', 'rm -rf .turbo',
        '2026-09-01T00:00:00.000Z'
      );
      PRAGMA user_version = 10;
    `);

    initializeDatabase(database);

    expect(
      database
        .prepare(
          "SELECT workspace_id, setup_script, cleanup_script, actions_json FROM workspace_worktree_environments",
        )
        .all()
        .map((row) => ({ ...row })),
    ).toEqual([
      {
        workspace_id: "workspace-1",
        setup_script: "pnpm install",
        cleanup_script: "rm -rf .turbo",
        actions_json: "[]",
      },
    ]);
    expect(
      database
        .prepare("SELECT id FROM workspaces")
        .all()
        .map((row) => row.id),
    ).toEqual(["workspace-1"]);
  });

  it("rebuilds pagination indexes with tie-breaker columns from version 57 and keeps user data", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    const now = "2026-12-02T00:00:00.000Z";
    database.exec(`
      DROP INDEX idx_push_outbox_next_attempt;
      CREATE INDEX idx_push_outbox_next_attempt ON push_outbox(next_attempt_at);
      DROP INDEX idx_routine_runs_routine_started;
      CREATE INDEX idx_routine_runs_routine_started ON routine_runs(routine_id, started_at);
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Shop', '[]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Fix checkout', 'pi', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO notes (id, workspace_id, kind, title, body_markdown, created_at, updated_at)
      VALUES ('n1', 'w1', 'note', 'Spec', 'body', '${now}', '${now}');
      INSERT INTO issues (id, title, workspace_id, created_at, updated_at)
      VALUES ('i1', 'Bug', 'w1', '${now}', '${now}');
      INSERT INTO push_outbox (id, target_handle, plaintext, collapse_id, expires_at, attempts, next_attempt_at, created_at)
      VALUES ('o1', 'h1', 'payload', 'c1', 9999999999, 0, '${now}', '${now}');
      PRAGMA user_version = 57;
    `);

    initializeDatabase(database);

    const outboxPlan = database
      .prepare(
        "EXPLAIN QUERY PLAN SELECT * FROM push_outbox WHERE next_attempt_at <= ? ORDER BY next_attempt_at, created_at LIMIT +?",
      )
      .all(now, 10) as Array<{ detail: string }>;
    expect(outboxPlan.map((row) => row.detail).join("\n")).not.toContain(
      "USE TEMP B-TREE",
    );
    const routinePlan = database
      .prepare(
        "EXPLAIN QUERY PLAN SELECT * FROM routine_runs WHERE routine_id = ? ORDER BY started_at DESC, id DESC LIMIT +?",
      )
      .all("r1", 10) as Array<{ detail: string }>;
    expect(routinePlan.map((row) => row.detail).join("\n")).not.toContain(
      "USE TEMP B-TREE",
    );
    expect(database.prepare("SELECT id FROM workspaces").all()).toEqual([
      { id: "w1" },
    ]);
    expect(database.prepare("SELECT id FROM sessions").all()).toEqual([
      { id: "s1" },
    ]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
    expect(database.prepare("SELECT title FROM notes").all()).toEqual([
      { title: "Spec" },
    ]);
    expect(database.prepare("SELECT title FROM issues").all()).toEqual([
      { title: "Bug" },
    ]);
    expect(database.prepare("SELECT id FROM push_outbox").all()).toEqual([
      { id: "o1" },
    ]);
  });

  it("migrates v58 to v59 adding personal_agents tool_profile and allowed_skills_json while preserving existing rows", () => {
    const database = new DatabaseSync(":memory:");

    initializeDatabase(database);
    const now = "2026-12-02T00:00:00.000Z";
    database.exec(`
      CREATE TABLE personal_agents_v58 (
        id TEXT PRIMARY KEY,
        role_id TEXT NOT NULL UNIQUE,
        home_session_id TEXT NOT NULL UNIQUE,
        soul TEXT,
        user_address TEXT,
        is_default INTEGER NOT NULL DEFAULT 0,
        pinned_at TEXT,
        muted_at TEXT,
        sort_order REAL NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      DROP TABLE personal_agents;
      ALTER TABLE personal_agents_v58 RENAME TO personal_agents;
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('personal', 'Personal', '[]', '${now}', '${now}', '${now}');
      INSERT INTO agent_roles (id, name, agent_id, created_at, updated_at)
      VALUES ('role-1', 'Nova', 'pi', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, session_kind, agent_role_id, created_at, updated_at)
      VALUES ('s-home', 'personal', 'Nova', 'pi', 'idle', 'read-only', 'personal', 'role-1', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's-home', 'user', 'hello', '[]', '${now}');
      INSERT INTO notes (id, workspace_id, kind, title, body_markdown, created_at, updated_at)
      VALUES ('n1', 'personal', 'note', 'Brief', 'body', '${now}', '${now}');
      INSERT INTO issues (id, title, workspace_id, created_at, updated_at)
      VALUES ('i1', 'Follow up', 'personal', '${now}', '${now}');
      INSERT INTO personal_agents (id, role_id, home_session_id, soul, user_address, is_default, sort_order, created_at, updated_at)
      VALUES ('p1', 'role-1', 's-home', 'be concise', 'Alex', 1, 0, '${now}', '${now}');
      PRAGMA user_version = 58;
    `);

    initializeDatabase(database);

    expect(
      database
        .prepare(
          "SELECT id, tool_profile, allowed_skills_json, user_address FROM personal_agents WHERE id = 'p1'",
        )
        .get(),
    ).toEqual({
      id: "p1",
      tool_profile: "full",
      allowed_skills_json: null,
      user_address: "Alex",
    });
    expect(database.prepare("SELECT id FROM workspaces").all()).toEqual([
      { id: "personal" },
    ]);
    expect(database.prepare("SELECT id FROM sessions").all()).toEqual([
      { id: "s-home" },
    ]);
    expect(database.prepare("SELECT content FROM messages").all()).toEqual([
      { content: "hello" },
    ]);
    expect(database.prepare("SELECT title FROM notes").all()).toEqual([
      { title: "Brief" },
    ]);
    expect(database.prepare("SELECT title FROM issues").all()).toEqual([
      { title: "Follow up" },
    ]);
  });

  it("migrates v59 to v60 adding goals and background work while existing assistants keep acting as they did", () => {
    const database = new DatabaseSync(":memory:");
    initializeDatabase(database);
    const now = "2026-12-30T00:00:00.000Z";
    database.exec(`
      DROP TABLE assistant_goals;
      DROP TABLE assistant_events;
      DROP TABLE assistant_waits;
      DROP TABLE assistant_counters;
      ALTER TABLE delegations DROP COLUMN relay_of;
      ALTER TABLE delegations DROP COLUMN agent_pinned;
      DROP TABLE application_actions;
      DROP TABLE application_grants;
      ALTER TABLE follow_ups DROP COLUMN goal_issue_id;
      DROP TABLE assistant_batches;
      ALTER TABLE personal_agents DROP COLUMN autonomy;
      ALTER TABLE personal_agents DROP COLUMN background;
      ALTER TABLE delegations DROP COLUMN goal_issue_id;
      ALTER TABLE agent_requests DROP COLUMN options_json;
      ALTER TABLE agent_requests DROP COLUMN background;
      DROP TABLE work_reports;
      CREATE TABLE work_reports (
        session_id TEXT PRIMARY KEY,
        run_id TEXT,
        report_json TEXT,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Shop', '[]', '${now}', '${now}', '${now}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Fix checkout', 'pi', 'idle', 'read-only', '${now}', '${now}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${now}');
      INSERT INTO notes (id, workspace_id, kind, title, body_markdown, created_at, updated_at)
      VALUES ('n1', 'w1', 'note', 'Spec', 'body', '${now}', '${now}');
      INSERT INTO issues (id, title, workspace_id, created_at, updated_at)
      VALUES ('i1', 'Bug', 'w1', '${now}', '${now}');
      INSERT INTO work_reports (session_id, run_id, report_json, updated_at)
      VALUES ('s1', 'r1', '{"status":"ready","summary":"Fixed"}', '${now}');
      INSERT INTO agent_roles (id, name, agent_id, created_at, updated_at)
      VALUES ('r1', 'Coach', 'pi', '${now}', '${now}');
      INSERT INTO personal_agents (id, role_id, home_session_id, tool_profile, created_at, updated_at)
      VALUES ('p1', 'r1', 's1', 'full', '${now}', '${now}');
      INSERT INTO delegations (work_session_id, persona_id, requester_session_id, created_at)
      VALUES ('s1', 'p1', 's1', '${now}');
      INSERT INTO agent_requests (id, session_id, kind, request_key, title, detail, created_at)
      VALUES ('q1', 's1', 'sign-in', 'mcp:linear', 'Sign in', '', '${now}');
      PRAGMA user_version = 59;
    `);

    initializeDatabase(database);

    expect(database.prepare("SELECT * FROM work_reports").all()).toEqual([
      {
        session_id: "s1",
        run_id: "r1",
        report_json: '{"status":"ready","summary":"Fixed"}',
        updated_at: now,
        handed_back_at: null,
        mode: null,
      },
    ]);
    expect(
      createSqlitePersonalAgentRepository(database).getById("p1"),
    ).toMatchObject({
      autonomy: "legacy",
      toolProfile: "full",
      background: true,
      queueLimit: 2,
    });
    expect(
      createSqliteAgentRequestRepository(database).getById("q1"),
    ).toMatchObject({ status: "open", options: [], background: false });
    expect(
      database.prepare("SELECT goal_issue_id FROM delegations").all(),
    ).toEqual([{ goal_issue_id: null }]);
    for (const [table, id] of [
      ["workspaces", "w1"],
      ["sessions", "s1"],
      ["messages", "m1"],
      ["notes", "n1"],
      ["issues", "i1"],
    ]) {
      expect(database.prepare(`SELECT id FROM ${table}`).all()).toEqual([
        { id },
      ]);
    }
  });
});
