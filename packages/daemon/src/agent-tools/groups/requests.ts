import {
  AGENT_REQUEST_KINDS,
  AGENT_REQUEST_LIMITS,
  type AgentRequestKind,
  type AgentRequestRecord,
  type AgentToolCallerContext,
  type CreateAgentRequestPayload,
} from "@cocurdex/shared";
import type { AgentToolRegistry } from "../tool-registry";

export interface RequestToolDependencies {
  create(payload: CreateAgentRequestPayload): {
    request: AgentRequestRecord;
    created: boolean;
  };
  withdraw(id: string, sessionId: string): AgentRequestRecord;
  listForSession(sessionId: string): AgentRequestRecord[];
}

const isNotSubagent = (caller: AgentToolCallerContext) =>
  caller.sessionKind !== "subagent";

function kindOf(value: unknown): AgentRequestKind {
  return AGENT_REQUEST_KINDS.find((kind) => kind === value) ?? "other";
}

export function registerRequestTools(
  registry: AgentToolRegistry,
  deps: RequestToolDependencies,
) {
  registry.register({
    descriptor: {
      group: "request",
      name: "file",
      deferred: true,
      description:
        "Ask the user to do something you cannot do yourself, such as signing in to a service, adding a provider or model, or installing a tool, without waiting for it. The request goes to the user's inbox and this call returns at once: keep working on whatever does not depend on it. When the user completes or declines it, a message with the outcome arrives in this conversation. Filing again with the same key while the request is open returns the open one.",
      inputSchema: {
        type: "object",
        properties: {
          kind: {
            type: "string",
            enum: [...AGENT_REQUEST_KINDS],
            description:
              "sign-in for a login or authorization, setup for something to install or configure, other otherwise",
          },
          key: {
            type: "string",
            description: `A stable name for what you need, such as mcp:linear or provider:openai, so a repeat does not file twice; at most ${AGENT_REQUEST_LIMITS.key} characters`,
          },
          title: {
            type: "string",
            description: `What the user should do, as a short imperative such as "Sign in to Linear"; at most ${AGENT_REQUEST_LIMITS.title} characters`,
          },
          detail: {
            type: "string",
            description: `Why you need it and how to do it; at most ${AGENT_REQUEST_LIMITS.detail} characters`,
          },
        },
        required: ["kind", "key", "title"],
        additionalProperties: false,
      },
    },
    isAvailable: isNotSubagent,
    execute: async (caller, input) => {
      const { request, created } = deps.create({
        sessionId: caller.sessionId,
        kind: kindOf(input.kind),
        key: String(input.key ?? ""),
        title: String(input.title ?? ""),
        detail: typeof input.detail === "string" ? input.detail : "",
      });
      return { ...request, alreadyOpen: !created };
    },
  });

  registry.register({
    descriptor: {
      group: "request",
      name: "list",
      deferred: true,
      readOnly: true,
      description:
        "List the requests this conversation filed, with their status: open, done, declined, or withdrawn.",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    },
    isAvailable: isNotSubagent,
    execute: async (caller) => deps.listForSession(caller.sessionId),
  });

  registry.register({
    descriptor: {
      group: "request",
      name: "withdraw",
      deferred: true,
      description:
        "Take back an open request this conversation filed, for example once you found another way or no longer need it.",
      inputSchema: {
        type: "object",
        properties: { id: { type: "string", description: "Request id" } },
        required: ["id"],
        additionalProperties: false,
      },
    },
    isAvailable: isNotSubagent,
    execute: async (caller, input) =>
      deps.withdraw(String(input.id), caller.sessionId),
  });
}
