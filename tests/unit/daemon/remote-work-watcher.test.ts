import { RemoteWorkWatcher } from "@cocurdex/daemon/internal/delegation/remote-work-watcher";
import type { DelegationRow } from "@cocurdex/db";
import type { RemoteWorkStatus } from "@cocurdex/shared";
import { describe, expect, it } from "vitest";

function row(sessionId: string, hostId: string): DelegationRow {
  return {
    workSessionId: sessionId,
    personaId: "p1",
    requesterSessionId: "home-1",
    teamTemplateId: null,
    createdAt: "2026-12-02T00:00:00.000Z",
    remote: {
      hostId,
      hostName: "Work Mac",
      workspaceId: "w1",
      workspaceName: "repo",
      title: "Fix bug",
      agentType: "pi",
      agentRoleId: null,
      worktreePath: null,
    },
  };
}

function status(sessionId: string): RemoteWorkStatus {
  return {
    sessionId,
    title: "Fix bug",
    state: "running",
    waitingFor: null,
    userTookOver: false,
    updatedAt: "2026-12-02T00:01:00.000Z",
    latestRun: { id: "r1", status: "running", error: null },
    reply: null,
    report: null,
  };
}

describe("RemoteWorkWatcher", () => {
  it("runs a forced pass when poll({ force: true }) arrives during a non-forced tick and clears statuses on forgetHost", async () => {
    let releaseFirst = () => {};
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const calls: string[][] = [];
    const watcher = new RemoteWorkWatcher({
      rows: () => [row("s1", "h1"), row("s2", "h2")],
      fetch: async (hostId, sessionIds) => {
        calls.push([hostId, ...sessionIds]);
        if (hostId === "h1" && calls.length === 1) {
          await firstGate;
        }
        if (
          hostId === "h2" &&
          calls.filter((c) => c[0] === "h2").length === 1
        ) {
          throw new Error("offline");
        }
        return sessionIds.map(status);
      },
      report: async () => {},
      onChanged: () => {},
      onFailed: () => {},
      now: () => 1_000,
    });

    const first = watcher.poll();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(watcher.isUnreachable("h2")).toBe(true);

    const forced = watcher.poll({ force: true });
    releaseFirst();
    await Promise.all([first, forced]);

    expect(watcher.isUnreachable("h2")).toBe(false);
    expect(watcher.status("s2")?.state).toBe("running");

    watcher.forgetHost("h2");
    expect(watcher.status("s2")).toBeNull();
    expect(watcher.status("s1")?.state).toBe("running");
  });
});
