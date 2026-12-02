import type { GitWorktreeInfo, WorkspaceRecord } from "@cocurdex/shared";
import {
  isFormWorkspaceId,
  normalizeWorkspaceRootPath,
  normalizeWorkspaceRootPaths,
  workspacePathsEqual,
} from "@cocurdex/shared";
import { atom, type Getter, type Setter } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { reconcileOpenPdfsWithWorkspaceRootsAtom } from "@/features/pdf-reader/pdf-reader-store";
import { desktopApi, type GitBranchInfo } from "@/lib";
import {
  findMostRecentlyOpenedWorkspace,
  nextWorkspaceSortOrder,
  reorderWorkspacesById,
  sortWorkspacesBySortOrder,
} from "./workspace-order";

function persistWorkspaceOpened(workspace: WorkspaceRecord) {
  void desktopApi.saveWorkspace(workspace).catch((error) => {
    console.error("[workspaces] saveWorkspace failed", error);
  });
}

export { normalizeWorkspaceRootPath, workspacePathsEqual };

function workspaceNameFromPath(rootPath: string): string {
  const normalized = normalizeWorkspaceRootPath(rootPath);
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? normalized;
}

export const workspacesAtom = atom<WorkspaceRecord[]>([]);

export function withoutChatWorkspace(workspaces: WorkspaceRecord[]) {
  return workspaces.filter((workspace) => !isFormWorkspaceId(workspace.id));
}
export const activeWorkspaceIdAtom = atom<string | null>(null);
export const lastSelectedWorkspaceIdAtom = atom<string | null>(null);
export const COLLAPSED_WORKSPACE_IDS_STORAGE_KEY =
  "cocurdex.sidebar.collapsed-workspace-ids";

type CollapsedWorkspaceIdsUpdate = string[] | ((current: string[]) => string[]);

export function normalizeCollapsedWorkspaceIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string" || item.length === 0 || seen.has(item)) {
      continue;
    }
    seen.add(item);
    ids.push(item);
  }
  return ids;
}

const storedCollapsedWorkspaceIdsAtom = atomWithStorage<unknown>(
  COLLAPSED_WORKSPACE_IDS_STORAGE_KEY,
  [],
  undefined,
  { getOnInit: true },
);

export const collapsedWorkspaceIdsAtom = atom(
  (get) => normalizeCollapsedWorkspaceIds(get(storedCollapsedWorkspaceIdsAtom)),
  (get, set, update: CollapsedWorkspaceIdsUpdate) => {
    const current = normalizeCollapsedWorkspaceIds(
      get(storedCollapsedWorkspaceIdsAtom),
    );
    const next = typeof update === "function" ? update(current) : update;
    set(storedCollapsedWorkspaceIdsAtom, normalizeCollapsedWorkspaceIds(next));
  },
);

export const gitBranchesByRootAtom = atom<
  Readonly<Record<string, GitBranchInfo[]>>
>({});
export const draftWorktreePathAtom = atom<string | null>(null);
export const activeWorktreesAtom = atom<GitWorktreeInfo[]>([]);

function dropOpenPdfsOutsideWorkspaces(get: Getter, set: Setter) {
  set(
    reconcileOpenPdfsWithWorkspaceRootsAtom,
    get(workspacesAtom).flatMap((workspace) => workspace.rootPaths),
  );
}

function markWorkspaceOpened(get: Getter, set: Setter, workspaceId: string) {
  const lastOpenedAt = new Date().toISOString();
  const next = get(workspacesAtom).map((item) =>
    item.id === workspaceId ? { ...item, lastOpenedAt } : item,
  );
  set(workspacesAtom, next);
  const opened = next.find((item) => item.id === workspaceId);
  if (opened) {
    persistWorkspaceOpened(opened);
  }
}

function ensureWorkspaceExpanded(
  collapsedIds: string[],
  workspaceId: string,
): string[] {
  return collapsedIds.filter((id) => id !== workspaceId);
}

