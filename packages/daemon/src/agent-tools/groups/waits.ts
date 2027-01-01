import {
  type AgentToolCallerContext,
  type AssistantWait,
  type CreateWaitPayload,
  WAIT_CONDITIONS,
  type WaitCondition,
  type WaitSource,
} from "@cocurdex/shared";
import type { AgentToolRegistry } from "../tool-registry";

export interface WaitToolDependencies {
  personaOf(sessionId: string): Promise<string | null>;
  create(payload: CreateWaitPayload): Promise<AssistantWait>;
  list(personaId: string): AssistantWait[];
  cancel(id: string, personaId: string): Promise<AssistantWait>;
}

function text(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function registerWaitTools(
  registry: AgentToolRegistry,
  deps: WaitToolDependencies,
) {
  const isPersonal = (caller: AgentToolCallerContext) =>
    caller.sessionKind === "personal";

  async function persona(caller: AgentToolCallerContext) {
    const personaId = await deps.personaOf(caller.sessionId);
    if (!personaId) {
      throw new Error("Waits are only available to personal assistants");
    }
    return personaId;
  }

  registry.register({
    descriptor: {
      group: "wait",
      name: "for",
      deferred: true,
      description:
        "Be woken when something happens, instead of checking again and again: a work session finishes, an issue closes or changes status, or a pull request's checks finish, a review arrives, or it merges or closes. Returns at once. Checks count only for the commit that is current when they finish; a pull request without checks or with skipped ones is reported as unverified, never as passed. Work you delegated reports back by itself and needs no wait.",
      inputSchema: {
        type: "object",
        properties: {
          source: { type: "string", enum: Object.keys(WAIT_CONDITIONS) },
          target: {
            type: "string",
            description:
              "The session id, the issue such as COC-12, or the pull request's URL or owner/repo#number",
          },
          condition: {
            type: "string",
            enum: [...new Set(Object.values(WAIT_CONDITIONS).flat())],
            description:
              "session: finished. issue: closed or status_changed. pull_request: checks_finished, reviewed, merged, or closed.",
          },
          goal: {
            type: "string",
            description: "The goal that waits, such as COC-12",
          },
          check: {
            type: "string",
            description:
              "Id of the goal's check that a success completes, with what was seen as its result",
          },
          resumeSession: {
            type: "string",
            description:
              "For checks_finished: the work session you delegated that gets the failure to fix, at most twice; then you are woken",
          },
          note: {
            type: "string",
            description: "What you will do then; it comes back with the result",
          },
          deadline: {
            type: "string",
            description:
              "When to give up, as ISO 8601 with an offset; 3 days by default, at most 30. You are woken then too.",
          },
        },
        required: ["source", "target", "condition"],
        additionalProperties: false,
      },
    },
    isAvailable: isPersonal,
    execute: async (caller, input) =>
      deps.create({
        personaId: await persona(caller),
        source: input.source as WaitSource,
        target: String(input.target),
        condition: input.condition as WaitCondition,
        goal: text(input.goal),
        check: text(input.check),
        resumeSession: text(input.resumeSession),
        note: text(input.note),
        deadlineAt: text(input.deadline),
      }),
  });

  registry.register({
    descriptor: {
      group: "wait",
      name: "list",
      deferred: true,
      readOnly: true,
      description: "List what you are waiting for.",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    },
    isAvailable: isPersonal,
    execute: async (caller) => deps.list(await persona(caller)),
  });

  registry.register({
    descriptor: {
      group: "wait",
      name: "cancel",
      deferred: true,
      description: "Stop waiting for something.",
      inputSchema: {
        type: "object",
        properties: { id: { type: "string", description: "Wait id" } },
        required: ["id"],
        additionalProperties: false,
      },
    },
    isAvailable: isPersonal,
    execute: async (caller, input) =>
      deps.cancel(String(input.id), await persona(caller)),
  });
}
