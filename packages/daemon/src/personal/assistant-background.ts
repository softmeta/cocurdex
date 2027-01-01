import crypto from "node:crypto";
import type { AssistantEventRepository, PersonalAgentRow } from "@cocurdex/db";
import {
  type AssistantBatch,
  type AssistantEvent,
  type BackgroundReport,
  type BackgroundSource,
  type MessageOrigin,
  type MessageRecord,
  runFailureKind,
  type SendSessionCommand,
} from "@cocurdex/shared";
import { logDaemonDiagnostic } from "../diagnostics";
import type { SessionTurnOutcome } from "../session-control/execution-types";

export const BACKGROUND_TIMING = {
  /** Events arriving this close together are handled in one turn. */
  gatherMs: 30_000,
  maxWaitMs: 150_000,
  retryMs: [60_000, 300_000],
  /** Without quota or a sign-in the events wait; the home thread would fail the same way. */
  exhaustedMs: 30 * 60_000,
} as const;

const MAX_ATTEMPTS = BACKGROUND_TIMING.retryMs.length + 1;

export interface AssistantBackgroundDeps {
  repository: AssistantEventRepository;
  persona(id: string): PersonalAgentRow | null;
  /** The thread to handle a batch in; a new one when the last has gone cold. */
  ensureSession(persona: PersonalAgentRow): Promise<string>;
  getMessage(id: string): Promise<MessageRecord | null>;
  hasActiveRun(sessionId: string): boolean;
  send(command: SendSessionCommand): Promise<unknown>;
  awaitTurn(sessionId: string): Promise<SessionTurnOutcome | null>;
  /** The assistant itself cannot sign in; asks the user once. */
  onCredential(persona: PersonalAgentRow): void;
  onTurn?(persona: PersonalAgentRow): void;
  /** Writes into the home thread and lets the user know. */
  post(
    persona: PersonalAgentRow,
    message: {
      id: string;
      content: string;
      origin: MessageOrigin;
      goalIssueId?: string | null;
    },
  ): Promise<void>;
  now?: () => Date;
  timing?: typeof BACKGROUND_TIMING;
}

/** When the events are due: urgent ones at once, others once it has been quiet for a moment. */
export function eventsDueAt(
  events: readonly Pick<AssistantEvent, "urgent" | "createdAt">[],
  timing: Pick<
    typeof BACKGROUND_TIMING,
    "gatherMs" | "maxWaitMs"
  > = BACKGROUND_TIMING,
) {
  if (events.length === 0) return null;
  const times = events.map((event) => Date.parse(event.createdAt));
  if (events.some((event) => event.urgent)) return Math.min(...times);
  return Math.min(
    Math.max(...times) + timing.gatherMs,
    Math.min(...times) + timing.maxWaitMs,
  );
}

export function backgroundSources(
  origins: readonly (MessageOrigin | null)[],
): BackgroundSource[] {
  const sources = new Map<string, BackgroundSource>();
  for (const origin of origins) {
    if (origin?.kind !== "delegation") continue;
    sources.set(origin.sessionId, {
      sessionId: origin.sessionId,
      title: origin.sessionTitle,
      outcome: origin.outcome,
      ...(origin.hostId ? { hostId: origin.hostId } : {}),
      ...(origin.hostName ? { hostName: origin.hostName } : {}),
    });
  }
  return [...sources.values()];
}

function batchContent(events: readonly AssistantEvent[], attempt: number) {
  return [
    ...(attempt > 1
      ? [
          "[An earlier attempt at these events ended before you reported. Part of it may have taken effect: look at the goals and sessions before repeating an instruction.]",
        ]
      : []),
    ...events.map((event, index) =>
      events.length > 1
        ? `Event ${index + 1} of ${events.length}, ${event.createdAt}:\n${event.content}`
        : event.content,
    ),
  ].join("\n\n");
}

/**
 * Handles what comes back to an assistant apart from the conversation with the user: events are
 * recorded first, gathered, and worked through in a thread of their own, one batch at a time.
 */
export class AssistantBackground {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private readonly busy = new Map<string, Promise<void>>();
  private readonly failures = new Map<string, string>();

  constructor(private readonly deps: AssistantBackgroundDeps) {}

  start() {
    this.running = true;
    this.pump();
  }

