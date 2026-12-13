import { describe, expect, it } from "vitest";
import {
  NOTE_CONTENT_DEFAULT_WIDTH,
  NOTE_CONTENT_MIN_WIDTH,
  resizeNoteContentWidth,
} from "@/features/notes/editor/note-content-width";

const base = { startWidth: 800, maxWidth: 1400, rtl: false };

describe("resizeNoteContentWidth", () => {
  it("grows the centered column on both sides when either edge moves outward", () => {
    expect(resizeNoteContentWidth({ ...base, edge: "end", delta: 50 })).toBe(
      900,
    );
    expect(resizeNoteContentWidth({ ...base, edge: "start", delta: -50 })).toBe(
      900,
    );
  });

  it("mirrors the edges in right-to-left layouts", () => {
    expect(
      resizeNoteContentWidth({ ...base, rtl: true, edge: "start", delta: 50 }),
    ).toBe(900);
    expect(
      resizeNoteContentWidth({ ...base, rtl: true, edge: "end", delta: 50 }),
    ).toBe(700);
  });

  it("keeps the width between the minimum and the available space", () => {
    expect(resizeNoteContentWidth({ ...base, edge: "end", delta: -400 })).toBe(
      NOTE_CONTENT_MIN_WIDTH,
    );
    expect(resizeNoteContentWidth({ ...base, edge: "end", delta: 900 })).toBe(
      1400,
    );
    expect(
      resizeNoteContentWidth({
        ...base,
        startWidth: Number.NaN,
        edge: "end",
        delta: 0,
      }),
    ).toBe(NOTE_CONTENT_DEFAULT_WIDTH);
  });
});
