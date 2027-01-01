import { GoalService } from "@cocurdex/daemon/internal/goals/goal-service";
import { createCocurdexDatabase } from "@cocurdex/db";
import {
  DEFAULT_VIEW_ID,
  type DelegatedWorkRecord,
  type IssueStatusCategory,
} from "@cocurdex/shared";
import { afterEach, describe, expect, it } from "vitest";

const USER = { kind: "user" } as const;
const PERSONA = "coach";

const databases: { close(): void }[] = [];

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

function setUp() {
  const database = createCocurdexDatabase(":memory:");
  databases.push(database);
  const work: Partial<DelegatedWorkRecord>[] = [];
  const waits: string[] = [];
  const moves: IssueStatusCategory[] = [];
  const goals = new GoalService({
    repository: database.goals,
    issues: {
      resolve: async (ref) => {
        const view = await database.issues.loadView({});
        return (
          view?.issues.find(
            (issue) => issue.id === ref || issue.identifier === ref,
          ) ?? null
        );
      },
      create: ({ title }) =>
        database.issues.createIssue({ viewId: DEFAULT_VIEW_ID, title }),
      rename: async () => undefined,
      moveTo: async (_issueId, [category]) => {
        if (category) moves.push(category);
      },
      comment: async () => undefined,
      delete: (id) => database.issues.deleteIssue({ id }),
    },
    personaExists: (id) => id === PERSONA,
    workOf: async () => work as DelegatedWorkRecord[],
    openWaits: () => waits,
    onClosed: () => undefined,
    announceChanged: () => undefined,
  });
  const create = (fields: object = {}) =>
    goals.create({ personaId: PERSONA, title: "Fix totals", ...fields }, USER);
  return { goals, create, work, waits, moves, database };
}

describe("goals", () => {
  it("finish only with a result for every check, nothing running, and nothing awaited", async () => {
    const { goals, create, work, waits } = setUp();
    const { issueId } = await create({ checks: [{ text: "Run the tests" }] });
    const finish = (fields: object = {}) =>
      goals.finish({ goal: issueId, conclusion: "Fixed", ...fields }, USER);

    await expect(finish()).rejects.toMatchObject({ reason: "goal.openChecks" });
    await expect(
      finish({ checks: [{ id: "c1", state: "done" }] }),
    ).rejects.toMatchObject({ reason: "goal.checkNeedsResult" });

    const checks = [{ id: "c1", state: "done", result: "12 passed" }];
    work.push({ title: "Fix", state: "running" });
    await expect(finish({ checks })).rejects.toMatchObject({
      reason: "goal.stillRunning",
    });
    work.pop();
    waits.push("Which database?");
    await expect(finish({ checks })).rejects.toMatchObject({
      reason: "goal.stillWaiting",
    });
    waits.pop();
    await expect(finish({ checks })).resolves.toMatchObject({ phase: "done" });
  });

  it("send deliverables and unverified checks to review, and only review can be accepted", async () => {
    const { goals, create } = setUp();
    const code = await create();
    await expect(
      goals.accept({ goal: code.issueId }, USER),
    ).rejects.toMatchObject({ reason: "goal.badPhase" });
    await expect(
      goals.finish(
        { goal: code.issueId, conclusion: "Changed", deliverable: true },
        USER,
      ),
    ).resolves.toMatchObject({ phase: "review" });
    await expect(
      goals.accept({ goal: code.issueId }, USER),
    ).resolves.toMatchObject({ phase: "done" });

    const unverified = await create({ checks: [{ text: "Try on Windows" }] });
    await expect(
      goals.finish(
        {
          goal: unverified.issueId,
          conclusion: "Should work",
          checks: [{ id: "c1", state: "blocked", result: "No Windows here" }],
        },
        USER,
      ),
    ).resolves.toMatchObject({ phase: "review" });
  });

  it("refuse an update based on an older revision or from another assistant", async () => {
    const { goals, create } = setUp();
    const { issueId, revision } = await create();
    await goals.update({ goal: issueId, nextAction: "Ask" }, USER);
    await expect(
      goals.update(
        { goal: issueId, nextAction: "Ship", expectedRevision: revision },
        USER,
      ),
    ).rejects.toMatchObject({ reason: "goal.changed" });
    await expect(
      goals.read({ goal: issueId, personaId: "scout" }),
    ).rejects.toMatchObject({ reason: "goal.otherAssistant" });
  });

  it("follow the issue when the user closes and reopens it", async () => {
    const { goals, create } = setUp();
    const { issueId } = await create();
    goals.onIssueChanged({ id: issueId, statusCategory: "canceled" });
    expect(goals.get(issueId)?.phase).toBe("dropped");
    goals.onIssueChanged({ id: issueId, statusCategory: "started" });
    expect(goals.get(issueId)).toMatchObject({
      phase: "active",
      finishedAt: null,
    });
  });

  it("go away with their issue", async () => {
    const { goals, create, database } = setUp();
    const { issueId } = await create();
    await database.issues.deleteIssue({ id: issueId });
    expect(goals.get(issueId)).toBeNull();
    expect(await goals.list()).toEqual([]);
  });
});
