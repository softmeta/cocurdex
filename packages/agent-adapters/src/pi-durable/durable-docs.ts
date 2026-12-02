import type { AgentRunPolicy } from "@cocurdex/agent-core";
import type {
  AgentPermissionMode,
  PersonalAgentToolProfile,
} from "@cocurdex/shared";
import { defineDoc } from "@earendil-works/pi-durable";

/**
 * What the daemon hands a conversation for its next run, committed with the input so a run the
 * Harness resumes after a restart renders the same prompt and enforces the same policy.
 */
export type CocurdexRunState = {
  sections: Record<string, string>;
  workspaceRoots: string[];
  policy: {
    allowedTools: string[] | null;
    blockedToolReason: string;
    requiredTool: { name: string; reminder: string } | null;
    /** Absent in runs stored before unattended runs were marked. */
    unattended?: boolean;
    /** Allow custom MCP tools with readOnlyHint: true when allowedTools is restricted. */
    allowReadOnlyMcpTools?: boolean;
  } | null;
  /** The session's permission mode for this run; absent (full access) in runs stored before it. */
  permissionMode?: AgentPermissionMode | null;
  /** Approval kinds the user allowed for the rest of the session. */
  approvedKinds?: string[];
  /** Whether this conversation belongs to a personal assistant session. */
  isPersonalSession?: boolean;
  /** Tool profile for personal assistants; defaults to "full". */
  personaToolProfile?: PersonalAgentToolProfile;
  /** Allowed skill names for personal assistants; null/undefined means all compatible skills. */
  personaAllowedSkills?: string[] | null;
};

export const CocurdexRunDoc = defineDoc<CocurdexRunState>({
  kind: "cocurdex.run",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "current",
  initial: () => ({ sections: {}, workspaceRoots: [], policy: null }),
  checkpointWhen: () => true,
});

/**
 * Ties a conversation to the provider state that names it. Conversation IDs count up per
 * store, so a recreated or different durable store can hold an unrelated conversation
 * under a stored ID; a session only resumes a conversation whose key matches its own.
 */
export const CocurdexBindingDoc = defineDoc<{ key: string | null }>({
  kind: "cocurdex.binding",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "current",
  initial: () => ({ key: null }),
  checkpointWhen: () => true,
});

export function runPolicyState(
  policy: AgentRunPolicy | null | undefined,
): CocurdexRunState["policy"] {
  if (!policy) return null;
  return {
    allowedTools: policy.allowedTools ? [...policy.allowedTools] : null,
    blockedToolReason: policy.blockedToolReason,
    requiredTool: policy.requiredTool ? { ...policy.requiredTool } : null,
    unattended: policy.unattended === true,
    allowReadOnlyMcpTools: policy.allowReadOnlyMcpTools === true,
  };
}
