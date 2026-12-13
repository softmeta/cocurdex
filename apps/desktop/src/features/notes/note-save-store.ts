import type { NoteRecord, NoteSummary } from "@cocurdex/shared";
import { ReasonError } from "@cocurdex/shared";
import { atom, type Getter, type Setter } from "jotai";
import { flushNoteDoc } from "./note-doc-registry";
import { notesApi } from "./notes-api";
import {
  activeNoteAtom,
  noteSaveStatusAtom,
  noteSummariesAtom,
} from "./notes-atoms";

interface TitleSaveState {
  queued: string | null;
  running: Promise<void> | null;
  retryTimer: ReturnType<typeof setTimeout> | null;
  saved: NoteRecord | null;
}

const SAVE_RETRY_DELAY_MS = 3000;
const titleStates = new Map<string, TitleSaveState>();
const pendingTitleFlushes = new Map<string, () => Promise<void>>();

/**
 * Lets a title input that debounces edits hand its pending title to
 * `waitForNoteSaves`, so readers never see the title from before the edit.
 */
export function registerPendingTitleFlush(
  noteId: string,
  flush: () => Promise<void>,
): () => void {
  pendingTitleFlushes.set(noteId, flush);
  return () => {
    if (pendingTitleFlushes.get(noteId) === flush) {
      pendingTitleFlushes.delete(noteId);
    }
  };
}

function titleStateFor(noteId: string): TitleSaveState {
  let state = titleStates.get(noteId);
  if (!state) {
    state = { queued: null, running: null, retryTimer: null, saved: null };
    titleStates.set(noteId, state);
  }
  return state;
}

export function toNoteSummary(note: NoteRecord): NoteSummary {
  const { bodyMarkdown: _bodyMarkdown, ...summary } = note;
  return summary;
}

export function applySavedNoteRecord(
  get: Getter,
  set: Setter,
  saved: NoteRecord,
) {
  if (get(activeNoteAtom)?.id === saved.id) {
    set(activeNoteAtom, saved);
  }
  set(
    noteSummariesAtom,
    get(noteSummariesAtom).map((note) =>
      note.id === saved.id ? toNoteSummary(saved) : note,
    ),
  );
}

export function hasPendingNoteSave(noteId: string): boolean {
  const state = titleStates.get(noteId);
  return Boolean(state && (state.running || state.queued !== null));
}

export function forgetNote(noteId: string): void {
  const state = titleStates.get(noteId);
  if (state?.retryTimer) {
    clearTimeout(state.retryTimer);
  }
  titleStates.delete(noteId);
}

export async function waitForNoteSaves(noteId: string): Promise<void> {
  await pendingTitleFlushes.get(noteId)?.();
  const state = titleStates.get(noteId);
  while (state?.running) {
    await state.running;
  }
  await flushNoteDoc(noteId);
}

export function resetNoteSaveStateForTests(): void {
  for (const noteId of [...titleStates.keys()]) {
    forgetNote(noteId);
  }
  pendingTitleFlushes.clear();
}

function setActiveStatus(
  get: Getter,
  set: Setter,
  noteId: string,
  status: "saving" | "saved" | "error",
) {
  if (get(activeNoteAtom)?.id === noteId) {
    set(noteSaveStatusAtom, status);
  }
}

async function runTitleQueue(get: Getter, set: Setter, noteId: string) {
  const state = titleStateFor(noteId);
  while (state.queued !== null) {
    const title = state.queued;
    state.queued = null;
    setActiveStatus(get, set, noteId, "saving");
    try {
      const saved = await notesApi.update({ id: noteId, title });
      state.saved = saved;
      applySavedNoteRecord(get, set, saved);
    } catch {
      state.queued ??= title;
      setActiveStatus(get, set, noteId, "error");
      state.retryTimer = setTimeout(() => {
        state.retryTimer = null;
        drainTitleQueue(get, set, noteId);
      }, SAVE_RETRY_DELAY_MS);
      return;
    }
  }
  setActiveStatus(get, set, noteId, "saved");
}

function drainTitleQueue(get: Getter, set: Setter, noteId: string) {
  const state = titleStateFor(noteId);
  if (state.running) {
    return;
  }
  state.running = runTitleQueue(get, set, noteId).finally(() => {
    state.running = null;
  });
}

export const saveNoteTitleAtom = atom(
  null,
  async (
    get,
    set,
    payload: { noteId: string; title: string },
  ): Promise<NoteRecord> => {
    const state = titleStateFor(payload.noteId);
    state.queued = payload.title;
    if (state.retryTimer) {
      clearTimeout(state.retryTimer);
      state.retryTimer = null;
    }
    drainTitleQueue(get, set, payload.noteId);
    while (state.running) {
      await state.running;
    }
    if (state.queued !== null || !state.saved) {
      throw new ReasonError(
        "note.notSaved",
        `Note rename was not saved: ${payload.noteId}`,
      );
    }
    return state.saved;
  },
);
