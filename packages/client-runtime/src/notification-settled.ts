import {
  INBOX_NEEDS_YOU_KINDS,
  type InboxItem,
  type PushNotificationKind,
  type SessionAttentionSnapshot,
} from "@cocurdex/shared";

export interface ShownNotification {
  sessionId: string;
  kind: PushNotificationKind;
  /** When what it tells about happened. */
  at: string;
}

const ASKS: readonly PushNotificationKind[] = ["approval", "question", "plan"];

/**
 * Whether a shown notification has nothing left to say: what it asks for was answered, here or on
 * another device, or its result was looked at.
 */
export function notificationSettled(
  shown: ShownNotification,
  inbox: readonly InboxItem[],
  lastVisitedAt: SessionAttentionSnapshot["lastVisitedAt"],
) {
  if (ASKS.includes(shown.kind)) {
    return !inbox.some(
      (item) =>
        item.sessionId === shown.sessionId &&
        INBOX_NEEDS_YOU_KINDS.includes(item.kind),
    );
  }
  return (
    lastVisitedAt !== null && Date.parse(lastVisitedAt) >= Date.parse(shown.at)
  );
}
