import { GoalQueue } from "@cocurdex/daemon/internal/goals/goal-queue";
import { GoalService } from "@cocurdex/daemon/internal/goals/goal-service";
import { createCocurdexDatabase } from "@cocurdex/db";
import {
  DEFAULT_AGENT_RUN_LIMITS,
  DEFAULT_VIEW_ID,
  type DelegatedWorkRecord,
  type GoalHoldReason,
  type IssueRelation,
  ReasonError,
  type StartDelegatedWorkPayload,
} from "@cocurdex/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

const USER = { kind: "user" } as const;
const PERSONA = "coach";
const closes: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closes.splice(0)) await close();
});

function setUp() {
  const database = createCocurdexDatabase(":memory:");
  const world = {
    paused: false,
    personaPaused: false,
    limit: 2,
    runs: 0,
    workspace: "shop" as string | null,
    blockers: new Map<string, IssueRelation>(),
    hosts: [] as { id: string; name: string; status: string }[],
  };
  const running = new Map<string, Partial<DelegatedWorkRecord>[]>();
  const goals = new GoalService({
    repository: database.goals,
    issues: {
      resolve: async (ref) =>
        (await database.issues.loadView({}))?.issues.find(
          (issue) => issue.id === ref || issue.identifier === ref,
        ) ?? null,
      create: ({ title, priority }) =>
        database.issues.createIssue({
          viewId: DEFAULT_VIEW_ID,
          title,
          ...(priority ? { priority } : {}),
        }),
      rename: async () => undefined,
      moveTo: async () => undefined,
      comment: async () => undefined,
      delete: (id) => database.issues.deleteIssue({ id }),
    },
    personaExists: () => true,
    workOf: async (issueId) =>
      (running.get(issueId) ?? []) as DelegatedWorkRecord[],
    openWaits: () => [],
    onClosed: () => undefined,
    announceChanged: () => undefined,
  });
  const start = vi.fn(async (payload: StartDelegatedWorkPayload) => {
    const issueId = payload.goal ?? "";
    running.set(issueId, [{ title: payload.title ?? "", state: "running" }]);
    await goals.progress(issueId, () => ({ phase: "active" }), USER);
  });
  const digest = vi.fn();
  const queue = new GoalQueue({
    goals,
    persona: () => ({
      homeSessionId: "home",
      queuePausedAt: world.personaPaused ? "2027-01-01T00:00:00.000Z" : null,
      queueLimit: world.limit,
    }),
    paused: async () => world.paused,
    activeRuns: () => world.runs,
    limits: async () => DEFAULT_AGENT_RUN_LIMITS,
    relations: async (issueId) => {
      const blocker = world.blockers.get(issueId);
      return blocker ? [blocker] : [];
    },
    onlyWorkspace: async () => world.workspace,
    hosts: async () => world.hosts,
    start,
    digest,
  });
  closes.push(
    () => queue.stop(),
    () => database.close(),
  );
  queue.start();
  const add = (title: string, priority = "none", plan: object = {}) =>
    goals.create({ personaId: PERSONA, title, priority, queue: plan }, USER);
  const finish = async (title: string) => {
    const goal = (await goals.list({ personaId: PERSONA })).find(
      (item) => item.title === title,
    );
    running.set(goal?.issueId ?? "", []);
    await goals.finish(
      { goal: goal?.issueId ?? "", conclusion: "Done", deliverable: true },
      USER,
    );
  };
  const started = () => start.mock.calls.map(([payload]) => payload.title);
  const holds = async () =>
    Object.fromEntries(
      (await goals.list({ personaId: PERSONA }))
        .filter((goal) => goal.phase === "queued")
        .map((goal) => [goal.title, goal.hold?.reason]),
    ) as Record<string, GoalHoldReason>;
  return { world, goals, queue, start, digest, add, finish, started, holds };
}

describe("queued goals", () => {
  it("start by priority and age, never more than the limit at once", async () => {
    const { queue, add, finish, started, holds, digest } = setUp();
    await add("first");
    await add("second");
    await add("third");
    await add("urgent", "urgent");
    await add("low", "low");
    await queue.run();
    expect(started()).toEqual(["urgent", "low"]);
    expect(await holds()).toEqual({
      first: "no-slot",
      second: "no-slot",
      third: "no-slot",
    });

    await finish("urgent");
    await queue.run();
    expect(started()).toEqual(["urgent", "low", "first"]);

    queue.finished(PERSONA, "urgent");
    await queue.run();
    expect(digest).not.toHaveBeenCalled();
    for (const title of ["low", "first"]) await finish(title);
    await queue.run();
    for (const title of ["second", "third"]) await finish(title);
    await queue.run();
    expect(started()).toHaveLength(5);
    expect(digest).toHaveBeenCalledTimes(1);
  });

  it("leave a place free for what the user asks for directly", async () => {
    const { world, queue, add, started, holds } = setUp();
    world.runs = DEFAULT_AGENT_RUN_LIMITS.maxConcurrentRuns - 1;
    await add("queued");
    await queue.run();
    expect(started()).toEqual([]);
    expect(await holds()).toEqual({ queued: "no-slot" });
  });

  it("say what holds them and start once it is gone", async () => {
    const { world, queue, add, started, holds } = setUp();
    const blocked = await add("blocked");
    world.blockers.set(blocked.issueId, {
      kind: "blocks",
      direction: "incoming",
      issue: {
        id: "b",
        identifier: "COC-9",
        title: "Schema",
        status: "todo",
        statusCategory: "unstarted",
      } as IssueRelation["issue"],
    });
    world.hosts = [{ id: "h1", name: "Studio", status: "offline" }];
    await add("remote", "none", { host: "h1", workspace: "shop" });
    world.workspace = null;
    await add("homeless");
    await queue.run();
    expect(await holds()).toEqual({
      blocked: "blocked",
      remote: "host-offline",
      homeless: "no-workspace",
    });

    world.blockers.clear();
    world.workspace = "shop";
    world.limit = 5;
    world.hosts = [{ id: "h1", name: "Studio", status: "connected" }];
    await queue.run();
    expect(started().sort()).toEqual(["blocked", "homeless", "remote"]);
  });

  it("stay put while the queue is paused, for one assistant or all", async () => {
    const { world, queue, add, started, holds } = setUp();
    world.paused = true;
    await add("work");
    await queue.run();
    expect(await holds()).toEqual({ work: "paused" });
    world.paused = false;
    world.personaPaused = true;
    await queue.run();
    expect(started()).toEqual([]);
    world.personaPaused = false;
    await queue.run();
    expect(started()).toEqual(["work"]);
  });

  it("do not retry a start that failed until the user queues it again", async () => {
    const { queue, start, goals, add, holds } = setUp();
    start.mockRejectedValueOnce(
      new ReasonError("delegation.roleNotFound", "No such role"),
    );
    const goal = await add("work");
    await queue.run();
    await queue.run();
    expect(start).toHaveBeenCalledTimes(1);
    expect(await holds()).toEqual({ work: "start-failed" });
    await goals.create(
      { personaId: PERSONA, issue: goal.issueId, queue: {} },
      USER,
    );
    await queue.run();
    expect(start).toHaveBeenCalledTimes(2);
  });
});
