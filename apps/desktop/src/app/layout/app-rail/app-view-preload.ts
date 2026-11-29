import { DecksView, preloadDecks } from "@/features/decks";
import { IssuesView, preloadIssues } from "@/features/issues";
import { MemoryLibraryView, preloadMemory } from "@/features/memory";
import { NotesView, preloadNotes } from "@/features/notes";
import { preloadRoutines, RoutinesView } from "@/features/routines";
import { RightEditorPanel } from "../right-editor-panel-lazy";
import { APP_VIEWS, type AppView } from "../right-panel-tab-sets";

const APP_VIEW_CHUNKS: Record<AppView, () => Promise<void>> = {
  issues: IssuesView.preload,
  notes: NotesView.preload,
  decks: DecksView.preload,
  routines: RoutinesView.preload,
  memory: MemoryLibraryView.preload,
};

const APP_VIEW_DATA: Record<AppView, () => Promise<void>> = {
  issues: preloadIssues,
  notes: preloadNotes,
  decks: preloadDecks,
  routines: preloadRoutines,
  memory: preloadMemory,
};

const DATA_WAIT_CAP_MS = 400;

const dataLoads = new Map<AppView, Promise<void>>();

/** Loads an app's first data once; a failed load is retried on the next call. */
export function preloadAppData(view: AppView): Promise<void> {
  const pending = dataLoads.get(view);
  if (pending) return pending;
  const load = APP_VIEW_DATA[view]().catch((error: unknown) => {
    dataLoads.delete(view);
    throw error;
  });
  dataLoads.set(view, load);
  return load;
}

export const appDataPreloads = APP_VIEWS.map(
  (view) => () => preloadAppData(view),
);

function waitAtMost(promise: Promise<unknown>, ms: number) {
  return Promise.race([
    promise.catch(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, ms)),
  ]);
}

/** Resolves once the app can paint its content, not an empty shell. */
export function preloadAppChunk(view: AppView): Promise<unknown> {
  return Promise.all([
    RightEditorPanel.preload(),
    APP_VIEW_CHUNKS[view](),
    waitAtMost(preloadAppData(view), DATA_WAIT_CAP_MS),
  ]);
}
