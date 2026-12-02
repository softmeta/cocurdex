import {
  type RequestClientOptions,
  requestDaemon,
} from "@cocurdex/daemon/client";

/** Trusts every workspace the daemon knows, as the user does before running agents in a new folder. */
export async function trustWorkspaces(options: RequestClientOptions) {
  for (const workspace of await requestDaemon("workspace.list", options)) {
    if (workspace.trustedAt) continue;
    await requestDaemon(
      "workspace.setTrust",
      { workspaceId: workspace.id, trusted: true },
      options,
    );
  }
}
