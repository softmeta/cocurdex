import {
  buildNoteAgentReference,
  buildNoteContextAttachment,
  type NoteRecord,
} from "@cocurdex/shared";
import { atom } from "jotai";
import { requestChatContextAtom } from "@/lib/chat-context-store";
import { waitForNoteSaves } from "./note-save-store";
import { notesApi } from "./notes-api";

async function readSavedNote(id: string): Promise<NoteRecord | null> {
  await waitForNoteSaves(id);
  return notesApi.get({ id });
}

export const addNoteToChatAtom = atom(
  null,
  async (_get, set, id: string): Promise<boolean> => {
    const note = await readSavedNote(id);
    if (!note) return false;
    set(requestChatContextAtom, {
      kind: "attachment",
      attachment: buildNoteContextAttachment(note),
    });
    return true;
  },
);

export async function copyNoteAgentReference(note: {
  id: string;
  title: string;
}): Promise<void> {
  await navigator.clipboard.writeText(buildNoteAgentReference(note));
}

function noteMarkdown(note: NoteRecord): string {
  const title = note.title.trim();
  return title ? `# ${title}\n\n${note.bodyMarkdown}` : note.bodyMarkdown;
}

/**
 * Starts the clipboard write inside the click: WebKit drops writes that begin
 * after an await, so the note is read through a promised `ClipboardItem`.
 */
export async function copyNoteMarkdown(id: string): Promise<void> {
  const markdown = readSavedNote(id).then((note) => {
    if (!note) throw new Error(`Note not found: ${id}`);
    return noteMarkdown(note);
  });
  if (typeof ClipboardItem === "undefined") {
    await navigator.clipboard.writeText(await markdown);
    return;
  }
  await navigator.clipboard.write([
    new ClipboardItem({
      "text/plain": markdown.then(
        (text) => new Blob([text], { type: "text/plain" }),
      ),
    }),
  ]);
}
