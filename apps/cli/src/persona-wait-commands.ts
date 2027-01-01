import { requestDaemon } from "@windilo/daemon/client";
import {
  WAIT_CONDITIONS,
  type WaitCondition,
  type WaitSource,
} from "@windilo/shared";
import { withDaemon } from "./daemon-command";
import {
  getRequiredFlag,
  type ParsedArgs,
  printResult,
  printRows,
  stringFlag,
} from "./parse-args";
import { findPersonaByRef } from "./persona-commands";

const LIST_USAGE = "windilo persona wait list [<persona>] [--all] [--json]";
const ADD_USAGE =
  "windilo persona wait add <persona> --source session|issue|pull_request --target <id|WND-12|url> --for <condition> [--goal <WND-12>] [--check <check-id>] [--resume-session <session-id>] [--note <text>] [--deadline <ISO time with offset>] [--json]";
const CANCEL_USAGE = "windilo persona wait cancel <wait-id> [--json]";

export function personaWaitUsageLines() {
  return [`  ${LIST_USAGE}`, `  ${ADD_USAGE}`, `  ${CANCEL_USAGE}`];
}

function oneOf<T extends string>(
  value: string,
  choices: readonly T[],
  flag: string,
): T {
  const choice = choices.find((item) => item === value);
  if (choice) return choice;
  throw new Error(`--${flag} must be ${choices.join(", ")}`);
}

export async function handlePersonaWaitCommand(
  args: string[],
  parsed: ParsedArgs,
) {
  const [action, ref] = args;
  if (action === "list") {
    const waits = await withDaemon(async () =>
      requestDaemon("personalAgent.wait.list", {
        personaId: ref ? (await findPersonaByRef(ref)).id : null,
        all: parsed.flags.get("all") === true,
      }),
    );
    printRows(
      waits,
      ["id", "status", "title", "condition", "deadlineAt", "result"],
      parsed,
    );
    return;
  }
  if (action === "add" && ref) {
    const source: WaitSource = oneOf(
      getRequiredFlag(parsed, "source"),
      Object.keys(WAIT_CONDITIONS) as WaitSource[],
      "source",
    );
    const conditions: readonly WaitCondition[] = WAIT_CONDITIONS[source];
    const condition = oneOf(getRequiredFlag(parsed, "for"), conditions, "for");
    const target = getRequiredFlag(parsed, "target");
    const wait = await withDaemon(async () =>
      requestDaemon("personalAgent.wait.create", {
        personaId: (await findPersonaByRef(ref)).id,
        source,
        target,
        condition,
        goal: stringFlag(parsed, "goal") ?? null,
        check: stringFlag(parsed, "check") ?? null,
        resumeSession: stringFlag(parsed, "resume-session") ?? null,
        note: stringFlag(parsed, "note") ?? null,
        deadlineAt: stringFlag(parsed, "deadline") ?? null,
      }),
    );
    printResult(wait, parsed);
    return;
  }
  if (action === "cancel" && ref) {
    printResult(
      await withDaemon(() =>
        requestDaemon("personalAgent.wait.cancel", { id: ref }),
      ),
      parsed,
    );
    return;
  }
  throw new Error(`Usage:\n${personaWaitUsageLines().join("\n")}`);
}
