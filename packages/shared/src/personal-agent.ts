import type { AgentRoleRecord, SaveAgentRolePayload } from "./agent-role";
import { isChatWorkspaceId } from "./chat-session";
import type { AgentId, SessionRecord } from "./contracts";
import { ReasonError } from "./errors";
import type { SupportedLocale } from "./locales";

export const PERSONAL_WORKSPACE_ID = "personal";
export const PERSONAL_AGENT_SOUL_MAX_LENGTH = 20_000;
export const PERSONAL_AGENT_USER_ADDRESS_MAX_LENGTH = 40;
export const PERSONAL_AGENT_RUNTIME_ID: AgentId = "pi";

export const PERSONAL_AGENT_TOOL_PROFILES = ["full", "delegated"] as const;
export type PersonalAgentToolProfile =
  (typeof PERSONAL_AGENT_TOOL_PROFILES)[number];

/**
 * How much an assistant does outside this computer without asking. `legacy` checks nothing: it is
 * where assistants from before levels existed stay until the user picks one.
 */
export const ASSISTANT_AUTONOMY = [
  "ask",
  "balanced",
  "auto",
  "legacy",
] as const;
export type AssistantAutonomy = (typeof ASSISTANT_AUTONOMY)[number];

export function normalizeAssistantAutonomy(
  value: string | null | undefined,
): AssistantAutonomy {
  return ASSISTANT_AUTONOMY.find((level) => level === value) ?? "legacy";
}

export const ASSISTANT_QUEUE_LIMIT = { min: 1, max: 10, default: 2 } as const;

/** Product skills that rely on work-session-only tools (`team_*`, `script_run_*`, `settings_*`). */
export const WORK_SESSION_ONLY_SKILL_NAMES = [
  "cocurdex-team",
  "cocurdex-script-run",
  "cocurdex-settings",
] as const;

const WORK_SESSION_ONLY_SKILL_SET: ReadonlySet<string> = new Set(
  WORK_SESSION_ONLY_SKILL_NAMES,
);

/** Local mutation/shell tools hidden when a personal assistant uses the "delegated" tool profile. */
export const PERSONAL_AGENT_DELEGATED_BLOCKED_TOOLS = [
  "bash",
  "powershell",
  "write",
  "edit",
] as const;

export function normalizePersonalAgentToolProfile(
  profile: string | null | undefined,
): PersonalAgentToolProfile {
  return profile === "delegated" ? "delegated" : "full";
}

export function normalizePersonalAgentAllowedSkills(
  skills: readonly string[] | null | undefined,
): string[] | null {
  if (skills === null || skills === undefined) return null;
  const cleaned = [
    ...new Set(
      skills
        .filter((name): name is string => typeof name === "string")
        .map((name) => name.trim())
        .filter((name) => name.length > 0),
    ),
  ];
  return cleaned;
}

export function isSkillAllowedForPersonalAssistant(
  skillName: string,
  allowedSkills: readonly string[] | null | undefined,
  privateSkillNames?: ReadonlySet<string>,
) {
  if (WORK_SESSION_ONLY_SKILL_SET.has(skillName)) return false;
  if (allowedSkills === null || allowedSkills === undefined) return true;
  if (privateSkillNames?.has(skillName)) return true;
  return allowedSkills.includes(skillName);
}

export interface PersonalAgentRecord {
  id: string;
  role: AgentRoleRecord;
  homeSessionId: string;
  soul: string | null;
  userAddress: string | null;
  toolProfile: PersonalAgentToolProfile;
  allowedSkills: string[] | null;
  isDefault: boolean;
  pinnedAt: string | null;
  mutedAt: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  autonomy: AssistantAutonomy;
  /** Set once the user has seen that levels exist; only matters while `autonomy` is `legacy`. */
  autonomyNoticeAt: string | null;
  background: boolean;
  queuePausedAt: string | null;
  queueLimit: number;
  /** Agent roles work may move to, in this order, when its agent runs out of quota. */
  relayRoleIds: string[];
}

