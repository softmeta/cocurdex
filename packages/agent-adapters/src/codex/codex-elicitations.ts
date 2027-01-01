import type { CreateAgentSessionPayload } from "@cocurdex/agent-core";
import { createPermissionOptions } from "../shared";
import type { CodexAppServerRequest } from "./codex-app-server-client";
import { isRecord } from "./codex-app-server-events";

const elicitationMethod = "mcpServer/elicitation/request";

function readPersistScope(meta: Record<string, unknown> | null) {
  const offered = Array.isArray(meta?.persist) ? meta.persist : [meta?.persist];
  return ["session", "always"].find((scope) => offered.includes(scope)) ?? null;
}

function isConfirmation(params: Record<string, unknown>) {
  if (params.mode !== "form" || !isRecord(params.requestedSchema)) {
    return false;
  }
  const { properties } = params.requestedSchema;
  return !isRecord(properties) || Object.keys(properties).length === 0;
}

export function canHandleCodexElicitation(method: string) {
  return method === elicitationMethod;
}

/**
 * Codex asks to run an MCP tool through an elicitation with an empty form and
 * `_meta.codex_approval_kind: "mcp_tool_call"`, not through an item approval.
 */
export async function requestCodexElicitation(
  payload: CreateAgentSessionPayload,
  request: CodexAppServerRequest,
) {
  const params = isRecord(request.params) ? request.params : {};
  if (!isConfirmation(params)) {
    throw new Error(`Unsupported Codex elicitation: ${String(params.mode)}`);
  }

  const meta = isRecord(params._meta) ? params._meta : null;
  const serverName =
    typeof params.serverName === "string" ? params.serverName : "MCP";
  const persistScope = readPersistScope(meta);
  const resolution = await payload.requestPermission?.({
    sessionId: payload.session.id,
    providerId: payload.session.agentType,
    kind: "mcp",
    title: typeof params.message === "string" ? params.message : serverName,
    description: serverName,
    rawInput: meta?.tool_params ?? null,
    locations: [],
    options: createPermissionOptions([
      "reject_once",
      ...(persistScope ? (["allow_always"] as const) : []),
      "allow_once",
    ]),
  });
  const decision = resolution?.decision ?? "reject_once";

  if (!decision.startsWith("allow")) {
    return {
      action: decision === "cancelled" ? "cancel" : "decline",
      content: null,
      _meta: null,
    };
  }
  return {
    action: "accept",
    content: {},
    _meta:
      decision === "allow_always" && persistScope
        ? { persist: persistScope }
        : null,
  };
}
