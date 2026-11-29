import {
  AGENT_ROLE_NAME_TAKEN,
  type AgentRoleRecord,
  assertPersonalAgentRuntime,
  isAgentId,
  isNameTaken,
  normalizeAgentRoleAvatar,
  normalizeAgentRoleDescription,
  normalizeAgentRoleName,
  ReasonError,
  type SaveAgentRolePayload,
  sameName,
} from "@cocurdex/shared";
import type { PersonalAgentService } from "../personal";
import type { DaemonState } from "../state";

export interface AgentRoleServiceDeps {
  state: Pick<
    DaemonState,
    "listAgentRoles" | "getAgentRole" | "saveAgentRole" | "deleteAgentRole"
  >;
  personalAgents: Pick<PersonalAgentService, "ownsRole" | "roleSaved">;
}

export class AgentRoleService {
  constructor(private readonly deps: AgentRoleServiceDeps) {}

  async list() {
    const roles = await this.deps.state.listAgentRoles();
    return roles.filter((role) => !this.deps.personalAgents.ownsRole(role.id));
  }

  get(id: string) {
    return this.deps.state.getAgentRole(id);
  }

  async save(payload: SaveAgentRolePayload): Promise<AgentRoleRecord> {
    const name = normalizeAgentRoleName(payload.name);
    if (!name) {
      throw new Error("Agent role name is required.");
    }
    if (!isAgentId(payload.agentId)) {
      throw new Error("Agent role adapter is invalid.");
    }
    if (payload.id && this.deps.personalAgents.ownsRole(payload.id)) {
      assertPersonalAgentRuntime(payload.agentId);
    }

    const now = new Date().toISOString();
    const existing = payload.id
      ? await this.deps.state.getAgentRole(payload.id)
      : null;
    const id = existing?.id ?? payload.id ?? crypto.randomUUID();
    if (
      !(existing && sameName(existing.name, name)) &&
      isNameTaken(name, await this.deps.state.listAgentRoles(), id)
    ) {
      throw new ReasonError(
        AGENT_ROLE_NAME_TAKEN,
        `An agent role or assistant named "${name}" already exists.`,
      );
    }
    const role: AgentRoleRecord = {
      id,
      name,
      agentId: payload.agentId,
      providerId: payload.providerId,
      modelId: payload.modelId,
      modelName: payload.modelName,
      permissionMode: payload.permissionMode,
      sessionModeId: payload.sessionModeId ?? null,
      reasoningEffort: payload.reasoningEffort,
      serviceTier: payload.serviceTier,
      fastMode: payload.fastMode,
      thinkingLevel: payload.thinkingLevel,
      openCodeAgent: payload.openCodeAgent,
      openCodeVariant: payload.openCodeVariant,
      description:
        payload.description === undefined
          ? (existing?.description ?? null)
          : normalizeAgentRoleDescription(payload.description),
      instructions:
        payload.instructions === undefined
          ? (existing?.instructions ?? null)
          : payload.instructions,
      skillIds:
        payload.skillIds === undefined
          ? (existing?.skillIds ?? null)
          : payload.skillIds,
      avatar:
        payload.avatar === undefined
          ? (existing?.avatar ?? null)
          : normalizeAgentRoleAvatar(payload.avatar),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    await this.deps.state.saveAgentRole(role);
    await this.deps.personalAgents.roleSaved(role);
    return role;
  }

  async delete(id: string) {
    if (this.deps.personalAgents.ownsRole(id)) {
      throw new ReasonError(
        "personalAgent.roleDelete",
        "Delete the personal agent instead of its role",
      );
    }
    await this.deps.state.deleteAgentRole(id);
  }
}
