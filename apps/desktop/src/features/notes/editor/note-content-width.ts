import { atom } from "jotai";
import { atomWithStorage } from "jotai/utils";

export const NOTE_CONTENT_DEFAULT_WIDTH = 768;
export const NOTE_CONTENT_MIN_WIDTH = 480;
const KEYBOARD_STEP = 32;

export const noteContentWidthAtom = atomWithStorage<number>(
  "cocurdex.notes.contentWidth",
  NOTE_CONTENT_DEFAULT_WIDTH,
  undefined,
  { getOnInit: true },
);

export type NoteWidthEdge = "start" | "end";

export function clampNoteContentWidth(width: number, maxWidth: number): number {
  const max = Math.max(NOTE_CONTENT_MIN_WIDTH, maxWidth);
  if (!Number.isFinite(width)) return NOTE_CONTENT_DEFAULT_WIDTH;
  return Math.round(Math.min(max, Math.max(NOTE_CONTENT_MIN_WIDTH, width)));
}

/**
 * The column is centered, so moving one edge by `delta` grows or shrinks it on
 * both sides. `delta` is in screen pixels; the start edge sits on the right in
 * right-to-left layouts.
 */
export function resizeNoteContentWidth(options: {
  startWidth: number;
  delta: number;
  edge: NoteWidthEdge;
  rtl: boolean;
  maxWidth: number;
}): number {
  const { startWidth, delta, edge, rtl, maxWidth } = options;
  const outward = (edge === "end") !== rtl ? delta : -delta;
  return clampNoteContentWidth(startWidth + outward * 2, maxWidth);
}

export function stepNoteContentWidth(
  width: number,
  direction: 1 | -1,
  maxWidth: number,
): number {
  return clampNoteContentWidth(width + direction * KEYBOARD_STEP, maxWidth);
}

/** The width while an edge is being dragged; stored only when the drag ends. */
export const noteContentDraftWidthAtom = atom<number | null>(null);
