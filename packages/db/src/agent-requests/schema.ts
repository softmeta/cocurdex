export function createAgentRequestsSchemaSql(): string {
  return `
    CREATE TABLE IF NOT EXISTS agent_requests (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      request_key TEXT NOT NULL,
      title TEXT NOT NULL,
      detail TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      note TEXT,
      created_at TEXT NOT NULL,
      resolved_at TEXT,
      notified_at TEXT,
      options_json TEXT NOT NULL DEFAULT '[]',
      recommended TEXT,
      reason TEXT,
      answer_json TEXT,
      goal_issue_id TEXT,
      expires_at TEXT,
      reminded_at TEXT,
      superseded_by TEXT,
      background INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_requests_open_key
      ON agent_requests(session_id, request_key) WHERE status = 'open';

    CREATE INDEX IF NOT EXISTS idx_agent_requests_status
      ON agent_requests(status, created_at);
  `;
}

/** Columns added so a request can be a decision the user makes. */
export const AGENT_REQUEST_DECISION_COLUMNS: Readonly<Record<string, string>> =
  {
    options_json: "TEXT NOT NULL DEFAULT '[]'",
    recommended: "TEXT",
    reason: "TEXT",
    answer_json: "TEXT",
    goal_issue_id: "TEXT",
    expires_at: "TEXT",
    reminded_at: "TEXT",
    superseded_by: "TEXT",
    background: "INTEGER NOT NULL DEFAULT 0",
  };