export type PersonalAgentRolePayload = Omit<SaveAgentRolePayload, "id">;

export interface CreatePersonalAgentPayload {
  role: PersonalAgentRolePayload;
  soul?: string | null;
  userAddress?: string | null;
  toolProfile?: PersonalAgentToolProfile;
  allowedSkills?: string[] | null;
  autonomy?: AssistantAutonomy;
}

export interface GreetPersonalAgentPayload {
  id: string;
  locale?: SupportedLocale | null;
}

export interface UpdatePersonalAgentPayload {
  id: string;
  role?: PersonalAgentRolePayload;
  soul?: string | null;
  userAddress?: string | null;
  toolProfile?: PersonalAgentToolProfile;
  allowedSkills?: string[] | null;
  pinned?: boolean;
  muted?: boolean;
  sortOrder?: number;
  autonomy?: AssistantAutonomy;
  /** The user saw the note about levels and keeps the assistant as it is. */
  autonomyNoticeSeen?: boolean;
  background?: boolean;
  queuePaused?: boolean;
  queueLimit?: number;
  relayRoleIds?: string[];
}

export interface DraftPersonalAgentPayload {
  locale?: SupportedLocale | null;
}

export interface EnsureDefaultPersonalAgentPayload {
  locale?: SupportedLocale | null;
}

/** What the assistant everyone starts with is called until the user renames it. */
export const DEFAULT_ASSISTANT_NAMES: Record<SupportedLocale, string> = {
  "en-US": "Chief of Staff",
  "zh-CN": "总助",
};

export interface PersonalAgentDraft {
  role: PersonalAgentRolePayload;
  modelAvailable: boolean;
  userAddress?: string | null;
}

export interface DuplicatePersonalAgentPayload {
  id: string;
  name: string;
}

export function personalAgentRoleDraft(name: string): PersonalAgentRolePayload {
  return {
    name,
    agentId: PERSONAL_AGENT_RUNTIME_ID,
    providerId: null,
    modelId: null,
    modelName: null,
    permissionMode: null,
    sessionModeId: null,
    reasoningEffort: null,
    serviceTier: null,
    fastMode: null,
    thinkingLevel: null,
    openCodeAgent: null,
    openCodeVariant: null,
  };
}

export function assertPersonalAgentRuntime(agentId: AgentId) {
  if (agentId !== PERSONAL_AGENT_RUNTIME_ID) {
    throw new ReasonError(
      "personalAgent.runtimeFixed",
      `Personal agents run on ${PERSONAL_AGENT_RUNTIME_ID}, not ${agentId}`,
    );
  }
}

export function isPersonalWorkspaceId(workspaceId: string) {
  return workspaceId === PERSONAL_WORKSPACE_ID;
}

export function isFormWorkspaceId(workspaceId: string) {
  return isChatWorkspaceId(workspaceId) || isPersonalWorkspaceId(workspaceId);
}

export function isPersonalSession(session: Pick<SessionRecord, "sessionKind">) {
  return session.sessionKind === "personal";
}

export function normalizePersonalAgentSoul(soul: string | null | undefined) {
  const trimmed = soul?.trim().slice(0, PERSONAL_AGENT_SOUL_MAX_LENGTH);
  return trimmed || null;
}

export function normalizePersonalAgentUserAddress(
  address: string | null | undefined,
) {
  const trimmed = address
    ?.replace(/\s+/g, " ")
    .trim()
    .slice(0, PERSONAL_AGENT_USER_ADDRESS_MAX_LENGTH)
    .trim();
  return trimmed || null;
}

export function comparePersonalAgents(
  left: PersonalAgentRecord,
  right: PersonalAgentRecord,
) {
  if (left.isDefault !== right.isDefault) return left.isDefault ? -1 : 1;
  const leftPinned = left.pinnedAt !== null;
  if (leftPinned !== (right.pinnedAt !== null)) return leftPinned ? -1 : 1;
  if (left.sortOrder !== right.sortOrder)
    return left.sortOrder - right.sortOrder;
  return left.createdAt.localeCompare(right.createdAt);
}
