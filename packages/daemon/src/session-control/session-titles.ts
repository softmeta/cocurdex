import type {
  RefineSessionTitlePayload,
  SessionRecord,
  UpdateSessionTitlePayload,
} from "@cocurdex/shared";
import { logDaemonDiagnostic } from "../diagnostics";
import { generateProviderSessionTitle } from "../provider/session-title";
import type { ProviderCredentials } from "../provider-credentials";
import type { AgentRuntimeManager } from "../runtime";
import type { DaemonState } from "../state";

export interface SessionTitlesDeps {
  state: DaemonState;
  runtime: Pick<
    AgentRuntimeManager,
    "setSessionTitle" | "generateSessionTitle"
  >;
  credentials: Pick<ProviderCredentials, "readApiKey" | "forSession">;
}

/** Renames sessions, by hand or from a generated title, and keeps the agent's own title in step. */
export class SessionTitles {
  constructor(private readonly deps: SessionTitlesDeps) {}

  async update(payload: UpdateSessionTitlePayload) {
    const updatedSession = await this.deps.state.updateSessionTitle(
      payload.sessionId,
      payload.title,
      {
        expectedTitle: payload.expectedTitle,
        updatedAt: payload.updatedAt,
      },
    );
    if (!updatedSession || updatedSession.title !== payload.title) {
      return updatedSession;
    }
    try {
      await this.deps.runtime.setSessionTitle(payload.sessionId, payload.title);
    } catch (error) {
      logDaemonDiagnostic("warn", "[SessionTitle] Native sync failed", {
        error: error instanceof Error ? error.message : String(error),
        sessionId: payload.sessionId,
      });
    }
    return updatedSession;
  }

  /** Replaces a session's title with a generated one, unless someone renamed it meanwhile. */
  async refine(
    session: SessionRecord | null,
    payload: RefineSessionTitlePayload,
  ): Promise<SessionRecord | null> {
    if (!session || session.title !== payload.expectedTitle) {
      return session;
    }
    const title = await this.generate(session, payload);
    if (!title || title === payload.expectedTitle) {
      return session;
    }
    return this.update({
      sessionId: payload.sessionId,
      title,
      expectedTitle: payload.expectedTitle,
    });
  }

  private async generate(
    session: SessionRecord,
    payload: RefineSessionTitlePayload,
  ) {
    try {
      const runtimeTitle = await this.deps.runtime.generateSessionTitle(
        session.id,
        payload.message,
      );
      if (runtimeTitle !== undefined) return runtimeTitle;
    } catch (error) {
      logDaemonDiagnostic("info", "titleGeneration.skipped", {
        error: error instanceof Error ? error.message : String(error),
        sessionId: session.id,
      });
      return null;
    }
    return generateProviderSessionTitle(
      {
        state: this.deps.state,
        readApiKey: (providerId) =>
          this.deps.credentials.readApiKey(providerId),
        resolveSessionProvider: (target) =>
          this.deps.credentials.forSession(target),
      },
      session,
      payload,
    );
  }
}
