import {
  type AgentRequestRecord,
  type AgentRoleRecord,
  agentRequestNoticeMessageId,
  type FollowUpRecord,
  type HostPrincipal,
  type MessageRecord,
  type RoutineRunRecord,
  type SaveAgentRolePayload,
  type SendSessionCommand,
  type SessionRecord,
  type UpdateSessionRuntimePayload,
  type UpdateSessionTitlePayload,
} from "@cocurdex/shared";
import { renderAgentRequestNotice } from "../agent-requests";
import { logDaemonDiagnostic } from "../diagnostics";
import { LOCAL_REQUEST_CONTEXT } from "../host-access";
import { type OutboxService, routineRunAlert } from "../outbox";
import type { RoutineService } from "../routines";
import type { DaemonState } from "../state";
import { followUpMessageId, renderFollowUpMessage } from "./follow-up-service";
import { personaRoleFromHomeThread } from "./persona-runtime";
import type { PersonalAgentService } from "./personal-agent-service";

export interface PersonaDeliveryBridgeDeps {
  state: Pick<DaemonState, "getSession" | "getAgentRole" | "data">;
  personalAgents: Pick<PersonalAgentService, "personaForSession">;
  routines: Pick<
    RoutineService,
    | "findBySession"
    | "get"
    | "sessionIds"
    | "delete"
    | "list"
    | "deleteForAgent"
  >;
  outbox: Pick<OutboxService, "alert">;
  saveAgentRole(payload: SaveAgentRolePayload): Promise<AgentRoleRecord>;
  updateSessionTitle(
    payload: UpdateSessionTitlePayload,
  ): Promise<SessionRecord | null>;
  applySessionRuntime(
    payload: UpdateSessionRuntimePayload,
    principal: HostPrincipal,
  ): Promise<SessionRecord>;
  removeSession(sessionId: string): Promise<void>;
  submitSessionMessage(command: SendSessionCommand): Promise<MessageRecord>;
}

export class PersonaDeliveryBridge {
  constructor(private readonly deps: PersonaDeliveryBridgeDeps) {}

  alertTarget(session: SessionRecord) {
    const persona = this.deps.personalAgents.personaForSession(session);
    const muted = persona
      ? (this.deps.state.data.personalAgents.getById(persona.id)?.mutedAt ??
        null)
      : null;
    return {
      sessionKind: session.sessionKind,
      personaMuted: muted !== null,
      routineDeliver:
        this.deps.routines.findBySession(session.id)?.deliver ?? null,
    };
  }

  async alertRoutineRun(run: RoutineRunRecord) {
    const alert = routineRunAlert(run);
    if (!alert || !run.sessionId || !run.finishedAt) return;
    await this.deps.outbox
      .alert(
        {
          sessionId: run.sessionId,
          kind: alert.kind,
          detail: alert.detail,
          requestId: null,
          at: run.finishedAt,
        },
        "routine",
      )
      .catch((error: unknown) =>
        logDaemonDiagnostic("warn", "outbox.alertFailed", { error }),
      );
  }

  async deleteRoutine(id: string, keepSessionId?: string) {
    const sessionIds = this.routineSessionIds(id);
    this.deps.routines.delete(id);
    for (const sessionId of sessionIds) {
      if (sessionId !== keepSessionId) await this.deps.removeSession(sessionId);
    }
  }

  private routineSessionIds(routineId: string) {
    const routine = this.deps.routines.get(routineId);
    const ids = new Set(this.deps.routines.sessionIds(routineId));
    if (routine?.sessionId) ids.add(routine.sessionId);
    return [...ids];
  }

  async removeRoutinesOf(agentId: string) {
    const sessionIds = this.deps.routines
      .list(agentId)
      .flatMap((routine) => this.routineSessionIds(routine.id));
    this.deps.routines.deleteForAgent(agentId);
    for (const sessionId of sessionIds)
      await this.deps.removeSession(sessionId);
  }

  async deliverFollowUp(followUp: FollowUpRecord) {
    const persona = this.deps.state.data.personalAgents.getById(
      followUp.agentId,
    );
    if (!persona)
      throw new Error(`Assistant ${followUp.agentId} was not found`);
    await this.deps.submitSessionMessage({
      sessionId: persona.homeSessionId,
      messageId: followUpMessageId(followUp.id),
      content: renderFollowUpMessage(followUp),
      delivery: "queue-after-run",
      origin: {
        kind: "followUp",
        followUpId: followUp.id,
        note: followUp.note,
        dueAt: followUp.dueAt,
      },
    });
  }

  async deliverAgentRequestNotice(request: AgentRequestRecord) {
    const session = await this.deps.state.getSession(request.sessionId);
    if (!session || session.archivedAt) return;
    const outcome = request.status === "done" ? "done" : "declined";
    await this.deps.submitSessionMessage({
      sessionId: request.sessionId,
      messageId: agentRequestNoticeMessageId(request.id),
      content: renderAgentRequestNotice(request),
      delivery: "queue-after-run",
      origin: {
        kind: "agentRequest",
        requestId: request.id,
        title: request.title,
        outcome,
      },
    });
  }

  async applyPersonaRole(
    agentId: string,
    homeSessionId: string,
    role: AgentRoleRecord,
  ) {
    const home = await this.deps.state.getSession(homeSessionId);
    if (home && home.title !== role.name) {
      await this.deps.updateSessionTitle({
        sessionId: homeSessionId,
        title: role.name,
      });
    }
    const { providerId, modelId } = role;
    if (!providerId || !modelId) {
      const adopted =
        home?.agentType === role.agentId
          ? personaRoleFromHomeThread(role, home.providerSnapshot)
          : null;
      if (adopted) await this.deps.saveAgentRole(adopted);
      return;
    }
    const routineSessionIds = this.deps.routines
      .list(agentId)
      .map((routine) => routine.sessionId);
    for (const sessionId of [homeSessionId, ...routineSessionIds]) {
      if (!sessionId) continue;
      const session = await this.deps.state.getSession(sessionId);
      if (!session || session.archivedAt) continue;
      if (session.agentType !== role.agentId) continue;
      if (
        session.providerSnapshot &&
        !personaRoleFromHomeThread(role, session.providerSnapshot)
      )
        continue;
      const apply = this.deps.applySessionRuntime(
        {
          sessionId,
          model: { providerId, modelId },
          runtime: {
            reasoningEffort: role.reasoningEffort,
            thinkingLevel: role.thinkingLevel,
            serviceTier: role.serviceTier,
            fastMode: role.fastMode,
          },
        },
        LOCAL_REQUEST_CONTEXT.principal,
      );
      if (sessionId === homeSessionId) {
        await apply;
      } else {
        await apply.catch((error: unknown) =>
          logDaemonDiagnostic("warn", "persona.routineRuntimeSyncFailed", {
            agentId,
            sessionId,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    }
  }

  async adoptHomeThreadRuntime(session: SessionRecord) {
    const persona = this.deps.state.data.personalAgents.findByHomeSession(
      session.id,
    );
    if (!persona) return;
    const role = await this.deps.state.getAgentRole(persona.roleId);
    if (!role || role.agentId !== session.agentType) return;
    const adopted = personaRoleFromHomeThread(role, session.providerSnapshot);
    if (adopted) await this.deps.saveAgentRole(adopted);
  }
}