  async stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  knows(eventId: string) {
    return this.deps.repository.has(eventId);
  }

  /** False when this assistant handles events in its home thread. */
  handles(personaId: string) {
    return this.deps.persona(personaId)?.background === true;
  }

  add(event: Omit<AssistantEvent, "createdAt">) {
    this.deps.repository.insert({
      ...event,
      createdAt: this.now().toISOString(),
    });
    this.pump();
  }

  /** Tells the user a result that needs no thought, without waking a model. */
  async tell(
    event: Omit<AssistantEvent, "createdAt" | "urgent">,
    message: string,
  ) {
    const persona = this.deps.persona(event.personaId);
    if (!persona) return;
    await this.postOnce(persona, {
      id: event.id,
      content: message,
      origin: {
        kind: "background",
        sources: backgroundSources([event.origin]),
      },
      goalIssueId: event.goalIssueId,
    });
    this.deps.repository.insert(
      { ...event, urgent: false, createdAt: this.now().toISOString() },
      "done",
    );
  }

  /** Whether the session is in the middle of a batch and owes a report. */
  reporting(sessionId: string) {
    return this.deps.repository.batchForSession(sessionId) !== null;
  }

  report(sessionId: string, report: BackgroundReport) {
    const batch = this.deps.repository.batchForSession(sessionId);
    if (!batch) throw new Error("This session is not handling events");
    if (batch.report) throw new Error("These events already have a report");
    this.deps.repository.saveBatch({ ...batch, report });
  }

  sessionIds(personaId: string) {
    return this.deps.repository.sessionIds(personaId);
  }

  forgetPersona(personaId: string) {
    this.deps.repository.deleteByPersona(personaId);
  }

  async idle() {
    while (this.busy.size > 0) await Promise.all(this.busy.values());
  }

  private pump() {
    if (!this.running) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const now = this.now().getTime();
    let next: number | null = null;
    for (const personaId of this.deps.repository.waitingPersonas()) {
      if (this.busy.has(personaId)) continue;
      const due = this.dueAt(personaId);
      if (due === null) continue;
      if (due > now) {
        next = Math.min(next ?? due, due);
        continue;
      }
      const work = this.handleNext(personaId)
        .catch((error: unknown) =>
          logDaemonDiagnostic("warn", "assistant.backgroundFailed", {
            personaId,
            error: error instanceof Error ? error.message : String(error),
          }),
        )
        .finally(() => {
          this.busy.delete(personaId);
          this.pump();
        });
      this.busy.set(personaId, work);
    }
    if (next === null) return;
    this.timer = setTimeout(() => this.pump(), Math.max(next - now, 0));
    this.timer.unref?.();
  }

  private dueAt(personaId: string) {
    const open = this.deps.repository.openBatch(personaId);
    if (open) return open.retryAt ? Date.parse(open.retryAt) : 0;
    return eventsDueAt(
      this.deps.repository.pending(personaId),
      this.deps.timing,
    );
  }

  private async handleNext(personaId: string) {
    const { repository } = this.deps;
    const persona = this.deps.persona(personaId);
    if (!persona) {
      repository.deleteByPersona(personaId);
      return;
    }
    let batch = repository.openBatch(personaId);
    if (!batch) {
      const events = repository.pending(personaId);
      batch = {
        id: `background-${crypto.randomUUID()}`,
        personaId,
        sessionId: null,
        attempts: 0,
        retryAt: null,
        report: null,
        createdAt: this.now().toISOString(),
      };
      repository.open(
        batch,
        events.map((event) => event.id),
      );
    }
    try {
      await this.handle(persona, batch);
    } catch (error) {
      if (!this.running) return;
      await this.failed(persona, batch.id);
      throw error;
    }
  }

  private async handle(persona: PersonalAgentRow, opened: AssistantBatch) {
    const events = this.deps.repository.events(opened.id);
    if (!persona.background) return this.handOver(persona, opened, events);
    const batch = opened.report
      ? opened
      : await this.runTurn(persona, opened, events);
    if (!this.running) return;
    if (!batch?.report) return this.failed(persona, opened.id);
    if (batch.report.message) {
      await this.postOnce(persona, {
        id: `${batch.id}-post`,
        content: batch.report.message,
        origin: {
          kind: "background",
          sources: backgroundSources(events.map((event) => event.origin)),
        },
      });
    }
    this.finish(batch);
  }

