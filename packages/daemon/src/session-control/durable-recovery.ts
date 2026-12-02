import {
  abortDurableConversations,
  type DurableInFlightInput,
  listDurableInFlightInputs,
  prepareDurableHostForRecovery,
} from "@cocurdex/agent-adapters";
import {
  type AgentRuntimeProviderConfig,
  type AgentToolDescriptor,
  type MessageRecord,
  resumesDurablePiTurn,
  type SessionRecord,
} from "@cocurdex/shared";
import type { AgentCatalog } from "../agents";
import { logDaemonDiagnostic } from "../diagnostics";
import type { ProviderCredentials } from "../provider-credentials";
import type { DaemonState, InterruptedDurableTurn } from "../state";
import type { SessionCommandQueue } from "./commands";
import type {
  SessionExecutionContext,
  SessionRuntimeMessage,
} from "./execution-types";
import type { SessionRunCoordinator } from "./run-coordinator";

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

export interface DurableTurnRecoveryDeps {
  state: Pick<
    DaemonState,
    | "userDataPath"
    | "takeInterruptedDurableTurns"
    | "getMessageById"
    | "getSession"
  >;
  agents: Pick<AgentCatalog, "ensureAvailable">;
  providerCredentials: Pick<ProviderCredentials, "forSession">;
  sessionCommands: SessionCommandQueue;
  runs: Pick<SessionRunCoordinator, "hasActiveRun">;
  isStopping(): boolean;
  getSessionExecutionContext(
    sessionId: string,
  ): Promise<SessionExecutionContext>;
  refreshSessionWorkingPath(
    payload: SessionRuntimeMessage,
  ): Promise<SessionRuntimeMessage>;
  startSessionRun(
    payload: SessionRuntimeMessage,
    userMessage: MessageRecord,
    providerConfig: AgentRuntimeProviderConfig | null,
  ): Promise<unknown>;
  agentToolDescriptors?(): readonly AgentToolDescriptor[];
}

export class DurableTurnRecovery {
  constructor(private readonly deps: DurableTurnRecoveryDeps) {}

  async resumeAll() {
    for (const turn of await this.interruptedTurns()) {
      if (this.deps.isStopping()) return;
      await this.deps.sessionCommands
        .run(turn.sessionId, () => this.resumeTurn(turn))
        .catch((error: unknown) =>
          logDaemonDiagnostic("warn", "session.durableResumeFailed", {
            sessionId: turn.sessionId,
            error: errorMessage(error, "Unknown agent runtime error"),
          }),
        );
    }
  }

  private async interruptedTurns() {
    const turns = new Map<string, InterruptedDurableTurn>();
    for (const turn of await this.deps.state.takeInterruptedDurableTurns()) {
      turns.set(turn.sessionId, turn);
    }
    const userDataPath = this.deps.state.userDataPath;
    if (!userDataPath) return [...turns.values()];
    try {
      const providerConfigs: AgentRuntimeProviderConfig[] = [];
      for (const turn of turns.values()) {
        const session = await this.deps.state.getSession(turn.sessionId);
        if (!session || !this.resumesTurn(session)) continue;
        const config = await this.deps.providerCredentials
          .forSession(session)
          .catch(() => null);
        if (config) providerConfigs.push(config);
      }
      await prepareDurableHostForRecovery(userDataPath, {
        toolDescriptors: this.deps.agentToolDescriptors?.(),
        providerConfigs,
      });
      const abandoned: DurableInFlightInput["conversationId"][] = [];
      for (const input of await listDurableInFlightInputs(userDataPath)) {
        const message = await this.deps.state.getMessageById(input.requestId);
        const session = message
          ? await this.deps.state.getSession(message.sessionId)
          : null;
        if (!message || !session || !this.resumesTurn(session)) {
          abandoned.push(input.conversationId);
          if (message) turns.delete(message.sessionId);
          continue;
        }
        turns.set(message.sessionId, {
          sessionId: message.sessionId,
          triggerMessageId: message.id,
        });
      }
      await abortDurableConversations(userDataPath, abandoned);
    } catch (error) {
      logDaemonDiagnostic("warn", "session.durableInspectFailed", {
        error: errorMessage(error, "Unknown durable harness error"),
      });
    }
    return [...turns.values()];
  }

  private resumesTurn(session: SessionRecord) {
    return !session.archivedAt && resumesDurablePiTurn(session);
  }

  private async resumeTurn(turn: InterruptedDurableTurn) {
    if (this.deps.runs.hasActiveRun(turn.sessionId)) return;
    const message = await this.deps.state.getMessageById(turn.triggerMessageId);
    if (!message || message.sessionId !== turn.sessionId) return;
    const session = await this.deps.state.getSession(turn.sessionId);
    if (!session || !this.resumesTurn(session)) return;
    const payload: SessionRuntimeMessage = {
      messageId: message.id,
      createdAt: message.createdAt,
      content: message.content,
      attachments: message.attachments,
      delivery: "start-new-run",
      ...(message.origin ? { origin: message.origin } : {}),
      ...(await this.deps.getSessionExecutionContext(turn.sessionId)),
    };
    const providerConfig = await this.deps.providerCredentials.forSession(
      payload.session,
    );
    await this.deps.agents.ensureAvailable(payload.session.agentType);
    const refreshed = await this.deps.refreshSessionWorkingPath(payload);
    logDaemonDiagnostic("info", "session.durableResumed", {
      sessionId: turn.sessionId,
    });
    await this.deps.startSessionRun(refreshed, message, providerConfig);
  }
}
