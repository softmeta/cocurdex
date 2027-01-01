import type { BackgroundReport } from "@cocurdex/shared";
import type { AgentToolRegistry } from "../tool-registry";

export interface BackgroundToolDependencies {
  reporting(sessionId: string): boolean;
  report(sessionId: string, report: BackgroundReport): void;
}

export function registerBackgroundTools(
  registry: AgentToolRegistry,
  deps: BackgroundToolDependencies,
) {
  registry.register({
    descriptor: {
      group: "background",
      name: "report",
      description:
        "Finish handling the events you were given. Call it exactly once, at the end. message is posted to the user's conversation with you as it is; leave it out when nothing is new for them.",
      inputSchema: {
        type: "object",
        properties: {
          message: {
            type: "string",
            description:
              "What the user reads, in their language: the outcome, what they must decide or review, and how sure it is",
          },
        },
        additionalProperties: false,
      },
    },
    isAvailable: (caller) => deps.reporting(caller.sessionId),
    execute: async (caller, input) => {
      const message =
        typeof input.message === "string" ? input.message.trim() : "";
      deps.report(caller.sessionId, { message: message || null });
      return { told: message !== "" };
    },
  });
}
