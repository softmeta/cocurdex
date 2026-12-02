import { registerDeckTools } from "@cocurdex/daemon/internal/agent-tools/groups/decks";
import { registerIssueTools } from "@cocurdex/daemon/internal/agent-tools/groups/issues";
import { registerNoteTools } from "@cocurdex/daemon/internal/agent-tools/groups/notes";
import { AgentToolRegistry } from "@cocurdex/daemon/internal/agent-tools/tool-registry";
import { routineRunPolicy } from "@cocurdex/daemon/internal/routines/routine-run-policy";
import type {
  AgentToolCallerContext,
  DeckRecord,
  IssueDetail,
  IssueRecord,
  NoteRecord,
} from "@cocurdex/shared";
import { describe, expect, it, vi } from "vitest";

const personalCaller: AgentToolCallerContext = {
  sessionId: "s-personal",
  sessionKind: "personal",
  workspaceId: "personal",
  teamId: null,
};

const subagentCaller: AgentToolCallerContext = {
  sessionId: "s-sub",
  sessionKind: "subagent",
  workspaceId: "w1",
  teamId: null,
};

describe("native note, issue, and deck agent tools", () => {
  it("exposes deferred note, issue, and deck tools to personal assistants and hides them from subagents", async () => {
    const registry = new AgentToolRegistry();
    const note: NoteRecord = {
      id: "n1",
      parentId: null,
      workspaceId: "personal",
      kind: "note",
      title: "Daily brief",
      icon: null,
      sortOrder: 0,
      revision: 1,
      bodyMarkdown: "# Brief",
      createdAt: "2026-12-02T00:00:00.000Z",
      updatedAt: "2026-12-02T00:00:00.000Z",
    };
    const issue: IssueRecord = {
      id: "i1",
      number: 1,
      identifier: "COC-1",
      columnId: "todo",
      columnIds: ["todo"],
      viewId: "project",
      title: "Investigate timeout",
      description: "Details",
      color: null,
      status: "todo",
      statusCategory: "unstarted",
      priority: "high",
      workspaceId: null,
      parentId: null,
      labelIds: [],
      sessionIds: [],
      completedAt: null,
      sortOrder: 0,
      revision: 1,
      createdAt: "2026-12-02T00:00:00.000Z",
      updatedAt: "2026-12-02T00:00:00.000Z",
    };
    const issueDetail: IssueDetail = {
      issue,
      parent: null,
      children: [],
      relations: [],
      sessions: [],
      events: [],
    };
    const deck: DeckRecord = {
      id: "d1",
      workspaceId: "personal",
      title: "Q4 Review",
      slideCount: 2,
      revision: 1,
      content: {
        version: 1,
        size: { width: 1280, height: 720 },
        theme: "default",
        slides: [],
      },
      createdAt: "2026-12-02T00:00:00.000Z",
      updatedAt: "2026-12-02T00:00:00.000Z",
    };

    registerNoteTools(registry, {
      list: vi.fn(async () => [note]),
      get: vi.fn(async (id) => (id === "n1" ? note : null)),
      create: vi.fn(async () => note),
      update: vi.fn(async () => note),
    });
    registerIssueTools(registry, {
      loadView: vi.fn(async () => ({
        view: {} as never,
        columns: [],
        statusOptions: [],
        priorityOptions: [],
        labels: [],
        issues: [issue],
      })),
      resolveIssue: vi.fn(async (ref) =>
        ref === "COC-1" ? issueDetail : null,
      ),
      create: vi.fn(async () => issue),
      update: vi.fn(async () => issue),
      comment: vi.fn(async () => issueDetail),
    });
    registerDeckTools(registry, {
      list: vi.fn(async () => [deck]),
      get: vi.fn(async (id) => (id === "d1" ? deck : null)),
      create: vi.fn(async () => ({ deck, warnings: [], issues: [] })),
      update: vi.fn(async () => ({ deck, warnings: [], issues: [] })),
    });

    const personalNames = registry
      .catalog(personalCaller)
      .tools.map((tool) => `${tool.group}_${tool.name}`);
    expect(personalNames).toEqual(
      expect.arrayContaining([
        "notes_list",
        "notes_read",
        "notes_create",
        "notes_update",
        "issues_list",
        "issues_read",
        "issues_create",
        "issues_update",
        "issues_comment",
        "decks_list",
        "decks_read",
        "decks_create",
        "decks_update",
      ]),
    );
    expect(registry.catalog(subagentCaller).tools).toEqual([]);

    expect(
      await registry.call(personalCaller, "notes_create", {
        title: "Daily brief",
        bodyMarkdown: "# Brief",
      }),
    ).toMatchObject({ id: "n1", uri: "cocurdex://note/n1" });

    expect(
      await registry.call(personalCaller, "issues_read", { ref: "COC-1" }),
    ).toMatchObject({ uri: "cocurdex://issue/i1" });

    expect(
      await registry.call(personalCaller, "decks_create", {
        title: "Q4 Review",
        markdown: "# Q4 Review",
      }),
    ).toMatchObject({ id: "d1", uri: "cocurdex://deck/d1" });
  });

  it("includes note, issue, deck drafting tools and read-only MCP allowance in read-and-draft routines", () => {
    const policy = routineRunPolicy("read-and-draft");
    expect(policy.allowReadOnlyMcpTools).toBe(true);
    expect(policy.allowedTools).toEqual(
      expect.arrayContaining([
        "tool_search",
        "notes_create",
        "notes_update",
        "issues_create",
        "issues_comment",
        "decks_create",
        "decks_update",
      ]),
    );
    expect(policy.allowedTools).not.toContain("bash");
    expect(policy.allowedTools).not.toContain("write");
    expect(policy.allowedTools).not.toContain("edit");
  });
});
