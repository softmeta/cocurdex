import type { IssuePlace } from "@windilo/client-runtime";
import { EMPTY_ISSUE_FILTERS } from "@windilo/mobile/internal/issues/issue-filters";
import { issueSections } from "@windilo/mobile/internal/issues/issue-sections";
import type { IssueFieldOption, IssueRecord } from "@windilo/shared";
import { describe, expect, it } from "vitest";

const now = "2026-10-25T00:00:00.000Z";

const statuses: IssueFieldOption[] = [
  { id: "backlog", title: "Backlog", category: "backlog" },
  { id: "todo", title: "Todo", category: "unstarted" },
  { id: "doing", title: "Doing", category: "started" },
  { id: "review", title: "Review", category: "started" },
  { id: "done", title: "Done", category: "completed" },
];

function issue(
  number: number,
  status: string,
  extra: Partial<IssueRecord> = {},
): IssueRecord {
  return {
    id: `issue-${number}`,
    number,
    identifier: `WND-${number}`,
    columnId: status,
    columnIds: [status],
    viewId: "view",
    title: `Issue ${number}`,
    description: null,
    color: null,
    status,
    statusCategory: null,
    priority: "none",
    workspaceId: "shop",
    parentId: null,
    labelIds: [],
    sessionIds: [],
    completedAt: null,
    sortOrder: number,
    revision: 1,
    createdAt: now,
    updatedAt: now,
    ...extra,
  };
}

describe("issueSections", () => {
  const issues = [
    issue(1, "done"),
    issue(2, "todo"),
    issue(3, "review", { title: "Round totals to cents" }),
    issue(4, "doing", { sortOrder: 9 }),
    issue(5, "doing", { sortOrder: 1 }),
    issue(6, "todo", { workspaceId: "docs" }),
  ];
  const inShop: IssuePlace = { kind: "workspace", workspaceId: "shop" };
  const all: IssuePlace = { kind: "all" };

  it("puts work in progress first and drops empty statuses", () => {
    const sections = issueSections(
      issues,
      statuses,
      EMPTY_ISSUE_FILTERS,
      inShop,
      "",
      () => null,
    );

    expect(
      sections.map((section) => [
        section.status.id,
        section.issues.map((entry) => entry.identifier),
      ]),
    ).toEqual([
      ["doing", ["WND-5", "WND-4"]],
      ["review", ["WND-3"]],
      ["todo", ["WND-2"]],
      ["done", ["WND-1"]],
    ]);
  });

  it("searches titles and identifiers across every workspace", () => {
    expect(
      issueSections(
        issues,
        statuses,
        EMPTY_ISSUE_FILTERS,
        all,
        "cents",
        () => null,
      ).flatMap((section) => section.issues.map((entry) => entry.identifier)),
    ).toEqual(["WND-3"]);
    expect(
      issueSections(
        issues,
        statuses,
        EMPTY_ISSUE_FILTERS,
        all,
        "wnd-6",
        () => null,
      ).flatMap((section) => section.issues.map((entry) => entry.identifier)),
    ).toEqual(["WND-6"]);
  });
});
