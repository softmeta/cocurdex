import type {
  AssistantAutonomy,
  PersonalAgentToolProfile,
} from "@cocurdex/shared";

export interface PersonalAgentRow {
  id: string;
  roleId: string;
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
  autonomyNoticeAt: string | null;
  /** Results, reminders, and events are handled in a thread of their own. */
  background: boolean;
  backgroundSessionId: string | null;
  queuePausedAt: string | null;
  queueLimit: number;
  relayRoleIds: string[];
}

export interface PersonalAgentRepository {
  list(): PersonalAgentRow[];
  getById(id: string): PersonalAgentRow | null;
  findByRole(roleId: string): PersonalAgentRow | null;
  findByHomeSession(sessionId: string): PersonalAgentRow | null;
  findByBackgroundSession(sessionId: string): PersonalAgentRow | null;
  getDefault(): PersonalAgentRow | null;
  upsert(agent: PersonalAgentRow): void;
  delete(id: string): void;
}
