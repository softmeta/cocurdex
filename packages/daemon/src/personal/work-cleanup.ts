import type {
  ManagedWorktree,
  WorkCleanupBlocker,
  WorkCleanupItem,
} from "@cocurdex/shared";
import { runGit } from "../workspace-changes/git-run";

export interface WorkCleanupDeps {
  worktrees(): Promise<ManagedWorktree[]>;
  /** The delegated work a session holds; null when it is not an assistant's. */
  workOf(
    sessionId: string,
  ): Promise<{ busy: boolean; takenOver: boolean } | null>;
  git?: (args: string[], options: { cwd: string }) => Promise<string>;
}

async function gitBlockers(
  cwd: string,
  git: NonNullable<WorkCleanupDeps["git"]>,
): Promise<WorkCleanupBlocker[]> {
  try {
    const blockers: WorkCleanupBlocker[] = [];
    if ((await git(["status", "--porcelain"], { cwd })).trim()) {
      blockers.push("uncommitted");
    }
    const head = (await git(["rev-parse", "HEAD"], { cwd })).trim();
    const onRemote = await git(
      ["branch", "--remotes", "--contains", head, "--format=%(refname:short)"],
      { cwd },
    );
    if (!onRemote.trim()) blockers.push("unpushed");
    const main = (
      await git(["rev-parse", "--abbrev-ref", "origin/HEAD"], { cwd })
    ).trim();
    const merged = onRemote
      .split(/\r?\n/)
      .some((branch) => branch.trim() === main);
    if (!merged) blockers.push("unmerged");
    return blockers;
  } catch {
    return ["unknown"];
  }
}

/**
 * Worktrees that assistants' work left behind, with what speaks against removing each. A branch
 * merged by squashing looks unmerged here, which errs on the side of keeping it.
 */
export async function listWorkCleanup(
  deps: WorkCleanupDeps,
): Promise<WorkCleanupItem[]> {
  const items: WorkCleanupItem[] = [];
  for (const worktree of await deps.worktrees()) {
    const works = await Promise.all(
      worktree.sessions.map((session) => deps.workOf(session.id)),
    );
    const own = works.filter((work) => work !== null);
    if (own.length === 0) continue;
    const blockers: WorkCleanupBlocker[] = [
      ...(own.some((work) => work.busy) ? (["in-use"] as const) : []),
      ...(own.some((work) => work.takenOver) ? (["taken-over"] as const) : []),
      ...(own.length < works.length ? (["shared"] as const) : []),
      ...(await gitBlockers(worktree.path, deps.git ?? runGit)),
    ];
    items.push({
      path: worktree.path,
      branch: worktree.branch,
      workspaceId: worktree.workspaceId,
      workspaceName: worktree.workspaceName,
      workspaceRootPath: worktree.workspaceRootPath,
      sessions: worktree.sessions.map(({ id, title }) => ({ id, title })),
      removable: blockers.length === 0,
      blockers,
    });
  }
  return items;
}
