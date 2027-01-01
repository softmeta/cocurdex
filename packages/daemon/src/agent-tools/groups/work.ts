import {
  type AgentToolCallerContext,
  DELEGATED_WORK_DELIVERIES,
  DELEGATED_WORK_MODES,
  type DelegatedWorkRecord,
  type DelegationCatalog,
  type DelegationCatalogQuery,
  type SendDelegatedWorkPayload,
  type StartDelegatedWorkPayload,
  type WorkCleanupItem,
  type WorkReport,
} from "@cocurdex/shared";
import type { AgentToolRegistry } from "../tool-registry";
import { GOAL_CHECKS_SCHEMA, parseGoalChecks } from "./goals";
import { parseReport, reportStatusSchema } from "./report-input";

export interface WorkToolDependencies {
  personaOf(sessionId: string): Promise<string | null>;
  catalog(query: DelegationCatalogQuery): Promise<DelegationCatalog>;
  start(
    payload: StartDelegatedWorkPayload,
    options: { turnOf: string },
  ): Promise<DelegatedWorkRecord>;
  list(personaId: string): Promise<DelegatedWorkRecord[]>;
  send(
    payload: SendDelegatedWorkPayload,
    options: { reclaimFrom: string | null },
  ): Promise<DelegatedWorkRecord>;
  stop(target: {
    personaId: string;
    sessionId: string;
  }): Promise<DelegatedWorkRecord>;
  cleanup(): Promise<WorkCleanupItem[]>;
  archive(target: {
    personaId: string;
    sessionId: string;
  }): Promise<DelegatedWorkRecord>;
  reporting(sessionId: string): boolean;
  report(sessionId: string, report: WorkReport): void;
}

