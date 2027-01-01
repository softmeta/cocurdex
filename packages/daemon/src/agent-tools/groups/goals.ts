import {
  type AgentToolCallerContext,
  type AssistantGoalRecord,
  type CreateGoalPayload,
  DELEGATED_WORK_MODES,
  type FinishGoalPayload,
  GOAL_CHECK_STATES,
  type GoalCheckInput,
  type GoalFields,
  type GoalTarget,
  type IssueActor,
  type ListGoalsPayload,
  type UpdateGoalPayload,
} from "@cocurdex/shared";
import type { AgentToolRegistry } from "../tool-registry";

export interface GoalToolDependencies {
  personaOf(sessionId: string): Promise<string | null>;
  list(payload: ListGoalsPayload): Promise<AssistantGoalRecord[]>;
  /** The other assistants by id, for the default assistant only; null for any other. */
  others(personaId: string): Promise<ReadonlyMap<string, string> | null>;
  read(target: GoalTarget): Promise<AssistantGoalRecord>;
  create(
    payload: CreateGoalPayload,
    actor: IssueActor,
  ): Promise<AssistantGoalRecord>;
  update(
    payload: UpdateGoalPayload,
    actor: IssueActor,
  ): Promise<AssistantGoalRecord>;
  finish(
    payload: FinishGoalPayload,
    actor: IssueActor,
  ): Promise<AssistantGoalRecord>;
}