  /** Sends the batch, or picks up the turn that already has it after a restart. */
  private async runTurn(
    persona: PersonalAgentRow,
    opened: AssistantBatch,
    events: readonly AssistantEvent[],
  ) {
    const messageId = (attempt: number) => `${opened.id}-${attempt}`;
    const sent =
      opened.attempts > 0 && opened.sessionId !== null && !opened.retryAt
        ? await this.deps.getMessage(messageId(opened.attempts))
        : null;
    if (sent) {
      if (!this.deps.hasActiveRun(sent.sessionId)) return this.current(opened);
      this.ended(persona, await this.deps.awaitTurn(sent.sessionId));
      return this.current(opened);
    }
    const resend =
      opened.attempts > 0 && opened.sessionId !== null && !opened.retryAt;
    const attempt = resend ? opened.attempts : opened.attempts + 1;
    const sessionId =
      resend && opened.sessionId
        ? opened.sessionId
        : await this.deps.ensureSession(persona);
    this.deps.repository.saveBatch({
      ...opened,
      attempts: attempt,
      sessionId,
      retryAt: null,
    });
    await this.deps.send({
      sessionId,
      messageId: messageId(attempt),
      content: batchContent(events, attempt),
      delivery: "start-new-run",
      origin: {
        kind: "background",
        sources: backgroundSources(events.map((event) => event.origin)),
      },
    });
    this.deps.onTurn?.(persona);
    this.ended(persona, await this.deps.awaitTurn(sessionId));
    return this.current(opened);
  }

  private ended(persona: PersonalAgentRow, outcome: SessionTurnOutcome | null) {
    if (outcome?.status === "failed") {
      this.failures.set(persona.id, outcome.error);
    } else {
      this.failures.delete(persona.id);
    }
  }

  private current(batch: AssistantBatch) {
    const open = this.deps.repository.openBatch(batch.personaId);
    return open?.id === batch.id ? open : null;
  }

  private async failed(persona: PersonalAgentRow, batchId: string) {
    const batch = this.deps.repository.openBatch(persona.id);
    if (batch?.id !== batchId) return;
    const attempts = Math.max(batch.attempts, 1);
    const error = this.failures.get(persona.id);
    const kind = error ? runFailureKind(error) : null;
    if (kind === "quota" || kind === "credential") {
      if (kind === "credential") this.deps.onCredential(persona);
      const { exhaustedMs } = this.deps.timing ?? BACKGROUND_TIMING;
      this.deps.repository.saveBatch({
        ...batch,
        attempts,
        retryAt: new Date(this.now().getTime() + exhaustedMs).toISOString(),
      });
      return;
    }
    if (attempts >= MAX_ATTEMPTS) {
      await this.handOver(
        persona,
        batch,
        this.deps.repository.events(batch.id),
      );
      return;
    }
    const wait = (this.deps.timing ?? BACKGROUND_TIMING).retryMs[attempts - 1];
    this.deps.repository.saveBatch({
      ...batch,
      attempts,
      retryAt: new Date(this.now().getTime() + (wait ?? 0)).toISOString(),
    });
  }

  /** The home thread takes the events the way it did before there was a background thread. */
  private async handOver(
    persona: PersonalAgentRow,
    batch: AssistantBatch,
    events: readonly AssistantEvent[],
  ) {
    for (const event of events) {
      await this.deps.send({
        sessionId: persona.homeSessionId,
        messageId: event.id,
        content: event.content,
        delivery: "queue-after-run",
        ...(event.origin ? { origin: event.origin } : {}),
      });
    }
    this.finish(batch);
  }

  private async postOnce(
    persona: PersonalAgentRow,
    message: {
      id: string;
      content: string;
      origin: MessageOrigin;
      goalIssueId?: string | null;
    },
  ) {
    if (await this.deps.getMessage(message.id)) return;
    await this.deps.post(persona, message);
  }

  private finish(batch: AssistantBatch) {
    this.deps.repository.finish(batch.id, this.now().toISOString());
  }

  private now() {
    return this.deps.now?.() ?? new Date();
  }
}
