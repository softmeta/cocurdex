import type { AgentRunPolicy } from "@cocurdex/agent-core";
import {
  type AgentId,
  type DelegatedWorkMode,
  getAgentTraits,
  PLAN_MODE_ID,
  type SessionRecord,
} from "@cocurdex/shared";
import { DelegationError } from "./work-targets";

const INSPECT_TOOLS = [
  "read",
  "grep",
  "find",
  "ls",
  "tool_search",
  "history_read",
  "history_search",
  "applications_list",
  "applications_tools",
  "applications_read",
  "memory_recall",
  "memory_show",
  "notes_list",
  "notes_read",
  "issues_list",
  "issues_read",
  "decks_list",
  "decks_read",
  "work_report",
];

const INSPECT_POLICY: AgentRunPolicy = {
  allowedTools: INSPECT_TOOLS,
  blockedToolReason:
    "This work only inspects, so this tool is not available. Describe the change you would make instead.",
  requiredTool: null,
  allowReadOnlyMcpTools: true,
};

/** What an instruction from the assistant may do in inspect work. Pi has no sandbox, so its tools are limited. */
export function inspectRunPolicy(agentType: AgentId): AgentRunPolicy | null {
  return agentType === "pi" ? INSPECT_POLICY : null;
}

/** Session settings that hold the agent to the mode; refuses agents that could ignore it. */
export function workModeSettings(
  agentType: AgentId,
  mode: DelegatedWorkMode,
): Partial<Pick<SessionRecord, "permissionMode" | "sessionModeId">> {
  if (mode === "edit") return {};
  const traits = getAgentTraits(agentType);
  if (mode === "plan") {
    if (traits.planMode) return { sessionModeId: PLAN_MODE_ID };
    throw new DelegationError(
      "mode_unsupported",
      `${agentType} has no plan mode. Pick an agent role that runs on another agent, or ask for a plan with inspect.`,
    );
  }
  if (agentType === "codex") return { permissionMode: "codex-read-only" };
  if (agentType === "pi") return {};
  throw new DelegationError(
    "mode_unsupported",
    `${agentType} cannot be held to read-only work. Pick an agent role that runs on Codex or Pi.`,
  );
}
