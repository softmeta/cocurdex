export const WORK_CLEANUP_BLOCKERS = [
  "in-use",
  "taken-over",
  "shared",
  "uncommitted",
  "unpushed",
  "unmerged",
  "unknown",
] as const;

/** Why a worktree should stay. */
export type WorkCleanupBlocker = (typeof WORK_CLEANUP_BLOCKERS)[number];

/** A worktree an assistant's work left behind. It is only ever suggested, never removed by itself. */
export interface WorkCleanupItem {
  path: string;
  branch: string | null;
  workspaceId: string;
  workspaceName: string;
  workspaceRootPath: string;
  sessions: { id: string; title: string }[];
  /** Nothing would be lost by removing it. */
  removable: boolean;
  blockers: WorkCleanupBlocker[];
}
