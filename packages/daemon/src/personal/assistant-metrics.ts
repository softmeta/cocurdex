import type { AssistantCounterRepository } from "@cocurdex/db";
import {
  type AgentEvent,
  type AssistantMetric,
  assistantMetricsReport,
  getContextUsageTokens,
  isContextCompactionToolCall,
} from "@cocurdex/shared";
import { logDaemonDiagnostic } from "../diagnostics";

const DAY_MS = 24 * 60 * 60_000;
const DEFAULT_DAYS = 30;

export interface AssistantMetricsDeps {
  repository: AssistantCounterRepository;
  /** The assistant whose home thread this is. */
  personaOfHome(sessionId: string): string | null;
  now?: () => Date;
}

/** Counts how an assistant does, on this computer only. Losing a count must never cost the work. */
export class AssistantMetrics {
  /** Home turns that have not shown any output yet, by session. */
  private readonly awaiting = new Map<string, number>();

  constructor(private readonly deps: AssistantMetricsDeps) {}

  count(personaId: string | null | undefined, metric: AssistantMetric, by = 1) {
    if (!personaId) return;
    this.safely(() =>
      this.deps.repository.add(personaId, this.day(), metric, by),
    );
  }

  report(personaId: string, days = DEFAULT_DAYS) {
    const since = this.day(this.now().getTime() - (days - 1) * DAY_MS);
    return assistantMetricsReport(
      personaId,
      since,
      this.deps.repository.since(personaId, since),
    );
  }

  forgetPersona(personaId: string) {
    this.deps.repository.deleteByPersona(personaId);
  }

  onAgentEvent(event: AgentEvent) {
    switch (event.type) {
      case "run.updated":
        if (event.run.status === "running") this.turnStarted(event.sessionId);
        else this.awaiting.delete(event.sessionId);
        return;
      case "message.delta":
        this.firstOutput(event.sessionId);
        return;
      case "tool.started":
        this.firstOutput(event.toolCall.sessionId);
        return;
      case "tool.finished": {
        const { toolCall } = event;
        if (!isContextCompactionToolCall(toolCall)) return;
        const personaId = this.deps.personaOfHome(toolCall.sessionId);
        this.count(personaId, "compactions");
        this.count(
          personaId,
          "compactionMs",
          Math.max(
            0,
            Date.parse(toolCall.updatedAt) - Date.parse(toolCall.startedAt),
          ),
        );
        return;
      }
      case "usage.updated": {
        const tokens = getContextUsageTokens(event.usage);
        if (!tokens) return;
        const personaId = this.deps.personaOfHome(event.sessionId);
        if (!personaId) return;
        this.safely(() =>
          this.deps.repository.peak(
            personaId,
            this.day(),
            "contextTokensPeak",
            tokens,
          ),
        );
        return;
      }
      default:
    }
  }

  private turnStarted(sessionId: string) {
    if (this.awaiting.has(sessionId)) return;
    const personaId = this.deps.personaOfHome(sessionId);
    if (!personaId) return;
    this.awaiting.set(sessionId, this.now().getTime());
    this.count(personaId, "homeTurns");
  }

  private firstOutput(sessionId: string) {
    const startedAt = this.awaiting.get(sessionId);
    if (startedAt === undefined) return;
    this.awaiting.delete(sessionId);
    const personaId = this.deps.personaOfHome(sessionId);
    this.count(personaId, "firstOutputs");
    this.count(personaId, "firstOutputMs", this.now().getTime() - startedAt);
  }

  private safely(write: () => void) {
    try {
      write();
    } catch (error) {
      logDaemonDiagnostic("warn", "assistantMetrics.writeFailed", { error });
    }
  }

  private day(at = this.now().getTime()) {
    return new Date(at).toISOString().slice(0, 10);
  }

  private now() {
    return this.deps.now?.() ?? new Date();
  }
}
