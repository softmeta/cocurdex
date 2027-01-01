import type { WorkspaceRecord } from "@windilo/shared";

export interface WorkspaceRepository {
  list(): Promise<WorkspaceRecord[]>;
  upsert(workspace: WorkspaceRecord): Promise<void>;
  delete(workspaceId: string): Promise<void>;
}
