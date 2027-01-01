import {
  WORK_STALL_MARK_MS,
  WORK_STALL_NOTIFY_MS,
  WorkStallMonitor,
} from "@cocurdex/daemon/internal/delegation/work-stall-monitor";
import { describe, expect, it } from "vitest";

function setUp() {
  const state = { now: 0, active: true, waiting: false, watched: true };
  const notified: string[] = [];
  let changes = 0;
  const monitor = new WorkStallMonitor({
    hasActiveRun: () => state.active,
    waitingFor: () => (state.waiting ? "permission" : null),
    watches: async () => state.watched,
    announceChanged: () => {
      changes += 1;
    },
    notify: async (sessionId) => {
      notified.push(sessionId);
    },
    onFailed: (error) => {
      throw error;
    },
    now: () => state.now,
  });
  const activity = () =>
    monitor.onAgentEvent({ type: "message.delta", sessionId: "work" });
  return { state, monitor, notified, activity, changes: () => changes };
}

describe("WorkStallMonitor", () => {
  it("marks a silent turn, notifies once, and clears when it moves again", async () => {
    const { state, monitor, notified, activity, changes } = setUp();
    activity();
    state.now = WORK_STALL_MARK_MS - 1;
    await monitor.check();
    expect(monitor.stalledSince("work")).toBeNull();

    state.now = WORK_STALL_MARK_MS;
    await monitor.check();
    expect(monitor.stalledSince("work")).toBe(new Date(0).toISOString());
    expect(changes()).toBe(1);
    expect(notified).toEqual([]);

    state.now = WORK_STALL_NOTIFY_MS;
    await monitor.check();
    await monitor.check();
    expect(notified).toEqual(["work"]);

    activity();
    expect(monitor.stalledSince("work")).toBeNull();
    expect(changes()).toBe(2);

    state.now += WORK_STALL_NOTIFY_MS;
    await monitor.check();
    expect(notified).toEqual(["work", "work"]);
  });

  it("does not count the time a turn waits for the user", async () => {
    const { state, monitor, notified, activity } = setUp();
    activity();
    state.waiting = true;
    state.now = WORK_STALL_NOTIFY_MS;
    await monitor.check();
    expect(monitor.stalledSince("work")).toBeNull();

    state.waiting = false;
    state.now += WORK_STALL_MARK_MS - 1;
    await monitor.check();
    expect(monitor.stalledSince("work")).toBeNull();
    expect(notified).toEqual([]);
  });

  it("leaves sessions no assistant answers for alone", async () => {
    const { state, monitor, notified, activity } = setUp();
    state.watched = false;
    activity();
    state.now = WORK_STALL_NOTIFY_MS;
    await monitor.check();
    expect(notified).toEqual([]);
  });
});
