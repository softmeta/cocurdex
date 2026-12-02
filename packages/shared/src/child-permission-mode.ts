import { getFallbackAgentPermissionModes } from "./agent-permission-modes";
import type {
  AgentId,
  AgentPermissionMode,
  AgentPermissionModeOption,
  AgentPermissionModeRisk,
} from "./contracts";

const RISK_RANK: Record<AgentPermissionModeRisk, number> = {
  normal: 0,
  elevated: 1,
  dangerous: 2,
};

export interface PermissionModeSide {
  agentId: AgentId;
  permissionMode: AgentPermissionMode | null;
  /** The agent's live options; the agent's built-in options are added. */
  options: readonly AgentPermissionModeOption[];
}

export interface ChildPermissionMode {
  permissionMode: AgentPermissionMode | null;
  /** The mode applied when the requested one was riskier than the parent's. */
  limitedTo: AgentPermissionMode | null;
}

function optionsOf(side: PermissionModeSide) {
  const options = [...side.options];
  for (const fallback of getFallbackAgentPermissionModes(side.agentId)) {
    if (!options.some((option) => option.id === fallback.id)) {
      options.push(fallback);
    }
  }
  return options;
}

/** A mode the options do not rank counts as `unknown`. */
function rankOf(
  options: readonly AgentPermissionModeOption[],
  mode: AgentPermissionMode | null,
  unknown: AgentPermissionModeRisk,
) {
  const option = mode
    ? options.find((candidate) => candidate.id === mode)
    : options[0];
  return RISK_RANK[option?.risk ?? unknown];
}

/**
 * The permission mode a child session (a teammate, a script agent) runs with: what its role asks
 * for, lowered to the riskiest mode of the child's agent that does not exceed the parent's risk, so
 * spawning cannot escalate past the session that spawned it.
 */
export function childPermissionMode(
  parent: PermissionModeSide,
  child: PermissionModeSide,
): ChildPermissionMode {
  const ceiling = rankOf(optionsOf(parent), parent.permissionMode, "normal");
  return capPermissionMode(child, ceiling);
}

/**
 * The permission mode a session of a workspace the user has not trusted runs with: its own mode
 * when that is normal-risk, otherwise the agent's normal-risk mode, so a folder's instructions
 * cannot run commands or edit files without the user approving them.
 */
export function untrustedPermissionMode(
  side: PermissionModeSide,
): ChildPermissionMode {
  return capPermissionMode(side, RISK_RANK.normal);
}

function capPermissionMode(
  child: PermissionModeSide,
  ceiling: number,
): ChildPermissionMode {
  const unchanged = { permissionMode: child.permissionMode, limitedTo: null };
  const childOptions = optionsOf(child);
  if (childOptions.length === 0) return unchanged;
  if (rankOf(childOptions, child.permissionMode, "dangerous") <= ceiling) {
    return unchanged;
  }
  let limitedTo: AgentPermissionModeOption | null = null;
  for (const option of childOptions) {
    const rank = RISK_RANK[option.risk];
    if (rank > ceiling) continue;
    if (!limitedTo || rank > RISK_RANK[limitedTo.risk]) limitedTo = option;
  }
  const applied = limitedTo?.id ?? childOptions[0].id;
  return { permissionMode: applied, limitedTo: applied };
}
