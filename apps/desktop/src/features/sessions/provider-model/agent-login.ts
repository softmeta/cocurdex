import { type AgentId, isAcpRegistryAgentId } from "@windilo/shared";
import { getAgentDisplayLabel } from "../session-agent-state";

export function getAgentLoginLabel(agentId: AgentId | undefined) {
  return agentId && isAcpRegistryAgentId(agentId)
    ? getAgentDisplayLabel(agentId)
    : null;
}
