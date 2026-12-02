/** Workspaces the user trusts to run agents with the permission mode they chose. */
export interface WorkspaceTrustRepository {
  trustedAt(workspaceId: string): string | null;
  list(): ReadonlyMap<string, string>;
  trust(workspaceId: string, now: string): void;
  revoke(workspaceId: string): void;
}