function optionalText(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function textList(value: unknown) {
  return Array.isArray(value) ? value.map(String) : null;
}

function oneOf<T extends string>(options: readonly T[], value: unknown) {
  return options.find((option) => option === value) ?? null;
}

const SESSION_ID = {
  type: "string",
  description: "The sessionId returned by work_start or work_list",
};

export function registerWorkTools(
  registry: AgentToolRegistry,
  deps: WorkToolDependencies,
) {
  const isPersonal = (caller: AgentToolCallerContext) =>
    caller.sessionKind === "personal";

  async function persona(caller: AgentToolCallerContext) {
    const personaId = await deps.personaOf(caller.sessionId);
    if (!personaId) {
      throw new Error(
        "Delegating work is only available to personal assistants",
      );
    }
    return personaId;
  }

  registry.register({
    descriptor: {
      group: "work",
      name: "catalog",
      deferred: true,
      readOnly: true,
      description:
        "List what you can delegate coding work to: the user's workspaces (code repositories), their saved agent roles, their team templates, and the other computers paired with this one (hosts). Pass host to list the workspaces and agent roles on that computer instead. Read it before work_start when you do not know the ids.",
      inputSchema: {
        type: "object",
        properties: {
          host: {
            type: "string",
            description:
              "Id or name of a paired computer from hosts; omit for this computer",
          },
        },
        additionalProperties: false,
      },
    },
    isAvailable: isPersonal,
    execute: async (caller, input) => {
      await persona(caller);
      return deps.catalog({ host: optionalText(input.host) });
    },
  });

  registry.register({
    descriptor: {
      group: "work",
      name: "start",
      description:
        "Delegate coding or other repository work to a work session in one of the user's workspaces. It runs on the user's coding agents (Claude Code, Codex, and others) with the workspace's usual agent and model unless you pick an agent role, or as a team when you pick a team template. The session appears in the user's work sidebar, where they can follow and take it over. Each time it finishes a turn with something for the user, its report comes back to you in this thread; turns with nothing to tell do not. When too many runs are active it waits for a slot (queuedBy) and starts by itself; do not start it again. Ask the user which workspace when it is unclear. Write the prompt as a complete task: goal, context the user gave you, and what done looks like. The user's current message and its attachments go along by themselves, marked as their words, so do not repeat them; add only what you know beyond them. In a turn no user message started, nothing goes along.",
      inputSchema: {
        type: "object",
        properties: {
          workspace: {
            type: "string",
            description: "Workspace id or exact name from work_catalog",
          },
          prompt: { type: "string", description: "The full task" },
          title: {
            type: "string",
            description: "Short session title in the user's language",
          },
          agentRole: {
            type: "string",
            description: "Agent role id or name from work_catalog",
          },
          pinAgent: {
            type: "boolean",
            description:
              "True when the user named this agent, so the work never moves to another one when it runs out of quota",
          },
          teamTemplate: {
            type: "string",
            description:
              "Team template id or name from work_catalog; the session leads that team",
          },
          issue: {
            type: "string",
            description:
              "Issue the work is for (identifier like COC-12, or id). Pass it when the request concerns an issue or the user wants the work tracked: the session is linked to it, the issue moves to a started status, and each report is added to it as a comment.",
          },
          isolateWorktree: {
            type: "boolean",
            description:
              "Work in a new git worktree so the user's checkout stays untouched",
          },
          baseRef: {
            type: "string",
            description:
              "Branch, tag, or commit the new worktree starts from; implies isolateWorktree. Omit to start from the current checkout.",
          },
          mode: {
            type: "string",
            enum: [...DELEGATED_WORK_MODES],
            description:
              "inspect: only look and answer, nothing in the repository can change (Codex or Pi roles). plan: propose a plan the user approves before any change (not Pi). edit (default): do the work. Use inspect for questions.",
          },
          fromSessionId: {
            type: "string",
            description:
              "Earlier work of yours this continues; its result and changed files go along. Use work_send instead when the same session should go on.",
          },
          userWords: {
            type: "string",
            description:
              "The user's words this task rests on, quoted exactly, when they are not the current message",
          },
          attachments: {
            type: "array",
            items: { type: "string" },
            description:
              "Ids of attachments from this thread to pass on instead of the current message's own; an empty list passes none",
          },
          nextStep: {
            type: "string",
            description:
              "What you will do when the result is back; it is returned to you with the report. Leave it out when the result itself is all the user wants: then it reaches them without you.",
          },
          goal: {
            type: "string",
            description:
              "The goal this work belongs to (its issue identifier) when it continues something you already track. Without it a new goal is made; similarGoals in the answer lists open ones that may be the same thing.",
          },
          doneWhen: {
            type: "string",
            description: "What must be true for the user to consider it done",
          },
          constraints: {
            type: "array",
            items: { type: "string" },
            description: "What the user ruled out or insists on",
          },
          checks: {
            type: "array",
            items: { type: "string" },
            description:
              "What must be verified before it counts as done; the work session reports what it ran for each",
          },
          host: {
            type: "string",
            description:
              "Id or name of a paired computer to run the work on; workspace and agentRole then come from work_catalog with that host. Team templates are not available there.",
          },
        },
        required: ["workspace", "prompt"],
        additionalProperties: false,
      },
    },
    isAvailable: isPersonal,
    execute: async (caller, input) =>
      deps.start(
        {
          personaId: await persona(caller),
          workspace: String(input.workspace),
          prompt: String(input.prompt),
          title: optionalText(input.title),
          agentRole: optionalText(input.agentRole),
          pinAgent: input.pinAgent === true,
          teamTemplate: optionalText(input.teamTemplate),
          isolateWorktree: input.isolateWorktree === true,
          host: optionalText(input.host),
          issue: optionalText(input.issue),
          baseRef: optionalText(input.baseRef),
          mode: oneOf(DELEGATED_WORK_MODES, input.mode),
          fromSessionId: optionalText(input.fromSessionId),
          userWords: optionalText(input.userWords),
          attachments: Array.isArray(input.attachments)
            ? input.attachments.map(String)
            : null,
          nextStep: optionalText(input.nextStep),
          goal: optionalText(input.goal),
          doneWhen: optionalText(input.doneWhen),
          constraints: textList(input.constraints),
          checks: textList(input.checks),
        },
        { turnOf: caller.sessionId },
      ),
  });

  registry.register({
    descriptor: {
      group: "work",
      name: "cleanup",
      deferred: true,
      readOnly: true,
      description:
        "List the worktrees that delegated work left behind and whether each can go: removable, or what speaks against it. Suggest it to the user; they remove them.",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    },
    isAvailable: isPersonal,
    execute: () => deps.cleanup(),
  });

  registry.register({
    descriptor: {
      group: "work",
      name: "list",
      readOnly: true,
      description:
        "List the work sessions you delegated, newest first, with their state (running, completed, failed, cancelled, interrupted, idle, archived), what each waits for (permission, question, plan) when the user must answer in it, whether the user took it over by writing in it themselves (userTookOver: then it is theirs, so send, stop, and archive are refused until they hand it back), whether it waits for a free run slot (queuedBy: the limit of the whole computer, host, or of its agent) or has been silent for long (stalledSince), and the paired computer (host) it runs on, if any.",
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
      group: "work",
      name: "send",
      deferred: true,
      description:
        "Send a follow-up instruction to a work session you delegated, for example the user's answer or a correction. delivered in the answer says what happened: started (a new turn), steered (into the running turn), or queued (waits). Refused once the user took the session over, unless they ask you to continue it (reclaim).",
      inputSchema: {
        type: "object",
        properties: {
          sessionId: SESSION_ID,
          message: { type: "string", description: "The instruction" },
          delivery: {
            type: "string",
            enum: [...DELEGATED_WORK_DELIVERIES],
            description:
              "While the session runs: queue waits for the turn to end, steer goes into it when the agent can take it. auto (default) steers when possible.",
          },
          nextStep: {
            type: "string",
            description:
              "Replaces what you planned to do with the result; empty clears it",
          },
          reclaim: {
            type: "boolean",
            description:
              "Continue a session the user took over. Only when the user asks for it in their current message, and only while the session is idle.",
          },
        },
        required: ["sessionId", "message"],
        additionalProperties: false,
      },
    },
    isAvailable: isPersonal,
    execute: async (caller, input) =>
      deps.send(
        {
          personaId: await persona(caller),
          sessionId: String(input.sessionId),
          message: String(input.message),
          delivery: oneOf(DELEGATED_WORK_DELIVERIES, input.delivery),
          nextStep: typeof input.nextStep === "string" ? input.nextStep : null,
        },
        { reclaimFrom: input.reclaim === true ? caller.sessionId : null },
      ),
  });

  registry.register({
    descriptor: {
      group: "work",
      name: "stop",
      deferred: true,
      description:
        "Stop the current turn of a work session you delegated. Only do this when the user asks. Refused once the user took the session over.",
      inputSchema: {
        type: "object",
        properties: { sessionId: SESSION_ID },
        required: ["sessionId"],
        additionalProperties: false,
      },
    },
    isAvailable: isPersonal,
    execute: async (caller, input) =>
      deps.stop({
        personaId: await persona(caller),
        sessionId: String(input.sessionId),
      }),
  });

  registry.register({
    descriptor: {
      group: "work",
      name: "archive",
      deferred: true,
      description:
        "Archive a finished work session you delegated, once its result is handled, so it leaves the user's work sidebar. Refused while it runs or waits for the user, and when the user took it over. Its worktree and branch stay for the user.",
      inputSchema: {
        type: "object",
        properties: { sessionId: SESSION_ID },
        required: ["sessionId"],
        additionalProperties: false,
      },
    },
    isAvailable: isPersonal,
    execute: async (caller, input) =>
      deps.archive({
        personaId: await persona(caller),
        sessionId: String(input.sessionId),
      }),
  });

  registry.register({
    descriptor: {
      group: "work",
      name: "report",
      description:
        "Report the turn you are ending to the personal assistant that delegated this work. Call it once, at the end of each turn. dropped tells the assistant nothing; any other status reaches it with your summary.",
      inputSchema: {
        type: "object",
        properties: {
          status: reportStatusSchema,
          summary: {
            type: "string",
            description:
              "For the assistant: the outcome, what the user must review or decide, and what you did not verify",
          },
          question: {
            type: "string",
            description: "Required with needs_you: what the user has to answer",
          },
          checks: {
            ...GOAL_CHECKS_SCHEMA,
            description:
              "For the checks you were given, by id: done or blocked, with the command or step you ran and its outcome. Never mark done what you did not run.",
          },
          deliverable: {
            type: "boolean",
            description:
              "True when you produced something beyond changed files, such as a note, deck, or pull request",
          },
          verify: {
            type: "array",
            items: { type: "string" },
            description: "How the user can see for themselves that it works",
          },
        },
        required: ["status", "summary"],
        additionalProperties: false,
      },
    },
    isAvailable: (caller) => deps.reporting(caller.sessionId),
    execute: async (caller, input) => {
      const checks = parseGoalChecks(input.checks);
      const verify = textList(input.verify);
      const report: WorkReport = {
        ...parseReport(input),
        ...(checks ? { checks } : {}),
        ...(verify ? { verify } : {}),
        ...(input.deliverable === true ? { deliverable: true } : {}),
      };
      deps.report(caller.sessionId, report);
      return { recorded: report.status };
    },
  });
}
