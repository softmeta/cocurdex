import { type SessionRecord, supportsAgentSwitch } from "@cocurdex/shared";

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
