import { readFile } from "node:fs/promises";
import { requestDaemon } from "@cocurdex/daemon/client";
import {
  DELEGATED_WORK_DELIVERIES,
  DELEGATED_WORK_MODES,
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

const LIST_USAGE = "cocurdex persona work list <persona> [--json]";
const START_USAGE =
  "cocurdex persona work start <persona> --workspace <id|name> --prompt <text>|--prompt-file <path> [--title <title>] [--role <role> [--pin-agent]|--team <template>] [--worktree] [--host <paired computer>] [--issue <COC-12|id>] [--mode inspect|plan|edit] [--base <ref>] [--from <session-id>] [--user-words <text>] [--attachments <id,id>] [--next-step <text>] [--goal <COC-12|id>] [--done-when <text>] [--json]";
const SEND_USAGE =
  "cocurdex persona work send <persona> <session-id> <message> [--delivery auto|steer|queue] [--json]";
const STOP_USAGE = "cocurdex persona work stop <persona> <session-id> [--json]";
const HAND_BACK_USAGE =
  "cocurdex persona work hand-back <persona> <session-id> [--json]";
const ARCHIVE_USAGE =
  "cocurdex persona work archive <persona> <session-id> [--json]";

export function personaWorkUsageLines() {
  return [
    "  cocurdex persona work catalog [--host <paired computer>] [--json]",
    `  ${LIST_USAGE}`,
    `  ${START_USAGE}`,
    `  ${SEND_USAGE}`,
    `  ${STOP_USAGE}`,
    `  ${HAND_BACK_USAGE}`,
    `  ${ARCHIVE_USAGE}`,
    "  cocurdex persona work cleanup [--json]",
  ];
}

async function personaId(ref: string | undefined, usage: string) {
  if (!ref) throw new Error(`Usage: ${usage}`);
  return (await findPersonaByRef(ref)).id;
}

async function promptFlag(parsed: ParsedArgs) {
  const file = stringFlag(parsed, "prompt-file");
  if (file) return readFile(file, "utf8");
  return getRequiredFlag(parsed, "prompt");
}

function choiceFlag<T extends string>(
  parsed: ParsedArgs,
  name: string,
  choices: readonly T[],
): T | null {
  const value = stringFlag(parsed, name);
  if (value === undefined) return null;
  const choice = choices.find((item) => item === value);
  if (!choice) throw new Error(`--${name} must be ${choices.join(", ")}`);
  return choice;
}

function requiredArg(value: string | undefined, usage: string) {
  if (!value) throw new Error(`Usage: ${usage}`);
  return value;
}

export async function handlePersonaWorkCommand(
  args: string[],
  parsed: ParsedArgs,
) {
  const [action, personaRef, ...rest] = args;
  if (action === "cleanup") {
    const items = await withDaemon(() =>
      requestDaemon("personalAgent.cleanup.list"),
    );
    if (parsed.flags.has("json")) {
      printResult(items, parsed);
      return;
    }
    printRows(
      items.map((item) => ({
        ...item,
        suggestion: item.removable
          ? "can be removed"
          : `keep: ${item.blockers.join(", ")}`,
      })),
      ["path", "branch", "suggestion"],
      parsed,
    );
    return;
  }
  if (action === "catalog") {
    printResult(
      await withDaemon(() =>
        requestDaemon("personalAgent.work.catalog", {
          host: stringFlag(parsed, "host") ?? null,
        }),
      ),
      parsed,
    );
    return;
  }
  if (action === "list") {
    const works = await withDaemon(async () =>
      requestDaemon("personalAgent.work.list", {
        personaId: await personaId(personaRef, LIST_USAGE),
      }),
    );
    if (parsed.flags.has("json")) {
      printResult(works, parsed);
      return;
    }
    printRows(
      works.map((work) => ({
        ...work,
        host: work.host?.name ?? "",
        waitingFor: work.waitingFor ?? "",
      })),
      [
        "sessionId",
        "title",
        "host",
        "workspaceName",
        "agentType",
        "state",
        "waitingFor",
      ],
      parsed,
    );
    return;
  }
  if (action === "start") {
    const prompt = await promptFlag(parsed);
    const work = await withDaemon(async () =>
      requestDaemon("personalAgent.work.start", {
        personaId: await personaId(personaRef, START_USAGE),
        workspace: getRequiredFlag(parsed, "workspace"),
        prompt,
        title: stringFlag(parsed, "title") ?? null,
        agentRole: stringFlag(parsed, "role") ?? null,
        pinAgent: parsed.flags.get("pin-agent") === true,
        teamTemplate: stringFlag(parsed, "team") ?? null,
        isolateWorktree: parsed.flags.get("worktree") === true,
        host: stringFlag(parsed, "host") ?? null,
        issue: stringFlag(parsed, "issue") ?? null,
        mode: choiceFlag(parsed, "mode", DELEGATED_WORK_MODES),
        baseRef: stringFlag(parsed, "base") ?? null,
        fromSessionId: stringFlag(parsed, "from") ?? null,
        userWords: stringFlag(parsed, "user-words") ?? null,
        attachments:
          stringFlag(parsed, "attachments")?.split(",").filter(Boolean) ?? null,
        nextStep: stringFlag(parsed, "next-step") ?? null,
        goal: stringFlag(parsed, "goal") ?? null,
        doneWhen: stringFlag(parsed, "done-when") ?? null,
      }),
    );
    printResult(work, parsed);
    return;
  }
  if (action === "send") {
    const sessionId = requiredArg(rest[0], SEND_USAGE);
    const message = requiredArg(rest.slice(1).join(" "), SEND_USAGE);
    const work = await withDaemon(async () =>
      requestDaemon("personalAgent.work.send", {
        personaId: await personaId(personaRef, SEND_USAGE),
        sessionId,
        message,
        delivery: choiceFlag(parsed, "delivery", DELEGATED_WORK_DELIVERIES),
      }),
    );
    printResult(work, parsed);
    return;
  }
  if (action === "stop") {
    const sessionId = requiredArg(rest[0], STOP_USAGE);
    const work = await withDaemon(async () =>
      requestDaemon("personalAgent.work.stop", {
        personaId: await personaId(personaRef, STOP_USAGE),
        sessionId,
      }),
    );
    printResult(work, parsed);
    return;
  }
  if (action === "hand-back") {
    const sessionId = requiredArg(rest[0], HAND_BACK_USAGE);
    const work = await withDaemon(async () =>
      requestDaemon("personalAgent.work.handBack", {
        personaId: await personaId(personaRef, HAND_BACK_USAGE),
        sessionId,
      }),
    );
    printResult(work, parsed);
    return;
  }
  if (action === "archive") {
    const sessionId = requiredArg(rest[0], ARCHIVE_USAGE);
    const work = await withDaemon(async () =>
      requestDaemon("personalAgent.work.archive", {
        personaId: await personaId(personaRef, ARCHIVE_USAGE),
        sessionId,
      }),
    );
    printResult(work, parsed);
    return;
  }
  throw new Error(`Usage:\n${personaWorkUsageLines().join("\n")}`);
}
