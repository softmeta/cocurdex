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

export async function copyNoteMarkdown(id: string): Promise<boolean> {
  const note = await readSavedNote(id);
  if (!note) return false;
  const markdown = note.title.trim()
    ? `# ${note.title.trim()}\n\n${note.bodyMarkdown}`
    : note.bodyMarkdown;
  await navigator.clipboard.writeText(markdown);
  return true;
}
