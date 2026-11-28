import type {
  AgentRoleRecord,
  AgentThinkingLevel,
  CompatibleProviderModel,
  PersonalAgentRolePayload,
} from "@cocurdex/shared";

export function rolePayloadOf(
  role: AgentRoleRecord | PersonalAgentRolePayload,
): PersonalAgentRolePayload {
  return {
    name: role.name,
    description: role.description ?? null,
    instructions: role.instructions ?? null,
    skillIds: role.skillIds ?? null,
    avatar: role.avatar ?? null,
    agentId: role.agentId,
    providerId: role.providerId,
    modelId: role.modelId,
    modelName: role.modelName,
    permissionMode: role.permissionMode,
    sessionModeId: role.sessionModeId,
    reasoningEffort: role.reasoningEffort,
    serviceTier: role.serviceTier,
    fastMode: role.fastMode,
    thinkingLevel: role.thinkingLevel,
    openCodeAgent: role.openCodeAgent,
    openCodeVariant: role.openCodeVariant,
  };
}

export function withAssistantChoices(
  role: PersonalAgentRolePayload,
  choices: {
    name: string;
    selected: CompatibleProviderModel | undefined;
    thinkingLevel: AgentThinkingLevel | null;
  },
): PersonalAgentRolePayload {
  return {
    ...role,
    name: choices.name.trim() || role.name,
    providerId: choices.selected?.provider.id ?? role.providerId,
    modelId: choices.selected?.model.modelId ?? role.modelId,
    modelName: choices.selected?.model.name ?? role.modelName,
    thinkingLevel:
      choices.thinkingLevel === "default" ? null : choices.thinkingLevel,
  };
}
