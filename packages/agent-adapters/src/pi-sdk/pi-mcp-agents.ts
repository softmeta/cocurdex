import {
  isManagedApplicationServer,
  mcpServerAgents,
  mcpServerAllowsPersona,
  PI_MCP_AGENT_ID,
} from "@cocurdex/shared";
import type { LoadedMcpConfig } from "@earendil-works/pi-coding-agent/mcp-config";

export interface OnlyPiMcpServersOptions {
  personaId?: string | null;
}

export function onlyPiMcpServers(
  loaded: LoadedMcpConfig,
  options?: OnlyPiMcpServersOptions,
): LoadedMcpConfig {
  const personaId = options?.personaId ?? null;
  return {
    ...loaded,
    servers: loaded.servers.filter((entry) => {
      const config = entry.config as unknown as Record<string, unknown>;
      if (isManagedApplicationServer(config)) return false;
      if (entry.scope === "project") return true;
      if (!mcpServerAgents(config).includes(PI_MCP_AGENT_ID)) return false;
      return mcpServerAllowsPersona(config, personaId);
    }),
  };
}
