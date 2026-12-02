import crypto from "node:crypto";
import type { AgentRequestRepository } from "@cocurdex/db";
import {
  AGENT_REQUEST_KINDS,
  AGENT_REQUEST_LIMITS,
  type AgentRequestRecord,
  type CreateAgentRequestPayload,
  ReasonError,
  type ResolveAgentRequestPayload,
} from "@cocurdex/shared";
import { logDaemonDiagnostic } from "../diagnostics";

const RETRY_MS = 60_000;

export interface AgentRequestServiceDeps {
  repository: AgentRequestRepository;
  deliver(request: AgentRequestRecord): Promise<void>;
  announceChanged(): void;
  now?: () => Date;
}

function bounded(value: string, limit: number, field: string) {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new ReasonError("payload.invalid", `The ${field} cannot be empty.`);
  }
  if (trimmed.length > limit) {
    throw new ReasonError(
      "payload.invalid",
      `The ${field} is longer than ${limit} characters.`,
    );
  }
  return trimmed;
}

export function renderAgentRequestNotice(request: AgentRequestRecord) {
  const outcome =
    request.status === "done"
      ? "The user completed it."
      : "The user declined it; do not file it again unless they ask.";
  return [
    `[Request you filed at ${request.createdAt}: "${request.title}". ${outcome} The user did not write this message: continue the work that waited on it, and tell the user only what is worth telling.]`,
    ...(request.note ? [`Their note: ${request.note}`] : []),
  ].join("\n");
}

export class AgentRequestService {
  private retry: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private notifying: Promise<void> | null = null;
  private notifyAgain = false;

  constructor(private readonly deps: AgentRequestServiceDeps) {}

  start() {
    this.running = true;
    void this.notifyPending();
  }

  stop() {
    this.running = false;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
  }

  get(id: string) {
    return this.deps.repository.getById(id);
  }

  listOpen() {
    return this.deps.repository.listOpen();
  }

  listForSession(sessionId: string) {
    return this.deps.repository.listBySession(sessionId);
  }

  /** Files a request, or returns the one this session already has open under the same key. */
  create(payload: CreateAgentRequestPayload) {
    if (!AGENT_REQUEST_KINDS.includes(payload.kind)) {
      throw new ReasonError("payload.invalid", "Unknown request kind.");
    }
    const key = bounded(payload.key, AGENT_REQUEST_LIMITS.key, "request key");
    const existing = this.deps.repository.findOpen(payload.sessionId, key);
    if (existing) return { request: existing, created: false };
    const request: AgentRequestRecord = {
      id: crypto.randomUUID(),
      sessionId: payload.sessionId,
      kind: payload.kind,
      key,
      title: bounded(payload.title, AGENT_REQUEST_LIMITS.title, "title"),
      detail: payload.detail.trim().slice(0, AGENT_REQUEST_LIMITS.detail),
      status: "open",
      note: null,
      createdAt: this.now().toISOString(),
      resolvedAt: null,
      notifiedAt: null,
    };
    this.deps.repository.insert(request);
    this.deps.announceChanged();
    return { request, created: true };
  }

  /** Completes or declines an open request; its outcome then reaches the asking session once. */
  resolve(payload: ResolveAgentRequestPayload) {
    if (payload.outcome !== "done" && payload.outcome !== "declined") {
      throw new ReasonError("payload.invalid", "Unknown request outcome.");
    }
    const note = payload.note?.trim()
      ? bounded(payload.note, AGENT_REQUEST_LIMITS.note, "note")
      : null;
    this.close(payload.id, payload.outcome, note);
    void this.notifyPending();
    return this.deps.repository.getById(payload.id) as AgentRequestRecord;
  }

  /** The asking session takes back its own open request, for example once it found another way. */
  withdraw(id: string, sessionId: string) {
    const request = this.deps.repository.getById(id);
    if (!request || request.sessionId !== sessionId) {
      throw new ReasonError(
        "agentRequest.notFound",
        `Request ${id} was not found`,
      );
    }
    this.close(id, "withdrawn", null);
    return this.deps.repository.getById(id) as AgentRequestRecord;
  }

  private close(
    id: string,
    status: "done" | "declined" | "withdrawn",
    note: string | null,
  ) {
    const request = this.deps.repository.getById(id);
    if (!request) {
      throw new ReasonError(
        "agentRequest.notFound",
        `Request ${id} was not found`,
      );
    }
    const closed = this.deps.repository.close(
      id,
      status,
      note,
      this.now().toISOString(),
    );
    if (!closed) {
      throw new ReasonError(
        "agentRequest.notOpen",
        `Request ${id} is already ${request.status}`,
      );
    }
    this.deps.announceChanged();
  }

  private notifyPending(): Promise<void> {
    if (this.notifying) {
      this.notifyAgain = true;
      return this.notifying;
    }
    const run = this.drainPending().finally(() => {
      this.notifying = null;
      if (this.notifyAgain && this.running) {
        this.notifyAgain = false;
        void this.notifyPending();
      } else {
        this.notifyAgain = false;
      }
    });
    this.notifying = run;
    return run;
  }

  private async drainPending() {
    let failed = false;
    for (const request of this.deps.repository.listUnnotified()) {
      if (!this.running) return;
      try {
        await this.deps.deliver(request);
        this.deps.repository.markNotified(request.id, this.now().toISOString());
      } catch (error) {
        failed = true;
        logDaemonDiagnostic("warn", "agentRequest.notifyFailed", {
          requestId: request.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (failed && this.running && !this.retry) {
      this.retry = setTimeout(() => {
        this.retry = null;
        void this.notifyPending();
      }, RETRY_MS);
      this.retry.unref?.();
    }
  }

  private now() {
    return this.deps.now?.() ?? new Date();
  }
}
