export function createDelegationsSchemaSql(): string {
  return `
    CREATE TABLE IF NOT EXISTS delegations (
      work_session_id TEXT PRIMARY KEY,
      persona_id TEXT NOT NULL,
      requester_session_id TEXT NOT NULL,
      team_template_id TEXT,
      created_at TEXT NOT NULL,
      remote_host_id TEXT,
      remote_json TEXT,
      next_step TEXT,
      goal_issue_id TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_delegations_persona
      ON delegations(persona_id, created_at);
  `;
}

export const DELEGATION_REMOTE_COLUMNS = [
  ["remote_host_id", "TEXT"],
  ["remote_json", "TEXT"],
] as const;
