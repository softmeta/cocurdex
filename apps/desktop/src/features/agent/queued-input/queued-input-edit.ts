import { atom } from "jotai";
import {
  type ComposerDraft,
  composerDraftsAtom,
  queuedEditComposerDraftKey,
} from "@/features/composer";
import type { QueuedAgentInputItem } from "./queued-input-store";

/** The queued message each session's composer is editing, by session id. */
export const editingQueuedInputBySessionAtom = atom<Record<string, string>>({});

export const beginQueuedInputEditAtom = atom(
  null,
  (get, set, item: QueuedAgentInputItem) => {
    const { content, attachments } = item.message;
    const draft: ComposerDraft = {
      attachments,
      mentions: [],
      nodes: content ? [{ type: "text", value: content }] : [],
      text: content,
    };
    set(composerDraftsAtom, {
      ...get(composerDraftsAtom),
      [queuedEditComposerDraftKey(item.messageId)]: draft,
    });
    set(editingQueuedInputBySessionAtom, {
      ...get(editingQueuedInputBySessionAtom),
      [item.sessionId]: item.messageId,
    });
  },
);

export const endQueuedInputEditAtom = atom(
  null,
  (get, set, { sessionId }: { sessionId: string }) => {
    const editing = get(editingQueuedInputBySessionAtom);
    const messageId = editing[sessionId];
    if (messageId === undefined) return;
    const { [sessionId]: _ended, ...rest } = editing;
    set(editingQueuedInputBySessionAtom, rest);
    const draftKey = queuedEditComposerDraftKey(messageId);
    const drafts = get(composerDraftsAtom);
    if (!(draftKey in drafts)) return;
    const { [draftKey]: _removed, ...remaining } = drafts;
    set(composerDraftsAtom, remaining);
  },
);
