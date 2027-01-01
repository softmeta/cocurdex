import type { ConnectionState } from "@windilo/client-runtime";
import type { SessionDetailConnection } from "@windilo/mobile/internal/session-detail/session-detail-store";
import type { SessionsConnection } from "@windilo/mobile/internal/sessions/sessions-store";
import type { WindiloDaemonEvent } from "@windilo/shared";
import { vi } from "vitest";

export function fakeConnection(results: Record<string, unknown[]>) {
  const eventListeners = new Set<(event: WindiloDaemonEvent) => void>();
  const stateListeners = new Set<(state: ConnectionState) => void>();
  let state = { status: "idle" } as ConnectionState;
  const request = vi.fn(async (method: string) => {
    const queue = results[method];
    const next = queue && queue.length > 1 ? queue.shift() : queue?.[0];
    if (next instanceof Error) throw next;
    return next;
  });
  const watched = new Map<string, number>();
  const connection = {
    request,
    watchSession(sessionId: string) {
      watched.set(sessionId, (watched.get(sessionId) ?? 0) + 1);
      return {
        ready: Promise.resolve(),
        release: () =>
          watched.set(sessionId, (watched.get(sessionId) ?? 1) - 1),
      };
    },
    getState: () => state,
    onEvent(listener: (event: WindiloDaemonEvent) => void) {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    },
    subscribeState(listener: (next: ConnectionState) => void) {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
  } as unknown as SessionsConnection & SessionDetailConnection;
  return {
    connection,
    request,
    emit: (event: WindiloDaemonEvent) => {
      for (const listener of eventListeners) listener(event);
    },
    setStatus(status: ConnectionState["status"]) {
      state = { ...state, status };
      for (const listener of stateListeners) listener(state);
    },
    listenerCount: () => eventListeners.size + stateListeners.size,
    watchCount: (sessionId: string) => watched.get(sessionId) ?? 0,
  };
}

export const calls = (request: ReturnType<typeof vi.fn>, method: string) =>
  request.mock.calls.filter(([name]) => name === method).length;
