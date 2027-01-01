import { requestDaemon } from "@cocurdex/daemon/client";
import {
  DELEGATED_WORK_MODES,
  GOAL_CHECK_STATES,
  type GoalCheckInput,
  type GoalFields,
} from "@cocurdex/shared";
import { withDaemon } from "./daemon-command";
import {
  getRequiredFlag,
  type ParsedArgs,
  printResult,
  printRows,
  stringFlag,
} from "./parse-args";
import { findPersonaByRef } from "./persona-commands";

const FIELD_FLAGS =
  "[--done-when <text>] [--constraints <json array>] [--checks <json array>] [--next-action <text>] [--waiting-for <text>]";
const LIST_USAGE = "cocurdex persona goal list [<persona>] [--all] [--json]";
const SHOW_USAGE = "cocurdex persona goal show <goal> [--json]";
const CREATE_USAGE = `cocurdex persona goal create <persona> (--title <title>|--issue <COC-12|id>) ${FIELD_FLAGS} [--json]`;
const UPDATE_USAGE = `cocurdex persona goal update <goal> [--title <title>] ${FIELD_FLAGS} [--conclusion <text>] [--phase active|waiting_user|waiting_event] [--expected-revision <n>] [--json]`;
const QUEUE_USAGE =
  "cocurdex persona goal queue <persona> (--title <title>|--issue <COC-12|id>) [--prompt <text>] [--workspace <id|name>] [--role <id|name>] [--host <id|name>] [--worktree] [--base <ref>] [--mode edit|inspect|plan] [--priority urgent|high|medium|low|none] [--done-when <text>] [--constraints <json array>] [--checks <json array>] [--json]";
const SNOOZE_USAGE =
  "cocurdex persona goal snooze <goal> --until <ISO time with offset> [--json]";
const ACCEPT_USAGE = "cocurdex persona goal accept <goal> [--json]";
const REOPEN_USAGE =
  "cocurdex persona goal reopen <goal> [--feedback <text>] [--json]";
const DROP_USAGE =
  "cocurdex persona goal drop <goal> [--reason <text>] [--json]";

const PHASES = ["active", "waiting_user", "waiting_event"] as const;

export function personaGoalUsageLines() {
  return [
    LIST_USAGE,
    SHOW_USAGE,
    CREATE_USAGE,
    UPDATE_USAGE,
    QUEUE_USAGE,
    ACCEPT_USAGE,
    SNOOZE_USAGE,
    REOPEN_USAGE,
    DROP_USAGE,
    ASSIGN_USAGE,
    METRICS_USAGE,
    QUEUE_SWITCH_USAGE,
  ].map((usage) => `  ${usage}`);
}

function requiredArg(value: string | undefined, usage: string) {
  if (!value) throw new Error(`Usage: ${usage}`);
  return value;
}

function jsonArray(parsed: ParsedArgs, name: string): unknown[] | undefined {
  const value = stringFlag(parsed, name);
  if (value === undefined) return undefined;
  let items: unknown;
  try {
    items = JSON.parse(value);
  } catch {
    items = null;
  }
  if (!Array.isArray(items)) throw new Error(`--${name} takes a JSON array`);
  return items;
}

function checkInput(item: unknown): GoalCheckInput {
  if (typeof item === "string") return { text: item };
  if (!item || typeof item !== "object") {
    throw new Error("Each check is a text or an object");
  }
  const check = item as Record<string, unknown>;
  const textOf = (key: string) =>
    typeof check[key] === "string" ? check[key] : undefined;
  return {
    id: textOf("id"),
    text: textOf("text"),
    state: GOAL_CHECK_STATES.find((state) => state === check.state),
    result: textOf("result"),
  };
}

function goalFields(parsed: ParsedArgs): GoalFields {
  return {
    title: stringFlag(parsed, "title"),
    doneWhen: stringFlag(parsed, "done-when"),
    constraints: jsonArray(parsed, "constraints")?.map(String),
    checks: jsonArray(parsed, "checks")?.map(checkInput),
    nextAction: stringFlag(parsed, "next-action"),
    waitingFor: stringFlag(parsed, "waiting-for"),
    conclusion: stringFlag(parsed, "conclusion"),
  };
}

const ASSIGN_USAGE =
  "cocurdex persona goal assign <goal> --to <persona> [--json]";
const METRICS_USAGE =
  "cocurdex persona metrics <persona> [--days <n>] [--json]";

export async function handlePersonaMetricsCommand(
  [ref]: string[],
  parsed: ParsedArgs,
) {
  const persona = requiredArg(ref, METRICS_USAGE);
  const days = stringFlag(parsed, "days");
  printResult(
    await withDaemon(async () =>
      requestDaemon("personalAgent.metrics.get", {
        personaId: (await findPersonaByRef(persona)).id,
        days: days ? Number(days) : null,
      }),
    ),
    parsed,
  );
}

const QUEUE_SWITCH_USAGE = "cocurdex persona queue [pause|resume] [--json]";

export async function handlePersonaQueueCommand(
  [action]: string[],
  parsed: ParsedArgs,
) {
  if (action && action !== "pause" && action !== "resume") {
    throw new Error(`Usage: ${QUEUE_SWITCH_USAGE}`);
  }
  printResult(
    await withDaemon(() =>
      action
        ? requestDaemon("personalAgent.queue.setPaused", {
            paused: action === "pause",
          })
        : requestDaemon("personalAgent.queue.get"),
    ),
    parsed,
  );
}

