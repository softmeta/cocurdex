import {
  createGitHubPullRequests,
  PullRequestAccessError,
  summarizeChecks,
} from "@cocurdex/daemon/internal/waits/pull-requests";
import {
  WaitService,
  type WaitServiceDeps,
} from "@cocurdex/daemon/internal/waits/wait-service";
import { createCocurdexDatabase } from "@cocurdex/db";
import type { CreateWaitPayload, PullRequestState } from "@cocurdex/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

const closes: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closes.splice(0)) await close();
});

const START = Date.parse("2027-01-01T00:00:00.000Z");
const MINUTE = 60_000;

function pull(fields: Partial<PullRequestState> = {}): PullRequestState {
  return {
    state: "open",
    headSha: "aaaaaaaa1",
    checks: "pending",
    failedChecks: [],
    latestReview: null,
    ...fields,
  };
}

function setUp() {
  const database = createCocurdexDatabase(":memory:");
  const world = { now: START, pull: pull(), busy: true, denied: false };
  const read = vi.fn(async () => {
    if (world.denied) throw new PullRequestAccessError("no access");
    return world.pull;
  });
  const deps = {
    repository: database.waits,
    providers: [
      {
        id: "github",
        parse: createGitHubPullRequests().parse,
        read,
      },
    ],
    token: async () => null,
    session: async () => ({
      title: "Fix login",
      busy: world.busy,
      outcome: "completed",
    }),
    issue: async () => null,
    goal: async (_persona: string, goal: string) => goal,
    onWaiting: vi.fn(async () => {}),
    onEnded: vi.fn<WaitServiceDeps["onEnded"]>(async () => {}),
    resume: vi.fn<WaitServiceDeps["resume"]>(async () => true),
    wake: vi.fn<WaitServiceDeps["wake"]>(async () => {}),
    requestSignIn: vi.fn<WaitServiceDeps["requestSignIn"]>(async () => {}),
    announceChanged: () => {},
    now: () => new Date(world.now),
  } satisfies WaitServiceDeps;
  const open = () => {
    const service = new WaitService(deps);
    closes.unshift(() => service.stop());
    service.start();
    return service;
  };
  closes.push(() => database.close());
  const service = open();
  const create = (fields: Partial<CreateWaitPayload> = {}) =>
    service.create({
      personaId: "coach",
      source: "pull_request",
      target: "https://github.com/acme/shop/pull/12",
      condition: "checks_finished",
      ...fields,
    });
  const later = async (minutes: number, on = service) => {
    world.now += minutes * MINUTE;
    await on.check();
  };
  return { world, deps, read, service, open, create, later };
}

