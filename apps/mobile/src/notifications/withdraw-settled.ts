import {
  notificationSettled,
  type ShownNotification,
} from "@cocurdex/client-runtime";
import { PUSH_NOTIFICATION_KINDS } from "@cocurdex/shared";
import {
  dismissNotificationAsync,
  getPresentedNotificationsAsync,
} from "expo-notifications";
import { hostConnection } from "@/connection";
import { hosts } from "@/hosts";

interface Presented extends ShownNotification {
  identifier: string;
  hostId: string;
}

function shownNotification(identifier: string, data: unknown) {
  const { hostId, sessionId, kind, at } = (data ?? {}) as Record<
    string,
    unknown
  >;
  const known = PUSH_NOTIFICATION_KINDS.find((entry) => entry === kind);
  if (
    !known ||
    typeof hostId !== "string" ||
    typeof sessionId !== "string" ||
    typeof at !== "string"
  ) {
    return [];
  }
  return [{ identifier, hostId, sessionId, kind: known, at }];
}

async function presentedNotifications(): Promise<Presented[]> {
  const presented = await getPresentedNotificationsAsync();
  return presented.flatMap(({ request }) =>
    shownNotification(request.identifier, request.content.data),
  );
}

async function withdrawForHost(hostId: string, shown: readonly Presented[]) {
  const connection = hostConnection(hostId);
  const [inbox, attention] = await Promise.all([
    connection.request("inbox.list"),
    connection.request("attention.list"),
  ]);
  const visits = new Map(
    attention.map((entry) => [entry.sessionId, entry.lastVisitedAt]),
  );
  await Promise.all(
    shown
      .filter((entry) =>
        notificationSettled(entry, inbox, visits.get(entry.sessionId) ?? null),
      )
      .map((entry) => dismissNotificationAsync(entry.identifier)),
  );
}

/** Takes back notifications whose question was answered or whose result was seen elsewhere. */
export async function withdrawSettledNotifications() {
  const shown = await presentedNotifications();
  const paired = hosts.getSnapshot().map((host) => host.hostId);
  await Promise.allSettled(
    paired.flatMap((hostId) => {
      const own = shown.filter((entry) => entry.hostId === hostId);
      return own.length > 0 ? [withdrawForHost(hostId, own)] : [];
    }),
  );
}
