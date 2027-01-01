import type { PersonalAgentRecord } from "@cocurdex/shared";

/**
 * The user's assistants, starting them off with the default one. A host that cannot create it (an
 * older version, or a device that may only read) still shows its roster.
 */
export async function loadPersonalAgents(
  list: () => Promise<PersonalAgentRecord[]>,
  ensureDefault: () => Promise<PersonalAgentRecord[]>,
) {
  const agents = await list();
  if (agents.length > 0) return agents;
  return ensureDefault().catch(() => agents);
}
