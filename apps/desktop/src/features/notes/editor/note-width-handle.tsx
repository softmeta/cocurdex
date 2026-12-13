import { useAtom } from "jotai";
import { type RefObject, useRef } from "react";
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
    if (commit) setWidth(state.width);
    setDraftWidth(null);
  };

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
        "group/width absolute inset-y-0 z-10 flex w-2.5 cursor-col-resize touch-none justify-center outline-none",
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
      }}
      onPointerMove={(event) => {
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
      onPointerUp={() => finish(true)}
      onPointerCancel={() => finish(false)}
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
          "h-full w-px bg-chrome-separator-hover opacity-0 transition-opacity duration-150 group-hover/width:opacity-100 group-focus-visible/width:opacity-100",
          draftWidth !== null && "opacity-100",
        )}
      />
    </div>
  );
}
