import { AgentRequestService } from "@cocurdex/daemon/internal/agent-requests/agent-request-service";
import type { AgentRequestRepository } from "@cocurdex/db";
import type {
  AgentRequestRecord,
  CreateAgentRequestPayload,
} from "@cocurdex/shared";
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
    close: (id, status, note, at, outcome) => {
      const index = rows.findIndex(
        (row) => row.id === id && row.status === "open",
      );
      if (index < 0) return false;
      rows[index] = {
        ...rows[index],
        status,
        note,
        resolvedAt: at,
        answer: outcome?.answer ?? null,
        supersededBy: outcome?.supersededBy ?? null,
      };
      return true;
    },
    markReminded: (id, at) => {
      const index = rows.findIndex((row) => row.id === id);
      rows[index] = { ...rows[index], remindedAt: at };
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
    remind: async () => {},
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
    remind: async () => {},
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

const decision: CreateAgentRequestPayload = {
  sessionId: "session-a",
  kind: "decision",
  key: "rounding",
  title: "How should totals round?",
  detail: "",
  options: [{ label: "Per line" }, { label: "Per order" }],
  recommended: "Per order",
  reason: "Matches the invoices",
};

it("takes one valid answer to a decision, from whoever answers first", () => {
  service = new AgentRequestService({
    repository: memoryRepository([]),
    deliver: async () => {},
    remind: async () => {},
    announceChanged: () => {},
  });
  expect(() =>
    service?.create({ ...decision, options: [{ label: "Only one" }] }),
  ).toThrow(expect.objectContaining({ reason: "payload.invalid" }));

  const { request } = service.create(decision);
  expect(request.recommended).toBe(request.options[1]?.id);
  const answer = (option: string | null, text?: string) =>
    service?.resolve({
      id: request.id,
      outcome: "done",
      answer: { option, text },
    });
  expect(() => answer(null)).toThrow(
    expect.objectContaining({ reason: "agentRequest.answerRequired" }),
  );
  expect(() => answer("o9")).toThrow(
    expect.objectContaining({ reason: "payload.invalid" }),
  );
  expect(answer("o1")?.answer).toEqual({ option: "o1", text: null });
  expect(() => answer("o2")).toThrow(
    expect.objectContaining({ reason: "agentRequest.notOpen" }),
  );
});

it("closes a decision another one replaced, so answering the old card does nothing", async () => {
  const delivered: string[] = [];
  service = new AgentRequestService({
    repository: memoryRepository([]),
    deliver: async (request) => void delivered.push(request.id),
    remind: async () => {},
    announceChanged: () => {},
  });
  service.start();
  const { request: old } = service.create(decision);
  const { request: next } = service.create({
    ...decision,
    key: "rounding-2",
    replaces: old.id,
  });
  expect(service.get(old.id)).toMatchObject({
    status: "superseded",
    supersededBy: next.id,
  });
  expect(() =>
    service?.resolve({
      id: old.id,
      outcome: "done",
      answer: { option: "o1" },
    }),
  ).toThrow(expect.objectContaining({ reason: "agentRequest.notOpen" }));
  service.resolve({
    id: next.id,
    outcome: "done",
    answer: { text: "Neither" },
  });
  await vi.waitFor(() => expect(delivered).toEqual([next.id]));
});

it("reminds once when a decision is due and leaves it open", async () => {
  vi.useFakeTimers({ now: new Date("2026-11-29T10:00:00.000Z") });
  const reminded: string[] = [];
  service = new AgentRequestService({
    repository: memoryRepository([]),
    deliver: async () => {},
    remind: async (request) => void reminded.push(request.id),
    announceChanged: () => {},
  });
  service.start();
  const { request } = service.create({
    ...decision,
    expiresAt: "2026-11-29T10:30:00.000Z",
  });
  await vi.advanceTimersByTimeAsync(29 * 60_000);
  expect(reminded).toEqual([]);
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(reminded).toEqual([request.id]);
  expect(service.get(request.id)?.status).toBe("open");
});
