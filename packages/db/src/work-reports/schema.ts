export function createWorkReportsSchemaSql(): string {
  return `
    CREATE TABLE IF NOT EXISTS work_reports (
      session_id TEXT PRIMARY KEY,
      run_id TEXT,
      report_json TEXT,
      updated_at TEXT NOT NULL,
      handed_back_at TEXT,
      mode TEXT,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );
  `;
}
