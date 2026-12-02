import path from "node:path";
import { requestDaemon } from "@cocurdex/daemon/client";
import {
  normalizeWorkspaceRootPath,
  workspacePathsEqual,
} from "@cocurdex/shared";
import { withDaemon } from "./daemon-command";

export async function resolveWorkspaceId(workspaceValue: string) {
  const workspaces = await withDaemon(() => requestDaemon("workspace.list"));
  const byId = workspaces.find((item) => item.id === workspaceValue);
  if (byId) return byId.id;
  const resolvedPath = normalizeWorkspaceRootPath(path.resolve(workspaceValue));
  const byPath = workspaces.find((item) =>
    item.rootPaths.some((root) => workspacePathsEqual(root, resolvedPath)),
  );
  if (!byPath) {
    throw new Error(`Workspace not found: ${workspaceValue}`);
  }
  return byPath.id;
}
