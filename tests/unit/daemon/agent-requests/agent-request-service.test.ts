import { AgentRequestService } from "@cocurdex/daemon/internal/agent-requests/agent-request-service";
import type { AgentRequestRepository } from "@cocurdex/db";
import type { AgentRequestRecord } from "@cocurdex/shared";
import { afterEach, expect, it, vi } from "vitest";

function memoryRepository(rows: AgentRequestRecord[]): AgentRequestRepository {
  return {
    getById: (id) => rows.find((row) => row.id === id) ?? null,
    findOpen: (sessionId, key) =>
      rows.find(
        (row) =>
          row.sessionId === sessionId &&
          row.key === key &&
          row.status === "open",
      ) ?? null,
    listOpen: () => rows.filter((row) => row.status === "open"),
    listBySession: (sessionId) =>
      rows.filter((row) => row.sessionId === sessionId),
    listUnnotified: () =>
      rows.filter(
        (row) =>
          (row.status === "done" || row.status === "declined") &&
          row.notifiedAt === null,
      ),
    insert: (row) => void rows.push(row),
    close: (id, status, note, at) => {
      const index = rows.findIndex(
        (row) => row.id === id && row.status === "open",
      );
      if (index < 0) return false;
      rows[index] = { ...rows[index], status, note, resolvedAt: at };
      return true;
    },
    markNotified: (id, at) => {
      const index = rows.findIndex((row) => row.id === id);
      rows[index] = { ...rows[index], notifiedAt: at };
    },
  };
}

const signIn = {
  sessionId: "session-a",
  kind: "sign-in" as const,
  key: "mcp:linear",
  title: "Sign in to Linear",
  detail: "",
};

let service: AgentRequestService | null = null;

afterEach(() => {
  service?.stop();
  vi.useRealTimers();
});

it("keeps one open request per session and key, and files a new one once it closed", () => {
  service = new AgentRequestService({
    repository: memoryRepository([]),
    deliver: async () => {},
    announceChanged: () => {},
  });

  const first = service.create(signIn);
  const repeat = service.create({ ...signIn, title: "Log in to Linear" });
  const otherSession = service.create({ ...signIn, sessionId: "session-b" });

  expect(first.created).toBe(true);
  expect(repeat).toEqual({ request: first.request, created: false });
  expect(otherSession.created).toBe(true);

  service.withdraw(first.request.id, "session-a");
  expect(service.create(signIn).created).toBe(true);
});

it("tells the session the outcome exactly once, retrying a failed delivery, and never for a withdrawn request", async () => {
  vi.useFakeTimers({ now: new Date("2026-11-29T10:00:00.000Z") });
  const rows: AgentRequestRecord[] = [];
  const delivered: string[] = [];
  let failures = 1;
  service = new AgentRequestService({
    repository: memoryRepository(rows),
    deliver: async (request) => {
      if (failures-- > 0) throw new Error("session busy");
      delivered.push(`${request.id}:${request.status}:${request.note}`);
    },
    announceChanged: () => {},
  });
  service.start();
  const { request } = service.create(signIn);
  const { request: dropped } = service.create({ ...signIn, key: "other" });

  service.resolve({ id: request.id, outcome: "done", note: "signed in" });
  expect(() =>
    service?.resolve({ id: request.id, outcome: "declined" }),
  ).toThrow(expect.objectContaining({ reason: "agentRequest.notOpen" }));
  expect(() => service?.withdraw(dropped.id, "session-b")).toThrow(
    expect.objectContaining({ reason: "agentRequest.notFound" }),
  );
  service.withdraw(dropped.id, "session-a");

  await vi.advanceTimersByTimeAsync(0);
  expect(delivered).toEqual([]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(delivered).toEqual([`${request.id}:done:signed in`]);

  service.stop();
  service.start();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(delivered).toHaveLength(1);
});
