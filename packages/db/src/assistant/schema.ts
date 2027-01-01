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
  `;
}
