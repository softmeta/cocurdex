import { jsonEqual } from "@cocurdex/shared";
import { describe, expect, it } from "vitest";

describe("jsonEqual", () => {
  it("ignores key order and undefined properties at any depth", () => {
    expect(
      jsonEqual(
        { a: 1, nested: { x: [1, { p: "q", r: undefined }], y: null } },
        { nested: { y: null, x: [1, { p: "q" }] }, a: 1 },
      ),
    ).toBe(true);
  });

  it("tells apart values JSON would tell apart", () => {
    expect(jsonEqual([1, 2], [2, 1])).toBe(false);
    expect(jsonEqual({ a: null }, {})).toBe(false);
    expect(jsonEqual({ a: 1 }, { a: "1" })).toBe(false);
    expect(jsonEqual([], {})).toBe(false);
    expect(jsonEqual({ a: [1] }, { a: [1, 2] })).toBe(false);
  });
});
