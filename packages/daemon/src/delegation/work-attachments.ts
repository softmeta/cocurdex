import type {
  DocumentAttachment,
  ImageAttachment,
  MessageAttachment,
  MessageRecord,
} from "@cocurdex/shared";
import { DelegationError } from "./work-targets";

function attachmentId(attachment: MessageAttachment) {
  return "id" in attachment ? attachment.id : null;
}

/** Picks attachments by id from messages the assistant may quote, so no other file can be named. */
export function pickAttachments(
  ids: readonly string[],
  messages: readonly MessageRecord[],
): MessageAttachment[] {
  const byId = new Map<string, MessageAttachment>();
  for (const message of messages) {
    for (const attachment of message.attachments) {
      const id = attachmentId(attachment);
      if (id) byId.set(id, attachment);
    }
  }
  return [...new Set(ids)].map((id) => {
    const found = byId.get(id);
    if (found) return found;
    throw new DelegationError(
      "attachment_not_found",
      `No attachment ${id} in this conversation. Available: ${[...byId.keys()].join(", ") || "none"}.`,
    );
  });
}

/** Copies stored files to the paired computer; paths on this one mean nothing there. */
export function remoteAttachments(
  attachments: readonly MessageAttachment[],
  upload: (
    attachment: ImageAttachment | DocumentAttachment,
  ) => Promise<MessageAttachment>,
): Promise<MessageAttachment[]> {
  return Promise.all(
    attachments.map((attachment) => {
      if (attachment.kind === "context-item") return attachment;
      if (attachment.kind === "image" || attachment.kind === "document") {
        return upload(attachment);
      }
      throw new DelegationError(
        "remote_attachment",
        "Files and folders from a workspace on this computer cannot go to a paired one. Pass attachments with only uploaded images and documents, or an empty list.",
      );
    }),
  );
}
