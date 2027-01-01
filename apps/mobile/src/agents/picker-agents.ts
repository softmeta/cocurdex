import type { AgentDescriptor, AgentId } from "@windilo/shared";

export function pickerAgents(
  agents: readonly AgentDescriptor[],
  selectedAgentId: AgentId | null,
): AgentDescriptor[] {
  return agents.filter(
    (agent) => agent.availability !== "missing" || agent.id === selectedAgentId,
  );
}
