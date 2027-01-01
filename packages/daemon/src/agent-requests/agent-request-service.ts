import crypto from "node:crypto";
import type { AgentRequestRepository } from "@cocurdex/db";
import {
  AGENT_REQUEST_KINDS,
  AGENT_REQUEST_LIMITS,
  type AgentRequestAnswer,
  type AgentRequestKind,
  type AgentRequestOption,
  type AgentRequestRecord,
  agentRequestAnswerText,
  type CreateAgentRequestPayload,
  ReasonError,
  type ResolveAgentRequestPayload,
} from "@cocurdex/shared";
import { logDaemonDiagnostic } from "../diagnostics";

const RETRY_MS = 60_000;

export interface AgentRequestServiceDeps {
  repository: AgentRequestRepository;
  deliver(request: AgentRequestRecord): Promise<void>;
  /** Tells the user about a request whose time is nearly up. */
  remind(request: AgentRequestRecord): Promise<void>;
  /** Runs before the outcome reaches the agent. */
  onResolved?(request: AgentRequestRecord): void;
  onCreated?(request: AgentRequestRecord): void;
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

function requestOptions(
  kind: AgentRequestKind,
  options: CreateAgentRequestPayload["options"],
): AgentRequestOption[] {
  if (!options?.length) return [];
  const { maxOptions } = AGENT_REQUEST_LIMITS;
  const minOptions = kind === "approval" ? 1 : AGENT_REQUEST_LIMITS.minOptions;
  if (options.length < minOptions || options.length > maxOptions) {
    throw new ReasonError(
      "payload.invalid",
      `Offer ${minOptions} to ${maxOptions} options.`,
    );
  }
  return options.map((option, index) => ({
    id: option.id ?? `o${index + 1}`,
    label: bounded(option.label, AGENT_REQUEST_LIMITS.optionLabel, "option"),
    detail:
      option.detail?.trim().slice(0, AGENT_REQUEST_LIMITS.optionDetail) || null,
  }));
}

function requestAnswer(
  request: AgentRequestRecord,
  payload: ResolveAgentRequestPayload,
): AgentRequestAnswer | null {
  if (payload.outcome !== "done") return null;
  const option = payload.answer?.option ?? null;
  const text = payload.answer?.text?.trim()
    ? bounded(payload.answer.text, AGENT_REQUEST_LIMITS.note, "answer")
    : null;
  if (option && !request.options.some((item) => item.id === option)) {
    throw new ReasonError("payload.invalid", "That option is not offered.");
  }
  const chosen =
    option !== null || (request.kind !== "approval" && text !== null);
  if (request.options.length > 0 && !chosen) {
    throw new ReasonError(
      "agentRequest.answerRequired",
      "Pick an option or write an answer.",
    );
  }
  return option || text ? { option, text } : null;
}

function noticeOutcome(request: AgentRequestRecord) {
  const answer = agentRequestAnswerText(request);
  if (request.kind === "approval") {
    return request.status === "done"
      ? `The user approved it (${answer}). Call applications_call again with exactly the same arguments; anything else needs a new approval.`
      : "The user declined it. Do not make this call or a variation of it unless they ask.";
  }
  if (request.status === "done") {
    return answer ? `The user decided: ${answer}.` : "The user completed it.";
  }
  return request.kind === "decision"
    ? "The user does not want to decide this; go on without it or leave it."
    : "The user declined it; do not file it again unless they ask.";
}

export function renderAgentRequestNotice(request: AgentRequestRecord) {
  const outcome = noticeOutcome(request);
  return [
    `[Request you filed at ${request.createdAt}: "${request.title}". ${outcome} The user did not write this message: continue the work that waited on it, and tell the user only what is worth telling.]`,
    ...(request.note ? [`Their note: ${request.note}`] : []),
  ].join("\n");
}

export class AgentRequestService {
  private retry: ReturnType<typeof setTimeout> | null = null;
  private reminder: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private notifying: Promise<void> | null = null;
  private notifyAgain = false;

  constructor(private readonly deps: AgentRequestServiceDeps) {}

  start() {
    this.running = true;
    this.scheduleReminder();
    void this.notifyPending();
  }