function optionalText(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Undefined leaves the field as it is; an empty string clears it. */
function changedText(value: unknown) {
  return typeof value === "string" ? value : undefined;
}

function textList(value: unknown) {
  return Array.isArray(value) ? value.map(String) : undefined;
}

export function parseGoalChecks(value: unknown): GoalCheckInput[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((item): GoalCheckInput[] => {
    if (typeof item === "string") return [{ text: item }];
    if (!item || typeof item !== "object") return [];
    const check = item as Record<string, unknown>;
    return [
      {
        id: optionalText(check.id),
        text: optionalText(check.text),
        state: GOAL_CHECK_STATES.find((state) => state === check.state) ?? null,
        ...(typeof check.result === "string" ? { result: check.result } : {}),
      },
    ];
  });
}

export const GOAL_CHECKS_SCHEMA = {
  type: "array",
  items: {
    type: "object",
    properties: {
      id: { type: "string", description: "Id of an existing check" },
      text: { type: "string", description: "What to check; for a new check" },
      state: { type: "string", enum: [...GOAL_CHECK_STATES] },
      result: {
        type: "string",
        description:
          "What was actually run and how it came out, or why it could not be",
      },
    },
  },
};

const GOAL_ID = {
  type: "string",
  description: "The goal's issue, as an identifier like COC-12 or an id",
};

const FIELD_SCHEMAS = {
  doneWhen: {
    type: "string",
    description: "What must be true for the user to consider it done",
  },
  constraints: {
    type: "array",
    items: { type: "string" },
    description: "What the user ruled out or insists on; replaces the list",
  },
  checks: {
    ...GOAL_CHECKS_SCHEMA,
    description:
      "Checks to add or update; those not mentioned stay. done and blocked need a result.",
  },
  nextAction: { type: "string", description: "What happens next" },
  waitingFor: {
    type: "string",
    description: "Who or what it waits for, when it waits",
  },
};

function fields(input: Record<string, unknown>): GoalFields {
  return {
    title: optionalText(input.title),
    doneWhen: changedText(input.doneWhen),
    constraints: textList(input.constraints),
    checks: parseGoalChecks(input.checks),
    nextAction: changedText(input.nextAction),
    waitingFor: changedText(input.waitingFor),
  };
}

function summary(goal: AssistantGoalRecord) {
  return {
    goal: goal.identifier,
    title: goal.title,
    phase: goal.phase,
    ...(goal.hold ? { hold: goal.hold } : {}),
    nextAction: goal.nextAction,
    waitingFor: goal.waitingFor,
    openChecks: goal.checks.filter((check) => check.state === "todo").length,
    sessions: goal.work.length,
    revision: goal.revision,
    updatedAt: goal.updatedAt,
    uri: `cocurdex://issue/${goal.issueId}`,
  };
}

export function registerGoalTools(
  registry: AgentToolRegistry,
  deps: GoalToolDependencies,
) {
  const isPersonal = (caller: AgentToolCallerContext) =>
    caller.sessionKind === "personal";

  async function persona(caller: AgentToolCallerContext) {
    const personaId = await deps.personaOf(caller.sessionId);
    if (!personaId) {
      throw new Error("Goals are only available to personal assistants");
    }
    return personaId;
  }

  const actor = (caller: AgentToolCallerContext): IssueActor => ({
    kind: "session",
    sessionId: caller.sessionId,
  });

  registry.register({
    descriptor: {
      group: "goal",
      name: "upsert",
      description:
        "Track one thing the user asked you for until it is done, or update it. work_start creates and links one by itself, so use this for things that take several steps, wait, or span conversations without a work session, and to record progress. Do not create one for a question or something you finish right away. Pass goal to update; without it a new one is created, backed by an issue.",
      inputSchema: {
        type: "object",
        properties: {
          goal: GOAL_ID,
          title: {
            type: "string",
            description:
              "Short title in the user's language; required for a new one",
          },
          ...FIELD_SCHEMAS,
          phase: {
            type: "string",
            enum: ["active", "waiting_user", "waiting_event"],
          },
          expectedRevision: {
            type: "integer",
            description:
              "The revision you read; the update fails if it changed since",
          },
        },
        additionalProperties: false,
      },
    },
    isAvailable: isPersonal,
    execute: async (caller, input) => {
      const personaId = await persona(caller);
      const goal = optionalText(input.goal);
      if (!goal) {
        return deps.create({ ...fields(input), personaId }, actor(caller));
      }
      return deps.update(
        {
          ...fields(input),
          personaId,
          goal,
          phase:
            (["active", "waiting_user", "waiting_event"] as const).find(
              (phase) => phase === input.phase,
            ) ?? null,
          expectedRevision:
            typeof input.expectedRevision === "number"
              ? input.expectedRevision
              : null,
        },
        actor(caller),
      );
    },
  });

  registry.register({
    descriptor: {
      group: "goal",
      name: "queue",
      description:
        "Line something up to start by itself when there is room, for work the user wants done but not right now. Pass an issue that exists or a title; the work session starts with the prompt, or with the issue's text. It starts by priority, then age, waits for issues that block it, and ends in review. Only queue what the user handed you: a backlog issue is not a request.",
      inputSchema: {
        type: "object",
        properties: {
          issue: {
            type: "string",
            description: "Issue such as COC-12; leave out to create one",
          },
          title: {
            type: "string",
            description: "Short title; required without an issue",
          },
          prompt: {
            type: "string",
            description: "The whole task for the work session",
          },
          workspace: {
            type: "string",
            description: "Workspace id or name from work_catalog",
          },
          agentRole: { type: "string", description: "Agent role id or name" },
          host: { type: "string", description: "Paired computer, if not here" },
          isolateWorktree: { type: "boolean" },
          mode: { type: "string", enum: [...DELEGATED_WORK_MODES] },
          priority: {
            type: "string",
            enum: ["urgent", "high", "medium", "low", "none"],
          },
          doneWhen: FIELD_SCHEMAS.doneWhen,
          constraints: FIELD_SCHEMAS.constraints,
          checks: FIELD_SCHEMAS.checks,
        },
        additionalProperties: false,
      },
    },
    isAvailable: isPersonal,
    execute: async (caller, input) =>
      summary(
        await deps.create(
          {
            ...fields(input),
            personaId: await persona(caller),
            issue: optionalText(input.issue),
            priority: optionalText(input.priority),
            queue: {
              prompt: optionalText(input.prompt),
              workspace: optionalText(input.workspace),
              agentRole: optionalText(input.agentRole),
              host: optionalText(input.host),
              isolateWorktree: input.isolateWorktree === true,
              mode:
                DELEGATED_WORK_MODES.find((mode) => mode === input.mode) ??
                "edit",
            },
          },
          actor(caller),
        ),
      ),
  });

  registry.register({
    descriptor: {
      group: "goal",
      name: "list",
      readOnly: true,
      description:
        "List what the user asked you for and is still open, with its phase: queued, active, waiting_user, waiting_event, review (the user looks at the result), and, with closed, done and dropped.",
      inputSchema: {
        type: "object",
        properties: {
          closed: { type: "boolean", description: "Include finished ones" },
        },
        additionalProperties: false,
      },
    },
    isAvailable: isPersonal,
    execute: async (caller, input) =>
      (
        await deps.list({
          personaId: await persona(caller),
          closed: input.closed === true,
        })
      ).map(summary),
  });

  registry.register({
    descriptor: {
      group: "goal",
      name: "list_others",
      deferred: true,
      readOnly: true,
      description:
        "List what the user's other assistants are responsible for: title, phase, and conclusion only. Only the default assistant can. To move something to another assistant, suggest it to the user, who can reassign it.",
      inputSchema: {
        type: "object",
        properties: {
          closed: { type: "boolean", description: "Include finished ones" },
        },
        additionalProperties: false,
      },
    },
    isAvailable: isPersonal,
    execute: async (caller, input) => {
      const others = await deps.others(await persona(caller));
      if (!others) {
        throw new Error("Only the default assistant sees the others' goals");
      }
      return (await deps.list({ closed: input.closed === true })).flatMap(
        (goal) => {
          const assistant = others.get(goal.personaId);
          return assistant === undefined
            ? []
            : [
                {
                  assistant,
                  goal: goal.identifier,
                  title: goal.title,
                  phase: goal.phase,
                  conclusion: goal.conclusion,
                },
              ];
        },
      );
    },
  });

  registry.register({
    descriptor: {
      group: "goal",
      name: "read",
      readOnly: true,
      description:
        "Read one goal: what counts as done, constraints, checks with their results, the conclusion so far, and all its work sessions.",
      inputSchema: {
        type: "object",
        properties: { goal: GOAL_ID },
        required: ["goal"],
        additionalProperties: false,
      },
    },
    isAvailable: isPersonal,
    execute: async (caller, input) =>
      deps.read({
        goal: String(input.goal),
        personaId: await persona(caller),
      }),
  });

  registry.register({
    descriptor: {
      group: "goal",
      name: "finish",
      description:
        "Close a goal once nothing is left to do. Every check needs a result; say plainly what was not verified by marking it blocked. Code changes, other deliverables, and blocked checks go to the user for review first; anything else is done at once. Refused while its work runs or it waits for an answer.",
      inputSchema: {
        type: "object",
        properties: {
          goal: GOAL_ID,
          conclusion: {
            type: "string",
            description: "The result, for the user",
          },
          checks: FIELD_SCHEMAS.checks,
          deliverable: {
            type: "boolean",
            description:
              "True when it produced something for the user to look at; changed files count by themselves",
          },
          acceptanceSteps: {
            type: "array",
            items: { type: "string" },
            description: "How the user can see for themselves that it works",
          },
        },
        required: ["goal", "conclusion"],
        additionalProperties: false,
      },
    },
    isAvailable: isPersonal,
    execute: async (caller, input) =>
      deps.finish(
        {
          goal: String(input.goal),
          personaId: await persona(caller),
          conclusion: String(input.conclusion),
          checks: parseGoalChecks(input.checks),
          acceptanceSteps: textList(input.acceptanceSteps),
          deliverable: input.deliverable === true ? true : null,
        },
        actor(caller),
      ),
  });
}
