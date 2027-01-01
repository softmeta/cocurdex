import type { InitializeResponse } from "@agentclientprotocol/sdk/unstable";
import { compareAgentVersions, parseAgentVersion } from "@cocurdex/shared";

const RUN_WORKFLOW_SKILL_RELEASE_RANGE = ["1.4.2", "1.4.5"] as const;
const PROMPT_STEERING_RELEASE = "1.5.0";

/**
 * Antigravity 1.4.2 through 1.4.5 materialize `skills/system/run-workflow/SKILL.md`
 * into the session cwd unless the `run_workflow` tool is disabled. Older builds
 * leave the workspace alone, so the workaround stays scoped to that range.
 */
export function antigravityWritesRunWorkflowSkill(
  version: string | null | undefined,
): boolean {
  const parsed = parseAgentVersion(version);
  if (!parsed) {
    return false;
  }
  const [minimum, maximum] = RUN_WORKFLOW_SKILL_RELEASE_RANGE;
  return (
    compareAgentVersions(parsed, minimum) >= 0 &&
    compareAgentVersions(parsed, maximum) <= 0
  );
}

/** From 1.5.0 a second `session/prompt` joins the running turn; older builds queue it. */
export function antigravitySteersWithPrompt(initialized: InitializeResponse) {
  const version = parseAgentVersion(initialized.agentInfo?.version);
  return (
    version !== null &&
    compareAgentVersions(version, PROMPT_STEERING_RELEASE) >= 0
  );
}

export function antigravitySessionMeta(
  initialized: InitializeResponse,
): Record<string, unknown> | undefined {
  return antigravityWritesRunWorkflowSkill(initialized.agentInfo?.version)
    ? { antigravity: { disabledTools: ["run_workflow"] } }
    : undefined;
}
