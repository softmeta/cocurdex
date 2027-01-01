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
  `;
}
