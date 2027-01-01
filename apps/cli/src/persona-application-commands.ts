import { requestDaemon } from "@cocurdex/daemon/client";
import { withDaemon } from "./daemon-command";
import {
  getRequiredFlag,
  type ParsedArgs,
  printResult,
  printRows,
} from "./parse-args";
import { findPersonaByRef } from "./persona-commands";

const ACTIONS_USAGE = "cocurdex persona actions [<persona>] [--json]";
const RULE_LIST_USAGE = "cocurdex persona rule list <persona> [--json]";
const RULE_SET_USAGE =
  "cocurdex persona rule set <persona> --connection <application-connection-id> --tool <name> --rule allow|ask|default [--json]";

const RULES = { allow: "allow", ask: "ask", default: null } as const;

export function personaApplicationUsageLines() {
  return [ACTIONS_USAGE, RULE_LIST_USAGE, RULE_SET_USAGE].map(
    (usage) => `  ${usage}`,
  );
}

export async function handlePersonaActionsCommand(
  [ref]: string[],
  parsed: ParsedArgs,
) {
  const actions = await withDaemon(async () =>
    requestDaemon("personalAgent.actions.list", {
      personaId: ref ? (await findPersonaByRef(ref)).id : null,
    }),
  );
  printRows(
    actions,
    ["id", "state", "applicationName", "tool", "risk", "createdAt"],
    parsed,
  );
}

export async function handlePersonaRuleCommand(
  [action, ref]: string[],
  parsed: ParsedArgs,
) {
  if (action === "list" && ref) {
    const rules = await withDaemon(async () =>
      requestDaemon("personalAgent.applicationRule.list", {
        personaId: (await findPersonaByRef(ref)).id,
      }),
    );
    printRows(rules, ["connectionId", "tool", "rule"], parsed);
    return;
  }
  if (action === "set" && ref) {
    const connectionId = getRequiredFlag(parsed, "connection");
    const tool = getRequiredFlag(parsed, "tool");
    const choice = getRequiredFlag(parsed, "rule");
    if (!(choice in RULES)) {
      throw new Error("--rule must be allow, ask, or default");
    }
    printResult(
      await withDaemon(async () =>
        requestDaemon("personalAgent.applicationRule.set", {
          personaId: (await findPersonaByRef(ref)).id,
          connectionId,
          tool,
          rule: RULES[choice as keyof typeof RULES],
        }),
      ),
      parsed,
    );
    return;
  }
  throw new Error(`Usage:\n  ${RULE_LIST_USAGE}\n  ${RULE_SET_USAGE}`);
}
