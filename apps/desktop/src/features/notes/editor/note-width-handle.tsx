import { useAtom } from "jotai";
import { type RefObject, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib";
import {
  NOTE_CONTENT_DEFAULT_WIDTH,
  NOTE_CONTENT_MIN_WIDTH,
  type NoteWidthEdge,
  noteContentDraftWidthAtom,
  noteContentWidthAtom,
  resizeNoteContentWidth,
  stepNoteContentWidth,
} from "./note-content-width";

interface DragState {
  pointerId: number;
  startX: number;
  startWidth: number;
  maxWidth: number;
  rtl: boolean;
  width: number;
}

const LINE_HEIGHT = 96;

function lineOffset(handle: HTMLElement, clientY: number): number {
  const rect = handle.getBoundingClientRect();
  const max = Math.max(0, rect.height - LINE_HEIGHT);
  return Math.min(max, Math.max(0, clientY - rect.top - LINE_HEIGHT / 2));
}

export function NoteWidthHandle({
  edge,
  columnRef,
}: {
  edge: NoteWidthEdge;
  columnRef: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useTranslation("notes");
  const [width, setWidth] = useAtom(noteContentWidthAtom);
  const [draftWidth, setDraftWidth] = useAtom(noteContentDraftWidthAtom);
  const drag = useRef<DragState | null>(null);
  const [lineTop, setLineTop] = useState(0);
  const [lineShown, setLineShown] = useState(false);
  const [dragging, setDragging] = useState(false);

  const measure = () => {
    const column = columnRef.current;
    return {
      current: column?.getBoundingClientRect().width ?? width,
      max: column?.parentElement?.clientWidth ?? width,
      rtl: column ? getComputedStyle(column).direction === "rtl" : false,
    };
  };

  const finish = (commit: boolean) => {
    const state = drag.current;
    drag.current = null;
    if (!state) return;
    const changed = state.width !== Math.round(state.startWidth);
    if (commit && changed) setWidth(state.width);
    setDraftWidth(null);
    setDragging(false);
  };

  const followPointer = (handle: HTMLElement, clientY: number) => {
    setLineTop(lineOffset(handle, clientY));
    setLineShown(true);
  };
  const hideLine = () => setLineShown(false);

  return (
    // biome-ignore lint/a11y/useSemanticElements: a splitter wraps its hover line, which an <hr> cannot contain.
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t("editor.resizeWidth")}
      aria-valuemin={NOTE_CONTENT_MIN_WIDTH}
      aria-valuenow={draftWidth ?? width}
      tabIndex={0}
      data-note-width-handle={edge}
      className={cn(
        "absolute inset-y-0 z-10 w-2.5 cursor-col-resize touch-none outline-none",
        edge === "start" ? "start-1" : "end-1",
      )}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        const measured = measure();
        drag.current = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startWidth: measured.current,
          maxWidth: measured.max,
          rtl: measured.rtl,
          width: Math.round(measured.current),
        };
        setDraftWidth(drag.current.width);
        setDragging(true);
      }}
      onPointerEnter={(event) =>
        followPointer(event.currentTarget, event.clientY)
      }
      onPointerLeave={() => {
        if (!drag.current) hideLine();
      }}
      onFocus={(event) => {
        if (event.currentTarget.matches(":focus-visible")) {
          followPointer(event.currentTarget, window.innerHeight / 2);
        }
      }}
      onBlur={() => {
        if (!drag.current) hideLine();
      }}
      onPointerMove={(event) => {
        followPointer(event.currentTarget, event.clientY);
        const state = drag.current;
        if (!state || state.pointerId !== event.pointerId) return;
        state.width = resizeNoteContentWidth({
          startWidth: state.startWidth,
          delta: event.clientX - state.startX,
          edge,
          rtl: state.rtl,
          maxWidth: state.maxWidth,
        });
        setDraftWidth(state.width);
      }}
      onPointerUp={(event) => {
        finish(true);
        if (!event.currentTarget.matches(":hover")) hideLine();
      }}
      onPointerCancel={() => {
        finish(false);
        hideLine();
      }}
      onLostPointerCapture={() => finish(true)}
      onDoubleClick={() => setWidth(NOTE_CONTENT_DEFAULT_WIDTH)}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const measured = measure();
        const grows = (event.key === "ArrowRight") === (edge === "end");
        setWidth(
          stepNoteContentWidth(measured.current, grows ? 1 : -1, measured.max),
        );
      }}
    >
      <span
        className={cn(
          "pointer-events-none absolute start-1/2 w-px -translate-x-1/2 rounded-full bg-linear-to-b from-transparent to-transparent transition-[opacity,--tw-gradient-via] duration-200 rtl:translate-x-1/2",
          dragging ? "via-muted-foreground/60" : "via-muted-foreground/30",
          lineShown ? "opacity-100" : "opacity-0",
        )}
        style={{ top: lineTop, height: LINE_HEIGHT }}
      />
    </div>
  );
}
