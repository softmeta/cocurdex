import type { TranscriptItem } from "@cocurdex/mobile/internal/session-detail/transcript";
import { condenseTranscript } from "@cocurdex/mobile/internal/session-detail/transcript-activity";
import type { AgentToolCallRecord } from "@cocurdex/shared";
import { describe, expect, it } from "vitest";

const user = (id: string): TranscriptItem => ({
  kind: "user",
  id,
  text: id,
  images: [],
  report: null,
});
const reply = (id: string): TranscriptItem => ({
  kind: "assistant",
  id,
  text: id,
  streaming: false,
  source: null,
});
const posted = (id: string): TranscriptItem => ({
  kind: "assistant",
  id,
  text: id,
  streaming: false,
  source: { kind: "routine", name: "Morning brief" },
});
const tool = (
  id: string,
  status: AgentToolCallRecord["status"] = "completed",
): TranscriptItem => ({
  kind: "tool",
  id,
  title: `Read ${id}`,
  detail: null,
  status,
});

function record(
  id: string,
  kind: AgentToolCallRecord["kind"] = "read",
): AgentToolCallRecord {
  return {
    id,
    sessionId: "s1",
    title: `Read ${id}`,
    kind,
    status: "completed",
    locations: [],
    content: undefined,
    startedAt: "2026-10-25T00:00:00.000Z",
    updatedAt: "2026-10-25T00:00:00.000Z",
  };
}

const LIVE = { running: true, phase: "working" } as const;

const records = [
  record("t1"),
  record("t2"),
  record("t3", "execute"),
  record("t4"),
];

function shape(items: ReturnType<typeof condenseTranscript>) {
  return items.map((item) =>
    item.kind === "activity"
      ? `activity(${item.items.map((child) => child.id).join(",")})`
      : item.kind === "assistant" && item.turnEnd
        ? `${item.id}!`
        : item.id,
  );
}

describe("condenseTranscript", () => {
  const turn = [user("u1"), tool("t1"), reply("a1"), tool("t2"), reply("a2")];

  it("shows only each turn's answer when work is hidden, and no tool rows while live", () => {
    expect(
      shape(condenseTranscript(turn, records, undefined, "hidden")),
    ).toEqual(["u1", "a2!"]);
    const [, running] = condenseTranscript(turn, records, LIVE, "hidden");
    expect(running).toMatchObject({
      kind: "activity",
      running: true,
      items: [],
    });
  });

  it("shows every step in order when expanded, with the status line last while live", () => {
    expect(
      shape(condenseTranscript(turn, records, undefined, "expanded")),
    ).toEqual(["u1", "t1", "a1", "t2", "a2!"]);
    const live = condenseTranscript(turn, records, LIVE, "expanded");
    expect(live.slice(0, -1).map((item) => item.id)).toEqual([
      "u1",
      "t1",
      "a1",
      "t2",
      "a2",
    ]);
    expect(live.at(-1)).toMatchObject({
      kind: "activity",
      running: true,
      items: [],
    });
  });

  it("folds a finished turn's work and interim replies above its answer", () => {
    const items = [
      user("u1"),
      tool("t1"),
      reply("a1"),
      tool("t2"),
      tool("t3"),
      reply("a2"),
      user("u2"),
      reply("a3"),
    ];
    expect(shape(condenseTranscript(items, records))).toEqual([
      "u1",
      "activity(t1,a1,t2,t3)",
      "a2!",
      "u2",
      "a3!",
    ]);
  });

  it("summarizes the folded tool calls by action", () => {
    const [, activity] = condenseTranscript(
      [user("u1"), tool("t1"), tool("t2"), tool("t3"), reply("a1")],
      records,
    );
    expect(activity).toMatchObject({
      kind: "activity",
      summary: {
        actions: [
          { action: "read", count: 2 },
          { action: "command", count: 1 },
        ],
        otherCount: 0,
      },
      replies: 0,
    });
  });

  it("shows a lone tool call as itself", () => {
    expect(
      shape(condenseTranscript([user("u1"), tool("t1"), reply("a1")], records)),
    ).toEqual(["u1", "t1", "a1!"]);
  });

  it("moves finished trailing work before the answer", () => {
    expect(
      shape(
        condenseTranscript(
          [user("u1"), tool("t1"), reply("a1"), tool("t2")],
          records,
        ),
      ),
    ).toEqual(["u1", "activity(t1,t2)", "a1!"]);
  });

  it("keeps replies visible beneath one stable running group", () => {
    const items = [
      user("u1"),
      reply("a0"),
      user("u2"),
      tool("t1"),
      tool("t2"),
      reply("a1"),
      tool("t3", "in_progress"),
    ];
    expect(shape(condenseTranscript(items, records, LIVE))).toEqual([
      "u1",
      "a0!",
      "u2",
      "activity(t1,t2,t3)",
      "a1",
    ]);
  });
});

it("keeps the same running heading before and after tool events", () => {
  for (const items of [
    [user("u1")],
    [user("u1"), tool("t1")],
    [user("u1"), tool("t1"), reply("a1"), tool("t2")],
  ]) {
    const result = condenseTranscript(items, records, LIVE);
    expect(result[1]).toMatchObject({
      kind: "activity",
      id: "activity:u1",
      running: true,
    });
    expect(result.filter((item) => item.kind === "activity")).toHaveLength(1);
  }
});

it("times only the live turn from the run start", () => {
  const items = [
    user("u1"),
    tool("t1"),
    tool("t3"),
    reply("a1"),
    user("u2"),
    tool("t2"),
  ];
  const result = condenseTranscript(items, records, {
    running: true,
    phase: "working",
    startedAt: 1_000,
  });
  const activities = result.filter((item) => item.kind === "activity");
  expect(activities.map((item) => item.startedAt)).toEqual([undefined, 1_000]);
});

it("keeps a posted result apart from the reply before it", () => {
  const condensed = condenseTranscript(
    [user("u1"), tool("t1"), reply("a1"), posted("p1"), posted("p2")],
    records,
  );
  expect(condensed.map((item) => item.id)).toEqual([
    "u1",
    "t1",
    "a1",
    "p1",
    "p2",
  ]);
});