async function listGoals(ref: string | undefined, parsed: ParsedArgs) {
  const goals = await withDaemon(async () =>
    requestDaemon("personalAgent.goal.list", {
      personaId: ref ? (await findPersonaByRef(ref)).id : null,
      closed: parsed.flags.get("all") === true,
    }),
  );
  if (parsed.flags.has("json")) {
    printResult(goals, parsed);
    return;
  }
  printRows(
    goals.map((goal) => ({
      goal: goal.identifier,
      phase: goal.phase,
      title: goal.title,
      next: goal.waitingFor ?? goal.nextAction ?? "",
    })),
    ["goal", "phase", "title", "next"],
    parsed,
  );
}

export async function handlePersonaGoalCommand(
  args: string[],
  parsed: ParsedArgs,
) {
  const [action, ref] = args;
  switch (action) {
    case "list":
      return listGoals(ref, parsed);
    case "show": {
      const goal = requiredArg(ref, SHOW_USAGE);
      return printResult(
        await withDaemon(() =>
          requestDaemon("personalAgent.goal.get", { goal }),
        ),
        parsed,
      );
    }
    case "create": {
      const persona = requiredArg(ref, CREATE_USAGE);
      const fields = goalFields(parsed);
      return printResult(
        await withDaemon(async () =>
          requestDaemon("personalAgent.goal.create", {
            ...fields,
            personaId: (await findPersonaByRef(persona)).id,
            issue: stringFlag(parsed, "issue") ?? null,
          }),
        ),
        parsed,
      );
    }
    case "update": {
      const goal = requiredArg(ref, UPDATE_USAGE);
      const phase = stringFlag(parsed, "phase");
      const known = PHASES.find((item) => item === phase);
      if (phase && !known) {
        throw new Error(`--phase must be ${PHASES.join(", ")}`);
      }
      const revision = stringFlag(parsed, "expected-revision");
      return printResult(
        await withDaemon(() =>
          requestDaemon("personalAgent.goal.update", {
            ...goalFields(parsed),
            goal,
            phase: known ?? null,
            expectedRevision: revision ? Number(revision) : null,
          }),
        ),
        parsed,
      );
    }
    case "queue": {
      const persona = requiredArg(ref, QUEUE_USAGE);
      const wanted = stringFlag(parsed, "mode") ?? "edit";
      const mode = DELEGATED_WORK_MODES.find((item) => item === wanted);
      if (!mode) {
        throw new Error(`--mode must be ${DELEGATED_WORK_MODES.join(", ")}`);
      }
      return printResult(
        await withDaemon(async () =>
          requestDaemon("personalAgent.goal.create", {
            ...goalFields(parsed),
            personaId: (await findPersonaByRef(persona)).id,
            issue: stringFlag(parsed, "issue") ?? null,
            priority: stringFlag(parsed, "priority") ?? null,
            queue: {
              prompt: stringFlag(parsed, "prompt") ?? null,
              workspace: stringFlag(parsed, "workspace") ?? null,
              agentRole: stringFlag(parsed, "role") ?? null,
              host: stringFlag(parsed, "host") ?? null,
              isolateWorktree: parsed.flags.get("worktree") === true,
              baseRef: stringFlag(parsed, "base") ?? null,
              mode,
            },
          }),
        ),
        parsed,
      );
    }
    case "snooze": {
      const goal = requiredArg(ref, SNOOZE_USAGE);
      const until = Date.parse(getRequiredFlag(parsed, "until"));
      if (Number.isNaN(until)) throw new Error("--until takes an ISO time");
      return printResult(
        await withDaemon(() =>
          requestDaemon("personalAgent.goal.snooze", {
            goal,
            until: new Date(until).toISOString(),
          }),
        ),
        parsed,
      );
    }
    case "accept": {
      const goal = requiredArg(ref, ACCEPT_USAGE);
      return printResult(
        await withDaemon(() =>
          requestDaemon("personalAgent.goal.accept", { goal }),
        ),
        parsed,
      );
    }
    case "reopen": {
      const goal = requiredArg(ref, REOPEN_USAGE);
      return printResult(
        await withDaemon(() =>
          requestDaemon("personalAgent.goal.reopen", {
            goal,
            feedback: stringFlag(parsed, "feedback") ?? null,
          }),
        ),
        parsed,
      );
    }
    case "assign": {
      const goal = requiredArg(ref, ASSIGN_USAGE);
      const to = getRequiredFlag(parsed, "to");
      return printResult(
        await withDaemon(async () =>
          requestDaemon("personalAgent.goal.assign", {
            goal,
            personaId: (await findPersonaByRef(to)).id,
          }),
        ),
        parsed,
      );
    }
    case "drop": {
      const goal = requiredArg(ref, DROP_USAGE);
      return printResult(
        await withDaemon(() =>
          requestDaemon("personalAgent.goal.drop", {
            goal,
            reason: stringFlag(parsed, "reason") ?? null,
          }),
        ),
        parsed,
      );
    }
    default:
      throw new Error(`Usage:\n${personaGoalUsageLines().join("\n")}`);
  }
}
