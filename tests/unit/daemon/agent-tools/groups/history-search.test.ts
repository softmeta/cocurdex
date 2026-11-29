import { searchSessionActivity } from "@cocurdex/daemon/internal/agent-tools/groups/history-search";
import type { HandoffItem } from "@cocurdex/shared";
import { describe, expect, it } from "vitest";

function item(position: number, text: string): HandoffItem {
  return {
    id: `i${position}`,
    sessionId: "s1",
    position,
    role: "assistant",
    kind: "message",
    agent: null,
    text,
  };
}

describe("searchSessionActivity", () => {
  it("returns only items holding every term, a quoted phrase as one term", () => {
    const items = [
      item(1, "The deploy key lives in the release environment"),
      item(2, "Release notes mention the key once"),
      item(3, "deploy the web client"),
    ];
    const { hits } = searchSessionActivity(items, {
      query: '"deploy key" release',
    });
    expect(hits.map((hit) => hit.itemId)).toEqual(["i1"]);
  });

  it("bounds by position before ranking, so newer matches never displace older ones", () => {
    const items = [
      item(1, "relay relay"),
      ...[2, 3, 4].map((position) => item(position, "relay relay relay")),
    ];
    const { hits, more } = searchSessionActivity(items, {
      query: "relay",
      beforePosition: 2,
      limit: 1,
    });
    expect(hits.map((hit) => hit.itemId)).toEqual(["i1"]);
    expect(more).toBe(false);
  });

  it("ranks more occurrences first, then the newest", () => {
    const items = [item(1, "cache"), item(2, "cache cache"), item(3, "cache")];
    const { hits } = searchSessionActivity(items, { query: "Cache" });
    expect(hits.map((hit) => hit.itemId)).toEqual(["i2", "i3", "i1"]);
  });
});
