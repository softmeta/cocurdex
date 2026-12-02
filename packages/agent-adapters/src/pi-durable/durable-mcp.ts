import type { JsonValue } from "@earendil-works/chord/json";
import { loadMcpConfig } from "@earendil-works/pi-coding-agent/mcp-config";
import {
  createDefaultTransport,
  McpOAuthCredentialStore,
  McpServerConnection,
} from "@earendil-works/pi-coding-agent/mcp-runtime";
import {
  defineExtension,
  defineTool,
  type Extension,
  type ToolNamespace,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import {
  createMcpResultSchema,
  createMcpToolName,
  limitMcpContent,
  mcpNamespace,
  mcpServerSummary,
  normalizeMcpInputSchema,
  toMcpModelContent,
} from "@earendil-works/pi-mcp";
import { logAdapterDiagnostic } from "../diagnostics";
import { onlyPiMcpServers } from "../pi-sdk/pi-mcp-agents";

type McpEntry = ReturnType<typeof loadMcpConfig>["servers"][number];

function connectionKey(entry: McpEntry) {
  return `${entry.source}\u0000${entry.name}`;
}

function extensionName(entry: McpEntry) {
  return `mcp:${entry.name}`;
}

function serverNamespace(
  entry: McpEntry,
  instructions?: string,
): ToolNamespace {
  const summary = mcpServerSummary(entry.config.description, instructions);
  const tools = `Tools of the MCP server "${entry.name}" (find them with searchTools()).`;
  return {
    name: mcpNamespace(entry.name),
    description: summary ? `${summary}\n${tools}` : tools,
    ...(instructions ? { instructions } : {}),
  };
}

/**
 * MCP servers configured for pi, bridged into durable tools. Each server is one extension whose
 * tools are deferred: the model finds them with `tool_search` and code mode scripts call them.
 * Calls are not replay-safe, since a server tool may change the outside world.
 */
export class DurableMcpServers {
  private readonly connections = new Map<string, McpServerConnection>();
  private readonly readOnlyToolsByServer = new Map<string, Set<string>>();
  private credentials: McpOAuthCredentialStore | null = null;

  constructor(
    private readonly agentDir: string,
    private readonly install: (extension: Extension) => void,
  ) {}

  /** Whether an MCP tool explicitly declared readOnlyHint: true. */
  isReadOnlyTool(toolName: string): boolean {
    for (const tools of this.readOnlyToolsByServer.values()) {
      if (tools.has(toolName)) return true;
    }
    return false;
  }

  /** Connects the servers configured for `cwd`; returns their extensions' names. */
  ensure(
    cwd: string,
    projectTrusted = true,
    personaId?: string | null,
  ): string[] {
    const loaded = onlyPiMcpServers(
      loadMcpConfig({ agentDir: this.agentDir, cwd, projectTrusted }),
      { personaId },
    );
    const names: string[] = [];
    for (const entry of loaded.servers) {
      if (entry.config.enabled === false) continue;
      names.push(extensionName(entry));
      const key = connectionKey(entry);
      if (this.connections.has(key)) continue;
      this.install(
        defineExtension({
          name: extensionName(entry),
          namespace: serverNamespace(entry),
          tools: [],
        }),
      );
      this.connections.set(key, this.connect(entry, cwd));
    }
    return names;
  }

  async close() {
    const connections = [...this.connections.values()];
    this.connections.clear();
    this.readOnlyToolsByServer.clear();
    await Promise.allSettled(connections.map((entry) => entry.close()));
  }

  private connect(entry: McpEntry, cwd: string) {
    this.credentials ??= new McpOAuthCredentialStore();
    const connection = new McpServerConnection({
      entry,
      cwd,
      createTransport: createDefaultTransport,
      credentials: this.credentials,
      onTools: (connected) => this.install(this.extension(connected)),
      onChange: (connected) => {
        if (connected.error) {
          logAdapterDiagnostic("info", "pi-durable: mcp server changed", {
            server: connected.name,
            state: connected.state,
            error: connected.error,
          });
        }
      },
    });
    void connection.getClient().catch(() => undefined);
    return connection;
  }

  private extension(connection: McpServerConnection): Extension {
    const taken = new Set<string>();
    const readOnlyTools = new Set<string>();
    const tools = connection.tools.map((tool) => {
      const name = createMcpToolName(connection.name, tool.name, (candidate) =>
        taken.has(candidate),
      );
      taken.add(name);
      if (tool.annotations?.readOnlyHint === true) {
        readOnlyTools.add(name);
      }
      const title = tool.title ?? tool.annotations?.title;
      return defineTool({
        name,
        description:
          tool.description?.trim() ||
          title ||
          `MCP tool ${tool.name} from server ${connection.name}`,
        parameters: normalizeMcpInputSchema(tool.inputSchema),
        structuredOutputSchema: createMcpResultSchema(tool.outputSchema),
        deferred: true,
        execute: async (args, _api, context) => {
          const result = await connection.callTool(
            tool.name,
            (args ?? {}) as Record<string, unknown>,
            { signal: context.abortSignal, timeoutMs: connection.timeoutMs },
          );
          const modelContent = await toMcpModelContent(connection.name, result);
          if (
            result.isError &&
            !modelContent.some(
              (block) => block.type === "text" && block.text.trim() !== "",
            )
          ) {
            modelContent.push({
              type: "text",
              text: `MCP tool ${connection.name}/${tool.name} returned an error`,
            });
          }
          const { content } = await limitMcpContent(modelContent);
          const { _meta: _dropped, ...whole } = result;
          return {
            output: content,
            isError: result.isError === true,
            details: { server: connection.name, tool: tool.name },
            structuredOutput: whole as unknown as JsonValue,
          };
        },
      }) as ToolRegistration;
    });
    this.readOnlyToolsByServer.set(
      connectionKey(connection.entry),
      readOnlyTools,
    );
    return defineExtension({
      name: extensionName(connection.entry),
      namespace: serverNamespace(connection.entry, connection.instructions),
      tools,
    });
  }
}
