export function createAssistantSchemaSql(): string {
  return `
    CREATE TABLE IF NOT EXISTS assistant_goals (
      issue_id TEXT PRIMARY KEY,
      persona_id TEXT NOT NULL,
      phase TEXT NOT NULL,
      done_when TEXT NOT NULL DEFAULT '',
      constraints_json TEXT NOT NULL DEFAULT '[]',
      conclusion TEXT,
      checks_json TEXT NOT NULL DEFAULT '[]',
      next_action TEXT,
      waiting_for TEXT,
      acceptance_steps_json TEXT NOT NULL DEFAULT '[]',
      deliverable INTEGER NOT NULL DEFAULT 0,
      plan_json TEXT,
      hold_json TEXT,
      snoozed_until TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      finished_at TEXT,
      FOREIGN KEY (issue_id) REFERENCES issues(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_assistant_goals_persona
      ON assistant_goals(persona_id, phase);

    CREATE TABLE IF NOT EXISTS assistant_events (
      id TEXT PRIMARY KEY,
      persona_id TEXT NOT NULL,
      urgent INTEGER NOT NULL DEFAULT 0,
      content TEXT NOT NULL,
      origin_json TEXT,
      goal_issue_id TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      batch_id TEXT,
      created_at TEXT NOT NULL,
      handled_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_assistant_events_open
      ON assistant_events(status, persona_id, created_at);

    CREATE TABLE IF NOT EXISTS assistant_batches (
      id TEXT PRIMARY KEY,
      persona_id TEXT NOT NULL,
      session_id TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      retry_at TEXT,
      report_json TEXT,
      created_at TEXT NOT NULL,
      finished_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_assistant_batches_open
      ON assistant_batches(persona_id, finished_at);

    CREATE TABLE IF NOT EXISTS application_actions (
      id TEXT PRIMARY KEY,
      persona_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      goal_issue_id TEXT,
      connection_id TEXT NOT NULL,
      connection_revision TEXT NOT NULL,
      application_name TEXT NOT NULL,
      tool TEXT NOT NULL,
      args_hash TEXT NOT NULL,
      args_preview TEXT NOT NULL,
      risk TEXT NOT NULL,
      basis TEXT,
      request_id TEXT,
      state TEXT NOT NULL,
      error TEXT,
      created_at TEXT NOT NULL,
      finished_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_application_actions_call
      ON application_actions(persona_id, connection_id, tool, args_hash);

    CREATE TABLE IF NOT EXISTS application_grants (
      persona_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      tool TEXT NOT NULL,
      goal_issue_id TEXT NOT NULL DEFAULT '',
      rule TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (persona_id, connection_id, tool, goal_issue_id)
    );

    CREATE TABLE IF NOT EXISTS assistant_waits (
      id TEXT PRIMARY KEY,
      persona_id TEXT NOT NULL,
      goal_issue_id TEXT,
      source TEXT NOT NULL,
      target TEXT NOT NULL,
      title TEXT NOT NULL,
      condition TEXT NOT NULL,
      baseline_json TEXT NOT NULL DEFAULT '{}',
      check_id TEXT,
      resume_session_id TEXT,
      note TEXT,
      failures_json TEXT NOT NULL DEFAULT '[]',
      attempt_limit INTEGER NOT NULL,
      deadline_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'waiting',
      result TEXT,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_assistant_waits_status
      ON assistant_waits(status, created_at);

    CREATE TABLE IF NOT EXISTS assistant_counters (
      persona_id TEXT NOT NULL,
      day TEXT NOT NULL,
      metric TEXT NOT NULL,
      value INTEGER NOT NULL,
      PRIMARY KEY (persona_id, day, metric)
    );
  `;
}