  stop() {
    this.running = false;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    if (this.reminder) clearTimeout(this.reminder);
    this.reminder = null;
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
    const options = requestOptions(payload.kind, payload.options);
    if (payload.kind === "decision" && options.length === 0) {
      throw new ReasonError(
        "payload.invalid",
        "A decision needs options to choose from.",
      );
    }
    const replaced = payload.replaces
      ? this.ownRequest(payload.replaces, payload.sessionId)
      : null;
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
      options,
      recommended:
        options.find((option) => option.label === payload.recommended?.trim())
          ?.id ?? null,
      reason:
        payload.reason?.trim().slice(0, AGENT_REQUEST_LIMITS.reason) || null,
      answer: null,
      goalIssueId: payload.goalIssueId ?? null,
      expiresAt: this.expiry(payload.expiresAt),
      remindedAt: null,
      supersededBy: null,
      background: payload.background === true,
    };
    if (replaced) {
      this.close(replaced.id, "superseded", null, {
        supersededBy: request.id,
      });
    }
    this.deps.repository.insert(request);
    this.deps.onCreated?.(request);
    this.scheduleReminder();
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
    const open = this.require(payload.id);
    this.close(payload.id, payload.outcome, note, {
      answer: open.status === "open" ? requestAnswer(open, payload) : null,
    });
    const resolved = this.require(payload.id);
    this.deps.onResolved?.(resolved);
    void this.notifyPending();
    return resolved;
  }

  /** Takes back what nobody needs to answer any more, such as when its goal is closed. */
  withdrawForGoal(goalIssueId: string) {
    for (const request of this.listOpen()) {
      if (request.goalIssueId === goalIssueId) {
        this.close(request.id, "withdrawn", null);
      }
    }
  }

  /** The asking session takes back its own open request, for example once it found another way. */
  withdraw(id: string, sessionId: string) {
    this.ownRequest(id, sessionId);
    this.close(id, "withdrawn", null);
    return this.require(id);
  }

  private ownRequest(id: string, sessionId: string) {
    const request = this.deps.repository.getById(id);
    if (!request || request.sessionId !== sessionId) {
      throw new ReasonError(
        "agentRequest.notFound",
        `Request ${id} was not found`,
      );
    }
    return request;
  }

  private require(id: string) {
    const request = this.deps.repository.getById(id);
    if (!request) {
      throw new ReasonError(
        "agentRequest.notFound",
        `Request ${id} was not found`,
      );
    }
    return request;
  }

  private expiry(value: string | null | undefined) {
    if (!value) return null;
    const time = Date.parse(value);
    if (Number.isNaN(time) || time <= this.now().getTime()) {
      throw new ReasonError(
        "payload.invalid",
        "The deadline must be a future ISO 8601 time.",
      );
    }
    return new Date(time).toISOString();
  }

  private scheduleReminder() {
    if (this.reminder) clearTimeout(this.reminder);
    this.reminder = null;
    if (!this.running) return;
    const due = this.listOpen()
      .filter((request) => request.expiresAt && !request.remindedAt)
      .map((request) => Date.parse(request.expiresAt as string));
    if (due.length === 0) return;
    const wait = Math.max(Math.min(...due) - this.now().getTime(), 0);
    this.reminder = setTimeout(
      () => void this.remindDue(),
      Math.min(wait, RETRY_MS),
    );
    this.reminder.unref?.();
  }

  private async remindDue() {
    const now = this.now();
    for (const request of this.listOpen()) {
      if (!request.expiresAt || request.remindedAt) continue;
      if (Date.parse(request.expiresAt) > now.getTime()) continue;
      this.deps.repository.markReminded(request.id, now.toISOString());
      await this.deps.remind(request).catch((error: unknown) =>
        logDaemonDiagnostic("warn", "agentRequest.remindFailed", {
          requestId: request.id,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
    this.scheduleReminder();
  }

  private close(
    id: string,
    status: "done" | "declined" | "withdrawn" | "superseded",
    note: string | null,
    outcome?: {
      answer?: AgentRequestAnswer | null;
      supersededBy?: string | null;
    },
  ) {
    const request = this.require(id);
    const closed = this.deps.repository.close(
      id,
      status,
      note,
      this.now().toISOString(),
      outcome,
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
