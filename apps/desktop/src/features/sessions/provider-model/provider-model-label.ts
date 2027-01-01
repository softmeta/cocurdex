import { type AgentId, getAgentTraits } from "@windilo/shared";

export function shouldShowProviderGroupLabels(agentId: AgentId) {
  return getAgentTraits(agentId).modelCatalog !== "agent";
}
