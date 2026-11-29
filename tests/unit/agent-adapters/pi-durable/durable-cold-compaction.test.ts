import { coldCompactionDue } from "@cocurdex/agent-adapters/internal/pi-durable/durable-cold-compaction";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ContextView, EntryRecord } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";

const MINUTE = 60_000;
const ANSWERED_AT = 1_800_000_000_000;

function model(contextWindow: number, cacheSeconds?: number) {
  return {
    contextWindow,
    promptCache:
      cacheSeconds === undefined ? undefined : { short: cacheSeconds },
  } as unknown as Model<Api>;
}

function answer(tokens: number, timestamp = ANSWERED_AT) {
  return {
    role: "assistant",
    timestamp,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: tokens,
    },
  };
}

function view(
  entries: { id: number; messages: unknown[] }[],
  head?: number,
): Pick<ContextView, "head" | "entries" | "contributions"> {
  return {
    head: head === undefined ? undefined : ({ id: head } as EntryRecord),
    entries: entries.map(({ id }) => ({ id }) as EntryRecord),
    contributions: entries.map(
      ({ messages }) => messages as ContextView["contributions"][number],
    ),
  };
}

const large = view([
  { id: 1, messages: [{ role: "user" }] },
  { id: 2, messages: [answer(400_000)] },
]);

describe("coldCompactionDue", () => {
  it("keeps a large context while its prompt cache is still warm", () => {
    const now = ANSWERED_AT + 4 * MINUTE;
    expect(coldCompactionDue(large, model(1_000_000, 300), now)).toBe(false);
  });

  it("compacts a large context once its prompt cache has expired", () => {
    const now = ANSWERED_AT + 6 * MINUTE;
    expect(coldCompactionDue(large, model(1_000_000, 300), now)).toBe(true);
  });

  it("leaves a cold context below 150k tokens alone", () => {
    const small = view([{ id: 2, messages: [answer(120_000)] }]);
    const now = ANSWERED_AT + 60 * MINUTE;
    expect(coldCompactionDue(small, model(1_000_000, 300), now)).toBe(false);
  });

  it("uses the regular cutoff on a window smaller than 150k plus the reserve", () => {
    const near = view([{ id: 2, messages: [answer(115_000)] }]);
    const now = ANSWERED_AT + 60 * MINUTE;
    expect(coldCompactionDue(near, model(128_000, 300), now, 16_000)).toBe(
      true,
    );
  });

  it("treats a model without a prompt cache as cold at once", () => {
    expect(coldCompactionDue(large, model(1_000_000), ANSWERED_AT)).toBe(true);
  });

  it("does not compact again right after a compaction", () => {
    const compacted = view(
      [
        { id: 2, messages: [answer(400_000)] },
        { id: 3, messages: [] },
      ],
      3,
    );
    const now = ANSWERED_AT + 60 * MINUTE;
    expect(coldCompactionDue(compacted, model(1_000_000, 300), now)).toBe(
      false,
    );
  });
});