describe("waiting for a pull request", () => {
  it("wakes the assistant once when the checks pass, also after a restart", async () => {
    const { world, deps, service, open, create, later } = setUp();
    await create();
    await later(1);
    expect(deps.wake).not.toHaveBeenCalled();
    await service.stop();

    world.pull = pull({ checks: "passed" });
    const restarted = open();
    await later(1, restarted);
    await later(1, restarted);
    expect(deps.wake).toHaveBeenCalledTimes(1);
    expect(deps.onEnded.mock.calls[0]?.[1]).toMatchObject({ kind: "success" });
  });

  it("does not take missing or skipped checks for a pass", async () => {
    const { world, deps, create, later } = setUp();
    world.pull = pull({ checks: "none" });
    await create();
    await later(1);
    expect(deps.onEnded).not.toHaveBeenCalled();
    await later(11);
    expect(deps.onEnded.mock.calls[0]?.[1]).toMatchObject({
      kind: "inconclusive",
    });

    world.pull = pull({ checks: "skipped" });
    await create({ target: "acme/shop#13" });
    await later(1);
    expect(deps.onEnded.mock.calls[1]?.[1]).toMatchObject({
      kind: "inconclusive",
    });
  });

  it("sends each failed commit back once and wakes the assistant after two attempts", async () => {
    const { world, deps, create, later } = setUp();
    await create({ resumeSession: "work" });
    const fail = (headSha: string) =>
      pull({ headSha, checks: "failed", failedChecks: ["test"] });
    world.pull = fail("aaaaaaaa1");
    await later(1);
    await later(1);
    expect(deps.resume).toHaveBeenCalledTimes(1);

    world.pull = fail("bbbbbbbb2");
    await later(1);
    expect(deps.resume).toHaveBeenCalledTimes(2);
    expect(deps.wake).not.toHaveBeenCalled();

    world.pull = fail("cccccccc3");
    await later(1);
    expect(deps.resume).toHaveBeenCalledTimes(2);
    expect(deps.wake).toHaveBeenCalledTimes(1);
  });

  it("reads a pull request several waits name once per round", async () => {
    const { read, create, later } = setUp();
    await create();
    await create({ condition: "merged" });
    await later(1);
    read.mockClear();
    await later(1);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("asks to sign in and goes on once the user did", async () => {
    const { world, deps, service, create, later } = setUp();
    world.denied = true;
    const wait = await create();
    await later(1);
    await later(1);
    expect(deps.requestSignIn).toHaveBeenCalledTimes(1);
    expect(service.list()[0]?.status).toBe("unavailable");

    world.denied = false;
    world.pull = pull({ checks: "passed" });
    service.resumeUnavailable();
    await later(1);
    expect(service.list({ all: true })).toMatchObject([
      { id: wait.id, status: "matched" },
    ]);
  });

  it("gives up at the deadline", async () => {
    const { deps, service, create, later } = setUp();
    await create({ deadlineAt: new Date(START + 5 * MINUTE).toISOString() });
    await later(6);
    expect(deps.wake).toHaveBeenCalledTimes(1);
    expect(service.list({ all: true })[0]?.status).toBe("expired");
  });

  it("ends quietly with its goal", async () => {
    const { world, deps, service, create, later } = setUp();
    await create({ goal: "goal-1" });
    service.cancelForGoal("goal-1");
    world.pull = pull({ checks: "passed" });
    await later(1);
    expect(deps.wake).not.toHaveBeenCalled();
  });
});

it("wakes when the session it waited for ends", async () => {
  const { world, deps, service, create } = setUp();
  await create({ source: "session", target: "s1", condition: "finished" });
  await service.check();
  expect(deps.wake).not.toHaveBeenCalled();
  world.busy = false;
  service.poke("session", "s1");
  await vi.waitFor(() => expect(deps.wake).toHaveBeenCalledTimes(1));
});

describe("GitHub pull requests", () => {
  const answer = (body: unknown, init: ResponseInit = {}) =>
    new Response(JSON.stringify(body), { status: 200, ...init });

  function github(overrides: Record<string, () => Response> = {}) {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const path = new URL(String(input)).pathname.replace(
        "/repos/acme/shop",
        "",
      );
      const routes: Record<string, () => Response> = {
        "/pulls/12": () =>
          answer({ state: "open", merged: false, head: { sha: "abc" } }),
        "/commits/abc/check-runs": () =>
          answer({
            total_count: 1,
            check_runs: [
              { name: "test", status: "completed", conclusion: "success" },
            ],
          }),
        "/commits/abc/status": () =>
          answer({ statuses: [{ context: "deploy", state: "failure" }] }),
        "/pulls/12/reviews": () => answer([]),
        ...overrides,
      };
      return routes[path]?.() ?? answer({}, { status: 500 });
    });
    return { provider: createGitHubPullRequests(fetchImpl), fetchImpl };
  }

  it("counts both kinds of checks of the head commit", async () => {
    const { provider } = github();
    expect(await provider.read("acme/shop#12", null)).toMatchObject({
      headSha: "abc",
      checks: "failed",
      failedChecks: ["deploy"],
    });
  });

  it("tells a missing sign-in from a rate limit", async () => {
    const denied = github({
      "/pulls/12": () => answer({}, { status: 404 }),
    });
    await expect(
      denied.provider.read("acme/shop#12", null),
    ).rejects.toMatchObject({ reason: "wait.unavailable" });
    const limited = github({
      "/pulls/12": () =>
        answer({}, { status: 403, headers: { "x-ratelimit-remaining": "0" } }),
    });
    await expect(
      limited.provider.read("acme/shop#12", null),
    ).rejects.toMatchObject({ reason: "wait.readFailed" });
  });

  it("waits for every check before calling a result", () => {
    expect(
      summarizeChecks([
        { name: "lint", state: "failed" },
        { name: "test", state: "pending" },
      ]).checks,
    ).toBe("pending");
  });
});
