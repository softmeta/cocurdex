import { defineExtension, defineTool } from "@earendil-works/pi-durable";

const MAX_HANDOFF_CHARS = 100_000;

/**
 * `history_handoff`: the agent ends its current context on purpose and continues in a fresh one
 * that starts with the text it wrote. Nothing is lost: earlier items stay readable through the
 * Cocurdex history tools.
 */
const historyHandoff = defineTool({
  name: "history_handoff",
  description:
    "Start a fresh context that begins with the text you write, and continue the task there. Use it when your context is long and mostly obsolete, before a new phase of the work. Write a complete continuation: the goal, the current state, decisions made and why, open items, and the files or sessions involved. Nothing you leave out is lost: afterwards find it with history_search and read it with history_read instead of guessing.",
  parameters: {
    type: "object",
    properties: {
      text: {
        type: "string",
        minLength: 1,
        maxLength: MAX_HANDOFF_CHARS,
        description: "What the next context needs to continue the work",
      },
    },
    required: ["text"],
    additionalProperties: false,
  },
  execute: async (args) => {
    const text = String((args as { text: string }).text);
    return {
      output: [
        {
          type: "text",
          text: "New context started; earlier history stays searchable.",
        },
      ],
      control: { handoff: text },
    };
  },
});

export const HistoryTools = defineExtension({
  name: "cocurdex-history-tools",
  tools: [historyHandoff],
});
