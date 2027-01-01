import { type SessionRecord, supportsAgentSwitch } from "@windilo/shared";

export function canSwitchSessionAgent(
  session: SessionRecord,
  displayStatus: SessionRecord["status"] | undefined,
) {
  return (
    supportsAgentSwitch(session) &&
    session.status !== "running" &&
    displayStatus !== "running"
  );
}
