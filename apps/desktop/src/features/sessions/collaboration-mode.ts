import {
  type AgentId,
  isAgentId,
  supportsInSessionRuntimeAxis,
} from "@windilo/shared";

export function usesAgentAxisForCollaboration(agentType: unknown) {
  return (
    typeof agentType === "string" &&
    isAgentId(agentType) &&
    supportsInSessionRuntimeAxis(agentType as AgentId, "agent")
  );
}