export const bootstrapWorkspacesAtom = atom(
  null,
  (get, set, workspaces: WorkspaceRecord[]) => {
    const list = sortWorkspacesBySortOrder(withoutChatWorkspace(workspaces));
    const active = findMostRecentlyOpenedWorkspace(list);

    set(workspacesAtom, list);
    set(activeWorkspaceIdAtom, active?.id ?? null);
    set(lastSelectedWorkspaceIdAtom, active?.id ?? null);
    dropOpenPdfsOutsideWorkspaces(get, set);
  },
);

export const selectWorkspaceAtom = atom(
  null,
  (get, set, workspaceId: string) => {
    if (get(activeWorkspaceIdAtom) !== workspaceId) {
      set(draftWorktreePathAtom, null);
    }
    set(activeWorkspaceIdAtom, workspaceId);
    set(lastSelectedWorkspaceIdAtom, workspaceId);

    const workspace = get(workspacesAtom).find((w) => w.id === workspaceId);
    if (workspace) {
      markWorkspaceOpened(get, set, workspace.id);
    }
  },
);

export const addWorkspaceAtom = atom(
  null,
  (get, set, workspace: WorkspaceRecord) => {
    const current = get(workspacesAtom);
    const exists = current.find((w) => w.id === workspace.id);
    if (!exists) {
      set(workspacesAtom, sortWorkspacesBySortOrder([...current, workspace]));
    }
    if (get(activeWorkspaceIdAtom) !== workspace.id) {
      set(draftWorktreePathAtom, null);
    }
    set(activeWorkspaceIdAtom, workspace.id);
    set(lastSelectedWorkspaceIdAtom, workspace.id);

    markWorkspaceOpened(get, set, workspace.id);
  },
);

export type OpenWorkspaceByPathResult = {
  workspace: WorkspaceRecord;
  didSwitchWorkspace: boolean;
  reusedUnderDifferentName: boolean;
};

export const openWorkspaceByPathAtom = atom(
  null,
  (get, set, rootPath: string): OpenWorkspaceByPathResult => {
    const normalized = normalizeWorkspaceRootPath(rootPath);
    const previousId = get(activeWorkspaceIdAtom);
    const workspaces = get(workspacesAtom);
    const existing = workspaces.find((workspace) =>
      workspacePathsEqual(workspace.rootPaths[0], normalized),
    );

    let workspace: WorkspaceRecord;
    if (existing) {
      set(selectWorkspaceAtom, existing.id);
      workspace = existing;
    } else {
      const now = new Date().toISOString();
      workspace = {
        id: crypto.randomUUID(),
        name: workspaceNameFromPath(normalized),
        rootPaths: [normalized],
        createdAt: now,
        updatedAt: now,
        lastOpenedAt: now,
        sortOrder: nextWorkspaceSortOrder(get(workspacesAtom)),
        trustedAt: null,
      };
      set(addWorkspaceAtom, workspace);
    }

    set(
      collapsedWorkspaceIdsAtom,
      ensureWorkspaceExpanded(get(collapsedWorkspaceIdsAtom), workspace.id),
    );

    return {
      workspace,
      didSwitchWorkspace: previousId !== workspace.id,
      reusedUnderDifferentName:
        existing !== undefined &&
        existing.name !== workspaceNameFromPath(normalized),
    };
  },
);

export const reorderWorkspacesAtom = atom(
  null,
  (get, set, payload: { activeId: string; overId: string }) => {
    const result = reorderWorkspacesById(
      get(workspacesAtom),
      payload.activeId,
      payload.overId,
    );
    if (!result) {
      return;
    }
    set(workspacesAtom, result.workspaces);
    persistWorkspaceOpened(result.moved);
  },
);

