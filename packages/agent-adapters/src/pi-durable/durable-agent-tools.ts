import type { AgentToolInvoker } from "@cocurdex/agent-core";
import { type AgentToolDescriptor, agentToolFullName } from "@cocurdex/shared";
import type { JsonValue } from "@earendil-works/chord/json";
import {
  type ConversationId,
  defineExtension,
  defineTool,
  type Extension,
  type PromptInput,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { TOOL_SEARCH_TOOL_NAME } from "@earendil-works/pi-durable/tool-search";

export const AGENT_TOOLS_EXTENSION = "cocurdex-agent-tools";

/** How long a resumed call waits for its session to bind after a daemon restart. */
const BINDING_TIMEOUT_MS = 60_000;

function toolExtensionName(name: string) {
  return `cocurdex-tool:${name}`;
}

/**
 * Names the deferred Cocurdex tools this conversation can call, so instructions that mention one
 * lead the model to load it. Listed whether or not a search loaded it yet, so the prompt stays stable.
 */
function renderDeferredTools(
  input: PromptInput,
  isAgentTool: (name: string) => boolean,
) {
  const allTools = [...input.agent.tools, ...input.agent.deferred];
  const hasToolSearch = allTools.some(
    (tool) => tool.name === TOOL_SEARCH_TOOL_NAME,
  );
  if (!hasToolSearch) return undefined;
  const names = allTools
    .filter((tool) => tool.deferred === true && isAgentTool(tool.name))
    .map((tool) => tool.name)
    .sort();
  if (names.length === 0) return undefined;
  return [
    `These Cocurdex tools are not offered upfront. Load one with ${TOOL_SEARCH_TOOL_NAME} (search by its name or purpose) before calling it:`,
    names.join(", "),
  ].join("\n");
}

/** Any JSON value: daemon tools answer with JSON, which code mode scripts receive as a value. */
const ANY_JSON_SCHEMA = {};

function resultText(result: unknown) {
  if (typeof result === "string") return result;
  return JSON.stringify(result ?? null, null, 2);
}

function resultValue(result: unknown): JsonValue {
  if (typeof result === "string") return result;
  return JSON.parse(JSON.stringify(result ?? null)) as JsonValue;
}

/**
 * Cocurdex agent tools for durable conversations. Each tool is installed in its own extension so
 * every conversation selects only the tools its session catalog grants without leaking tools or
 * invalidating prompt caches across sessions.
 */
export class DurableAgentTools {
  private readonly descriptors = new Map<string, AgentToolDescriptor>();
  private readonly invokers = new Map<ConversationId, AgentToolInvoker>();
  private readonly allowedTools = new Map<ConversationId, Set<string>>();
  private readonly instructions = new Map<ConversationId, string>();
  private readonly waiters = new Map<
    ConversationId,
    Array<(invoker: AgentToolInvoker) => void>
  >();

  constructor(
    private readonly install: (extension: Extension) => void = () => undefined,
  ) {}

  /** Registers descriptors into the host registry without binding a conversation. */
  registerDescriptors(descriptors: readonly AgentToolDescriptor[]) {
    for (const descriptor of descriptors) {
      const name = agentToolFullName(descriptor);
      this.descriptors.set(name, descriptor);
      this.install(this.toolExtension(name, descriptor));
    }
  }

  /** Binds a conversation's invoker and registers its exact tool catalog and instructions. */
  async bind(conversationId: ConversationId, invoker: AgentToolInvoker) {
    this.invokers.set(conversationId, invoker);
    for (const resolve of this.waiters.get(conversationId) ?? []) {
      resolve(invoker);
    }
    this.waiters.delete(conversationId);
    const catalog = await invoker.catalog();
    const allowed = new Set<string>();
    for (const descriptor of catalog.tools) {
      const name = agentToolFullName(descriptor);
      allowed.add(name);
      if (!this.descriptors.has(name)) {
        this.descriptors.set(name, descriptor);
        this.install(this.toolExtension(name, descriptor));
      }
    }
    this.allowedTools.set(conversationId, allowed);
    if (catalog.instructions) {
      this.instructions.set(conversationId, catalog.instructions);
    } else {
      this.instructions.delete(conversationId);
    }
  }

  unbind(conversationId: ConversationId, invoker: AgentToolInvoker) {
    if (this.invokers.get(conversationId) === invoker) {
      this.invokers.delete(conversationId);
      this.allowedTools.delete(conversationId);
      this.instructions.delete(conversationId);
    }
  }

  /** Extension names this conversation should select (sections + its own bound tools). */
  extensionNamesFor(conversationId: ConversationId): string[] {
    const allowed = this.allowedTools.get(conversationId);
    if (!allowed || allowed.size === 0) return [AGENT_TOOLS_EXTENSION];
    return [
      AGENT_TOOLS_EXTENSION,
      ...[...allowed].sort().map(toolExtensionName),
    ];
  }

  extension(): Extension {
    return defineExtension({
      name: AGENT_TOOLS_EXTENSION,
      tools: [],
      sections: [
        {
          key: "cocurdex_agent_tools_instructions",
          render: (input) => this.instructions.get(input.conversationId),
        },
        {
          key: "cocurdex_deferred_tools",
          render: (input) => {
            const allowed = this.allowedTools.get(input.conversationId);
            return renderDeferredTools(input, (name) =>
              allowed ? allowed.has(name) : this.descriptors.has(name),
            );
          },
        },
      ],
    });
  }

  private toolExtension(name: string, descriptor: AgentToolDescriptor) {
    return defineExtension({
      name: toolExtensionName(name),
      tools: [this.tool(name, descriptor)],
    });
  }

  private tool(name: string, descriptor: AgentToolDescriptor) {
    return defineTool({
      name,
      description: descriptor.description,
      parameters: descriptor.inputSchema,
      replay: descriptor.readOnly ? "safe" : "unsafe",
      deferred: descriptor.deferred,
      structuredOutputSchema: ANY_JSON_SCHEMA,
      execute: async (args, api) => {
        const invoker = await this.invokerFor(api.conversationId);
        const result = await invoker.call(name, args ?? {});
        return {
          output: [{ type: "text", text: resultText(result) }],
          structuredOutput: resultValue(result),
        };
      },
    }) as ToolRegistration;
  }

  private invokerFor(conversationId: ConversationId) {
    const bound = this.invokers.get(conversationId);
    if (bound) return Promise.resolve(bound);
    return new Promise<AgentToolInvoker>((resolve, reject) => {
      const timer = setTimeout(() => {
        const waiting = this.waiters.get(conversationId) ?? [];
        this.waiters.set(
          conversationId,
          waiting.filter((entry) => entry !== deliver),
        );
        reject(new Error("Cocurdex tools are not available to this session"));
      }, BINDING_TIMEOUT_MS);
      timer.unref?.();
      const deliver = (invoker: AgentToolInvoker) => {
        clearTimeout(timer);
        resolve(invoker);
      };
      this.waiters.set(conversationId, [
        ...(this.waiters.get(conversationId) ?? []),
        deliver,
      ]);
    });
  }
}
