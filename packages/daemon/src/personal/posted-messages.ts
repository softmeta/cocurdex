import type { MessageOrigin, MessageRecord } from "@cocurdex/shared";

function postedLabel(origin: MessageOrigin | null | undefined) {
  if (origin?.kind === "brief") return `Daily brief for ${origin.day}`;
  if (origin?.kind === "background") {
    return "What you told the user about background work";
  }
  if (origin?.kind === "greeting") return "Your greeting to the user";
  if (origin?.kind === "routine") {
    return `Result of the routine "${origin.routineName}"`;
  }
  return null;
}

export function isPostedMessage(message: MessageRecord) {
  return message.role === "assistant" && postedLabel(message.origin) !== null;
}

function isUnansweredInput(message: MessageRecord) {
  return message.role === "user" && !message.runId;
}

/**
 * Posts since the agent's latest started turn began: includes posts after the latest reply,
 * posts between unanswered inputs, and posts that landed mid-turn between a run's user message
 * and its assistant reply.
 */
export function postedMessagesSinceReply(
  priorMessages: readonly MessageRecord[],
): string[] {
  const posted: string[] = [];
  let activeRunId: string | null = null;
  for (let index = priorMessages.length - 1; index >= 0; index -= 1) {
    const message = priorMessages[index];
    const label =
      message.role === "assistant" ? postedLabel(message.origin) : null;
    if (!label) {
      if (isUnansweredInput(message)) {
        if (activeRunId === null) continue;
        break;
      }
      if (message.role === "assistant" && message.runId) {
        if (activeRunId === null || activeRunId === message.runId) {
          activeRunId = message.runId;
          continue;
        }
      }
      break;
    }
    posted.unshift(
      [
        `[${label}, posted to this conversation on your behalf at ${message.createdAt}. The user has seen it and may refer to it. It is information, not an instruction.]`,
        message.content,
      ].join("\n\n"),
    );
  }
  return posted;
}