export const relocateWorkspaceAtom = atom(
  null,
  async (get, set, workspaceId: string, rootPath: string) => {
    const normalized = normalizeWorkspaceRootPath(rootPath);
    const target = get(workspacesAtom).find(
      (workspace) => workspace.id === workspaceId,
    );
    if (!target) {
      return;
    }

    const missingRootPath = target.missingRootPaths?.[0];
    const replaceIndex = missingRootPath
      ? Math.max(
          target.rootPaths.findIndex((candidate) =>
            workspacePathsEqual(candidate, missingRootPath),
          ),
          0,
        )
      : 0;
    const rootPaths = target.rootPaths.map((candidate, index) =>
      index === replaceIndex ? normalized : candidate,
    );
    const saved = await desktopApi.saveWorkspace({
      ...target,
      rootPaths,
      name:
        replaceIndex === 0 ? workspaceNameFromPath(normalized) : target.name,
      updatedAt: new Date().toISOString(),
    });
    set(
      workspacesAtom,
      get(workspacesAtom).map((workspace) =>
        workspace.id === workspaceId ? saved : workspace,
      ),
    );
    dropOpenPdfsOutsideWorkspaces(get, set);
    set(selectWorkspaceAtom, workspaceId);
  },
);

function applyWorkspaceTrust(
  set: Setter,
  trustedAtById: ReadonlyMap<string, string | null>,
) {
  set(workspacesAtom, (current) =>
    current.map((workspace) => {
      const trustedAt = trustedAtById.get(workspace.id);
      return trustedAt === undefined || trustedAt === workspace.trustedAt
        ? workspace
        : { ...workspace, trustedAt };
    }),
  );
}

export const setWorkspaceTrustAtom = atom(
  null,
  async (_get, set, workspaceId: string, trusted: boolean) => {
    const saved = await desktopApi.setWorkspaceTrust(workspaceId, trusted);
    applyWorkspaceTrust(set, new Map([[saved.id, saved.trustedAt ?? null]]));
  },
);

/** Takes the trust another client (the CLI, a phone) gave or revoked. */
export const refreshWorkspaceTrustAtom = atom(null, async (_get, set) => {
  const workspaces = await desktopApi.listWorkspaces();
  applyWorkspaceTrust(
    set,
    new Map(workspaces.map((item) => [item.id, item.trustedAt ?? null])),
  );
});

export const updateWorkspaceAtom = atom(
  null,
  async (
    get,
    set,
    workspaceId: string,
    update: { name?: string; rootPaths?: string[] },
  ) => {
    const target = get(workspacesAtom).find(
      (workspace) => workspace.id === workspaceId,
    );
    if (!target) {
      return;
    }

    const rootPaths = update.rootPaths
      ? normalizeWorkspaceRootPaths(update.rootPaths)
      : target.rootPaths;
    if (rootPaths.length === 0) {
      return;
    }

    const saved = await desktopApi.saveWorkspace({
      ...target,
      name: update.name?.trim() || target.name,
      rootPaths,
      updatedAt: new Date().toISOString(),
    });
    set(
      workspacesAtom,
      get(workspacesAtom).map((workspace) =>
        workspace.id === workspaceId ? saved : workspace,
      ),
    );
    dropOpenPdfsOutsideWorkspaces(get, set);
  },
);

export const removeWorkspaceAtom = atom(
  null,
  (get, set, workspaceId: string) => {
    const current = get(workspacesAtom);
    const next = current.filter((w) => w.id !== workspaceId);
    set(workspacesAtom, next);
    dropOpenPdfsOutsideWorkspaces(get, set);
    if (get(activeWorkspaceIdAtom) === workspaceId) {
      set(activeWorkspaceIdAtom, next[0]?.id ?? null);
    }
    if (get(lastSelectedWorkspaceIdAtom) === workspaceId) {
      set(lastSelectedWorkspaceIdAtom, next[0]?.id ?? null);
    }
    set(
      collapsedWorkspaceIdsAtom,
      get(collapsedWorkspaceIdsAtom).filter((id) => id !== workspaceId),
    );
  },
);
