import {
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
  /** The issue id behind a goal the caller names. */
  resolveGoal(goal: string, caller: AgentToolCallerContext): Promise<string>;
  listForSession(sessionId: string): AgentRequestRecord[];
}

const isNotSubagent = (caller: AgentToolCallerContext) =>
  caller.sessionKind !== "subagent";

const FILED_KINDS = ["sign-in", "setup", "other"] as const;

function optionInputs(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item === "string") return [{ label: item, detail: null }];
    if (!item || typeof item !== "object") return [];
    const option = item as Record<string, unknown>;
    return [
      {
        label: String(option.label ?? ""),
        detail: typeof option.detail === "string" ? option.detail : null,
      },
    ];
  });
}

function kindOf(value: unknown): AgentRequestKind {
  return FILED_KINDS.find((kind) => kind === value) ?? "other";
}

export function registerRequestTools(
  registry: AgentToolRegistry,
  deps: RequestToolDependencies,
) {
  registry.register({
    descriptor: {
      group: "request",
      name: "file",
      description:
        "Ask the user to do something you cannot do yourself, such as signing in to a service, adding a provider or model, or installing a tool, without waiting for it. The request goes to the user's inbox and this call returns at once: keep working on whatever does not depend on it. When the user completes or declines it, a message with the outcome arrives in this conversation. Filing again with the same key while the request is open returns the open one.",
      inputSchema: {
        type: "object",
        properties: {
          kind: {
            type: "string",
            enum: [...FILED_KINDS],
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
      name: "decide",
      description:
        "Ask the user to choose between options without waiting for the answer. Use it when the choice is theirs: scope, taste, cost, risk, or something only they know. Do not ask what you can find out, and do not ask for confirmation of what they already told you. The card stays open in their overview and on their phone; keep working on what does not depend on it. Their answer arrives as a message. When the premise changes, file the new question with replaces so the old card cannot be answered any more.",
      inputSchema: {
        type: "object",
        properties: {
          key: {
            type: "string",
            description:
              "A stable name for the decision, so a repeat does not file twice",
          },
          question: {
            type: "string",
            description: `The question, answerable on its own, in the user's language; at most ${AGENT_REQUEST_LIMITS.title} characters`,
          },
          background: {
            type: "string",
            description:
              "Only what the user needs to decide and does not know yet",
          },
          options: {
            type: "array",
            minItems: AGENT_REQUEST_LIMITS.minOptions,
            maxItems: AGENT_REQUEST_LIMITS.maxOptions,
            items: {
              type: "object",
              properties: {
                label: { type: "string", description: "A few words" },
                detail: {
                  type: "string",
                  description: "What choosing it means",
                },
              },
              required: ["label"],
            },
          },
          recommended: {
            type: "string",
            description: "The label of the option you would pick",
          },
          reason: { type: "string", description: "Why you would pick it" },
          goal: {
            type: "string",
            description: "The goal it decides something for, such as COC-12",
          },
          expiresAt: {
            type: "string",
            description:
              "When the answer is needed, as ISO 8601 with an offset; the user is reminded then, nothing is decided for them",
          },
          replaces: {
            type: "string",
            description: "Id of an open request this one takes the place of",
          },
        },
        required: ["key", "question", "options"],
        additionalProperties: false,
      },
    },
    isAvailable: isNotSubagent,
    execute: async (caller, input) => {
      const text = (key: string) =>
        typeof input[key] === "string" ? (input[key] as string) : null;
      const goal = text("goal");
      const { request, created } = deps.create({
        sessionId: caller.sessionId,
        kind: "decision",
        key: String(input.key ?? ""),
        title: String(input.question ?? ""),
        detail: text("background") ?? "",
        options: optionInputs(input.options),
        recommended: text("recommended"),
        reason: text("reason"),
        goalIssueId: goal ? await deps.resolveGoal(goal, caller) : null,
        expiresAt: text("expiresAt"),
        replaces: text("replaces"),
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
        "List the requests this conversation filed, with their status: open, done, declined, withdrawn, or superseded, and the answer.",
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
