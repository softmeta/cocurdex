import { WorkRecovery } from "@cocurdex/daemon/internal/delegation/work-recovery";
import { listWorkCleanup } from "@cocurdex/daemon/internal/personal/work-cleanup";
import type { DelegationRow } from "@cocurdex/db";
import {
  type AgentRoleRecord,
  type ManagedWorktree,
  type RunRecord,
  runFailureKind,
  type SessionRecord,
} from "@cocurdex/shared";
import { describe, expect, it } from "vitest";

const QUOTA = "You've hit your usage limit.";

function setUp(options: { acted?: boolean; roles?: string[] } = {}) {
  const roles = ["pi", "codex", "claude-agent", "opencode"].map(
    (agentId) => ({ id: agentId, name: agentId, agentId }) as AgentRoleRecord,
  );
  const session = (agentType: string) =>
    ({
      id: `s-${agentType}`,
      agentType,
      agentRoleId: agentType,
    }) as SessionRecord;
  const row = (agentType: string, fields: Partial<DelegationRow> = {}) =>
    ({
      workSessionId: `s-${agentType}`,
      personaId: "coach",
      teamTemplateId: null,
      remote: null,
      ...fields,
    }) as DelegationRow;
  const rows: DelegationRow[] = [];
  const recovery = new WorkRecovery({
    acted: async () => options.acted === true,
    listRoles: async () => roles,
    relayRoles: () => options.roles ?? ["pi", "codex", "claude-agent"],
    rows: () => rows,
    getSession: async (id) => session(id.replace("s-", "")),
  });
  const plan = (
    agentType: string,
    error: string,
    fields: Partial<DelegationRow> = {},
  ) => {
    const current = row(agentType, fields);
    rows.push(current);
    return recovery.plan(current, session(agentType), {
      id: "r1",
      status: "failed",
      error,
    } as RunRecord);
  };
  return { recovery, rows, plan };
}

describe("a failed turn of delegated work", () => {
  it("is told apart by what it needs", () => {
    expect(runFailureKind(QUOTA)).toBe("quota");
    expect(runFailureKind("401 Invalid API key")).toBe("credential");
    expect(runFailureKind("TypeError: fetch failed")).toBe("transient");
    expect(runFailureKind("529 Overloaded")).toBe("transient");
    expect(runFailureKind("EACCES: permission denied")).toBe("permission");
    expect(runFailureKind("Run timed out after 60 minutes")).toBe("task");
    expect(runFailureKind(null)).toBe("task");
  });

  it("moves through the agents the user allows, at most twice and never back", async () => {
    const { plan, recovery, rows } = setUp({
      roles: ["pi", "codex", "claude-agent", "opencode"],
    });
    expect(await plan("pi", QUOTA)).toMatchObject({ role: { id: "codex" } });
    expect(await plan("codex", QUOTA, { relayOf: "s-pi" })).toMatchObject({
      role: { id: "claude-agent" },
    });
    expect(await plan("claude-agent", QUOTA, { relayOf: "s-codex" })).toBe(
      null,
    );
    expect(rows.map((row) => recovery.relayed(row))).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("stays with an agent the user named, and without permission to switch", async () => {
    expect(await setUp().plan("pi", QUOTA, { agentPinned: true })).toBe(null);
    expect(await setUp({ roles: [] }).plan("pi", QUOTA)).toBe(null);
  });

  it("is tried again only after a dropped connection and before it did anything", async () => {
    const { plan } = setUp();
    expect(await plan("pi", "fetch failed")).toMatchObject({ kind: "retry" });
    expect(await plan("pi", "fetch failed")).toMatchObject({ kind: "retry" });
    expect(await plan("pi", "fetch failed")).toBe(null);
    expect(await setUp({ acted: true }).plan("pi", "fetch failed")).toBe(null);
    expect(await setUp().plan("pi", "The build broke")).toBe(null);
  });
});

describe("worktrees left behind", () => {
  const suggest = async (
    git: Record<string, string>,
    work: { busy: boolean; takenOver: boolean } | null = {
      busy: false,
      takenOver: false,
    },
  ) =>
    listWorkCleanup({
      worktrees: async () => [
        {
          path: "/trees/a",
          branch: "assistant/a",
          sessions: [{ id: "s1", title: "A", archived: true }],
        } as ManagedWorktree,
      ],
      workOf: async () => work,
      git: async ([command]) => {
        const answer = git[command ?? ""];
        if (answer === undefined) throw new Error("git failed");
        return answer;
      },
    });

  it("can go only when nothing in them would be lost", async () => {
    const merged = {
      status: "",
      "rev-parse": "origin/main\n",
      branch: "origin/main\r\norigin/assistant/a\r\n",
    };
    expect(await suggest(merged)).toMatchObject([
      { removable: true, blockers: [] },
    ]);
    expect(
      await suggest({ ...merged, status: "?? notes.txt\n" }),
    ).toMatchObject([{ removable: false, blockers: ["uncommitted"] }]);
    expect(await suggest({ ...merged, branch: "" })).toMatchObject([
      { removable: false, blockers: ["unpushed", "unmerged"] },
    ]);
    expect(await suggest({})).toMatchObject([
      { removable: false, blockers: ["unknown"] },
    ]);
    expect(
      await suggest(merged, { busy: false, takenOver: true }),
    ).toMatchObject([{ removable: false, blockers: ["taken-over"] }]);
    expect(await suggest(merged, null)).toEqual([]);
  });
});
