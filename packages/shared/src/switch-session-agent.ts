import { isChatSession } from "./chat-session";
import type { SessionRecord } from "./contracts";
import { isPersonalSession } from "./personal-agent";

/** Chats and assistants keep one agent; every other session can hand over between turns. */
export function supportsAgentSwitch(
  session: Pick<SessionRecord, "sessionKind" | "archivedAt">,
) {
  return (
    !isChatSession(session) &&
    !isPersonalSession(session) &&
    !session.archivedAt
  );
}
