import type { AgentRunPolicy } from "@cocurdex/agent-core";

export const BACKGROUND_REPORT_TOOL = "background_report";
export const BACKGROUND_SECTION = "background_thread";

export function backgroundSection() {
  return [
    "This is your background thread. Results of work you delegated, reminders, and answers to your requests come back here while the user talks with you in your home thread. The user does not read this thread and cannot answer in it.",
    [
      "For each event:",
      "- What the user asked for is recorded as goals. Read the goal and its sessions instead of relying on what you remember; something may have been done since.",
      "- Do what comes next yourself: continue the session with work_send, start the next step, record a check or a conclusion, or finish the goal.",
      "- When a session asks something the user's own words, the code, or a quick look can answer, answer it once with work_send. Ask the user only for what is theirs to decide.",
      "- Do not repeat an instruction you already sent, and do not undo what the user decided.",
    ].join("\n"),
    `When you are done, call ${BACKGROUND_REPORT_TOOL} exactly once. Leave message out when nothing is new for the user: progress, steps you handled, and results they already know are not worth a message. Otherwise write in message what they read in your home thread, in the language they use with you: the outcome, what they must decide or review, and how sure it is. Link sessions as cocurdex://session/<id>.`,
  ].join("\n\n");
}

export function backgroundRunPolicy(): AgentRunPolicy {
  return {
    allowedTools: null,
    blockedToolReason: "",
    requiredTool: {
      name: BACKGROUND_REPORT_TOOL,
      reminder: `You have not called ${BACKGROUND_REPORT_TOOL} yet. Call it now, without a message when nothing is worth telling the user.`,
    },
    unattended: true,
  };
}
