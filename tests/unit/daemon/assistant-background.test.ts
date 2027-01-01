import {
  AssistantBackground,
  eventsDueAt,
} from "@cocurdex/daemon/internal/personal/assistant-background";
import { createCocurdexDatabase, type PersonalAgentRow } from "@cocurdex/db";
import type { MessageRecord, SendSessionCommand } from "@cocurdex/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const START = new Date("2027-01-01T08:00:00.000Z");

const stops: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers({ now: START });
});

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.useRealTimers();
});

/** One database and thread log that outlive the service, as they do across a daemon restart. */
function world() {
  const database = createCocurdexDatabase(":memory:");
  stops.push(() => database.close());
  const messages = new Map<string, MessageRecord>();
  const turns: SendSessionCommand[] = [];
  const posts: string[] = [];
  const persona = { id: "coach", homeSessionId: "home", background: true };
  /** What the model does with a turn; by default it reports nothing to tell. */
  let onTurn: (
    service: AssistantBackground,
    turn: number,
  ) => Promise<void> | void = (service) =>
    service.report("thread", { message: null });
  let active: Promise<void> | null = null;
  let turnError: string | null = null;
  let signInRequests = 0;

  function boot() {
    const service = new AssistantBackground({
      repository: database.assistantEvents,
      persona: () => persona as PersonalAgentRow,
      ensureSession: async () => "thread",
      getMessage: async (id) => messages.get(id) ?? null,
      hasActiveRun: () => active !== null,
      send: async (command) => {
        if (messages.has(command.messageId)) return;
        messages.set(command.messageId, {
          id: command.messageId,
          sessionId: command.sessionId,
        } as MessageRecord);
        turns.push(command);
        if (command.sessionId !== "thread") return;
        active = Promise.resolve(onTurn(service, turns.length)).finally(() => {
          active = null;
        });
      },
      awaitTurn: async () => {
        await active;
        return turnError ? { status: "failed", error: turnError } : null;
      },
      onCredential: () => {
        signInRequests += 1;
      },
      post: async (_persona, message) => {
        messages.set(message.id, {
          id: message.id,
          sessionId: "home",
        } as MessageRecord);
        posts.push(message.content);
      },
    });
    stops.push(() => void service.stop());
    service.start();
    return service;
  }
  const event = (id: string, urgent = false) => ({
    id,
    personaId: persona.id,
    urgent,
    content: `Event ${id}`,
    origin: null,
    goalIssueId: null,
  });
  return {
    boot,
    event,
    turns,
    posts,
    persona,
    signInRequests: () => signInRequests,
    failTurnsWith(error: string | null) {
      turnError = error;
    },
    turnDoes(next: typeof onTurn) {
      onTurn = next;
    },
  };
}

describe("assistant background thread", () => {
  it("gathers ordinary events, caps the wait, and takes urgent ones at once", () => {
    const at = (seconds: number, urgent = false) => ({
      urgent,
      createdAt: new Date(START.getTime() + seconds * 1000).toISOString(),
    });
    const due = (...events: ReturnType<typeof at>[]) =>
      ((eventsDueAt(events) ?? 0) - START.getTime()) / 1000;
    expect(due(at(0))).toBe(30);
    expect(due(at(0), at(20))).toBe(50);
    expect(due(at(0), at(100), at(140))).toBe(150);
    expect(due(at(0), at(10, true))).toBeLessThanOrEqual(10);
  });

  it("handles what arrived together in one turn and repeats nothing delivered twice", async () => {
    const { boot, event, turns, posts } = world();
    const service = boot();
    service.add(event("a"));
    service.add(event("b"));
    service.add(event("a"));
    await vi.advanceTimersByTimeAsync(29_000);
    expect(turns).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2_000);
    await service.idle();
    service.add(event("b"));
    await vi.advanceTimersByTimeAsync(200_000);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.content).toContain("Event a");
    expect(turns[0]?.content).toContain("Event b");
    expect(posts).toEqual([]);
  });

  it("posts a settled result once without a turn", async () => {
    const { boot, event, turns, posts } = world();
    const service = boot();
    await service.tell(event("a"), "Totals fixed");
    await service.tell(event("a"), "Totals fixed");
    service.add(event("a"));
    await vi.advanceTimersByTimeAsync(200_000);
    expect(posts).toEqual(["Totals fixed"]);
    expect(turns).toHaveLength(0);
  });

  it("picks up after a restart in the middle of a turn without sending or posting twice", async () => {
    const { boot, event, turns, posts, turnDoes } = world();
    let finish = () => {};
    const paused = new Promise<void>((resolve) => {
      finish = resolve;
    });
    turnDoes(() => paused);
    const before = boot();
    before.add(event("a", true));
    await vi.advanceTimersByTimeAsync(0);
    expect(turns).toHaveLength(1);
    await before.stop();

    const after = boot();
    await vi.advanceTimersByTimeAsync(0);
    after.report("thread", { message: "Done" });
    finish();
    await after.idle();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(turns).toHaveLength(1);
    expect(posts).toEqual(["Done"]);
  });

  it("retries a turn that ended without a report, then leaves it to the home thread", async () => {
    const { boot, event, turns, turnDoes } = world();
    turnDoes(() => undefined);
    const service = boot();
    service.add(event("a", true));
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    await service.idle();
    expect(turns.map((turn) => turn.sessionId)).toEqual([
      "thread",
      "thread",
      "thread",
      "home",
    ]);
    expect(turns.at(-1)).toMatchObject({ messageId: "a", content: "Event a" });
  });

  it("keeps the events while the assistant's own model is out of reach", async () => {
    const { boot, event, turns, posts, turnDoes, ...rest } = world();
    turnDoes(() => undefined);
    rest.failTurnsWith("401 Invalid API key");
    const service = boot();
    service.add(event("a", true));
    await vi.advanceTimersByTimeAsync(3 * 60 * 60_000);
    expect(turns.length).toBeGreaterThan(3);
    expect(turns.every((turn) => turn.sessionId === "thread")).toBe(true);
    expect(rest.signInRequests()).toBeGreaterThan(0);

    rest.failTurnsWith(null);
    turnDoes((current) => current.report("thread", { message: "Done" }));
    await vi.advanceTimersByTimeAsync(31 * 60_000);
    expect(posts).toEqual(["Done"]);
  });
});
