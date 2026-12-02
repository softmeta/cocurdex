export function createWorkspaceTrustSchemaSql(): string {
  return `
    CREATE TABLE IF NOT EXISTS workspace_trust (
      workspace_id TEXT PRIMARY KEY,
      trusted_at TEXT NOT NULL,
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
    );
  `;
}
