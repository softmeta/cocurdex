import type { DatabaseSync } from "node:sqlite";
import type { WorkspaceTrustRepository } from "./workspace-trust-repository";

export function createSqliteWorkspaceTrustRepository(
  database: DatabaseSync,
): WorkspaceTrustRepository {
  const get = database.prepare(
    "SELECT trusted_at FROM workspace_trust WHERE workspace_id = ?",
  );
  const all = database.prepare(
    "SELECT workspace_id, trusted_at FROM workspace_trust",
  );
  const insert = database.prepare(`
    INSERT INTO workspace_trust (workspace_id, trusted_at)
    SELECT id, ? FROM workspaces WHERE id = ?
    ON CONFLICT(workspace_id) DO NOTHING
  `);
  const remove = database.prepare(
    "DELETE FROM workspace_trust WHERE workspace_id = ?",
  );
  return {
    trustedAt(workspaceId) {
      const row = get.get(workspaceId);
      return typeof row?.trusted_at === "string" ? row.trusted_at : null;
    },
    list() {
      const trusted = new Map<string, string>();
      for (const row of all.all()) {
        trusted.set(String(row.workspace_id), String(row.trusted_at));
      }
      return trusted;
    },
    trust(workspaceId, now) {
      insert.run(now, workspaceId);
    },
    revoke(workspaceId) {
      remove.run(workspaceId);
    },
  };
}
