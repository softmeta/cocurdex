import { type AgentId, getAgentTraits } from "@windilo/shared";

export function shouldPersistProviderDefault(agentId: AgentId) {
  return getAgentTraits(agentId).modelCatalog === "app-providers";
}
