import { notificationSettled } from "@cocurdex/client-runtime";
import type { AlertEvent } from "@cocurdex/shared";
import { getDefaultStore } from "jotai";
import { inboxApi, watchInbox } from "@/features/inbox";
import {
  activeSessionIdAtom,
  sessionResultAttentionAtom,
} from "@/features/sessions";
import { logRendererDiagnostic } from "@/lib";

type Store = ReturnType<typeof getDefaultStore>;

interface Shown {
  alert: AlertEvent;
  notification: Notification;
}

/**
 * The system notifications that are up, at most one a session: a newer one takes the place of the
 * older, and one goes away once it is answered or looked at.
 */
function createSessionNotifications(store: Store) {
  const shown = new Map<string, Shown>();
  let stop: (() => void) | null = null;

  const isWatching = ({ sessionId }: Pick<AlertEvent, "sessionId">) =>
    document.visibilityState === "visible" &&
    document.hasFocus() &&
    store.get(activeSessionIdAtom) === sessionId;

  const forget = (sessionId: string) => {
    shown.delete(sessionId);
    if (shown.size > 0) return;
    stop?.();
    stop = null;
  };

  const close = (sessionId: string) => {
    shown.get(sessionId)?.notification.close();
    forget(sessionId);
  };

  const withdrawSettled = async () => {
    const before = [...shown.values()];
    try {
      const inbox = await inboxApi.list();
      const attention = store.get(sessionResultAttentionAtom);
      for (const entry of before) {
        const { alert } = entry;
        if (shown.get(alert.sessionId) !== entry) continue;
        // The open session counts as visited even while the window is in the background.
        const visitedAt =
          store.get(activeSessionIdAtom) === alert.sessionId
            ? null
            : (attention[alert.sessionId]?.lastVisitedAt ?? null);
        if (isWatching(alert) || notificationSettled(alert, inbox, visitedAt)) {
          close(alert.sessionId);
        }
      }
    } catch (error) {
      logRendererDiagnostic("debug", "[Notifications] inbox unavailable", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const watch = () => {
    const withdraw = () => void withdrawSettled();
    const unsubscribers = [
      watchInbox(store, withdrawSettled),
      store.sub(activeSessionIdAtom, withdraw),
    ];
    window.addEventListener("focus", withdraw);
    return () => {
      for (const unsubscribe of unsubscribers) unsubscribe();
      window.removeEventListener("focus", withdraw);
    };
  };

  const onShown = (alert: AlertEvent, notification: Notification) => {
    shown.get(alert.sessionId)?.notification.close();
    shown.set(alert.sessionId, { alert, notification });
    stop ??= watch();
  };

  return { isWatching, onShown };
}

export const sessionNotifications = createSessionNotifications(
  getDefaultStore(),
);
