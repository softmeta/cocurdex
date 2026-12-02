import {
  AGENT_TOOLS_EXTENSION,
  DurableAgentTools,
} from "@cocurdex/agent-adapters/internal/pi-durable/durable-agent-tools";
import type { AgentToolInvoker } from "@cocurdex/agent-core";
import type { AgentToolDescriptor } from "@cocurdex/shared";
import type {
  ConversationId,
  Extension,
  PromptInput,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import { TOOL_SEARCH_TOOL_NAME } from "@earendil-works/pi-durable/tool-search";
import { describe, expect, it } from "vitest";

function invoker(
  tools: Array<{
    group: AgentToolDescriptor["group"];
    name: string;
    deferred?: true;
  }>,
  instructions?: string,
): AgentToolInvoker {
  return {
    async catalog() {
      return {
        caller: {
          sessionId: "s1",
          workspaceId: "w1",
          sessionKind: "personal",
          teamId: null,
        },
        tools: tools.map((tool) => ({
          ...tool,
          description: `${tool.group}_${tool.name}`,
          inputSchema: { type: "object", properties: {} },
        })),
        instructions,
      };
    },
    async call() {
      return { ok: true };
    },
  };
}

describe("DurableAgentTools", () => {
  it("isolates per-conversation tool extensions, renders catalog instructions, and gates deferred tool hints on tool_search", async () => {
    const installed = new Map<string, Extension>();
    const agentTools = new DurableAgentTools((extension) => {
      installed.set(extension.name, extension);
    });
    const baseExtension = agentTools.extension();
    installed.set(baseExtension.name, baseExtension);

    const personalId = 1 as ConversationId;
    const routineId = 2 as ConversationId;

    await agentTools.bind(
      personalId,
      invoker(
        [
          { group: "memory", name: "recall" },
          { group: "routine", name: "list", deferred: true },
        ],
        "Always follow persona memory policy.",
      ),
    );
    await agentTools.bind(
      routineId,
      invoker([{ group: "routine", name: "report" }]),
    );

    expect(agentTools.extensionNamesFor(personalId)).toEqual([
      AGENT_TOOLS_EXTENSION,
      "cocurdex-tool:memory_recall",
      "cocurdex-tool:routine_list",
    ]);
    expect(agentTools.extensionNamesFor(routineId)).toEqual([
      AGENT_TOOLS_EXTENSION,
      "cocurdex-tool:routine_report",
    ]);

    const instructionsSection = baseExtension.sections?.find(
      (section) => section.key === "cocurdex_agent_tools_instructions",
    );
    const deferredSection = baseExtension.sections?.find(
      (section) => section.key === "cocurdex_deferred_tools",
    );

    const promptInput = (
      conversationId: ConversationId,
      tools: ToolRegistration[],
      deferred: ToolRegistration[],
    ) =>
      ({
        conversationId,
        agent: { tools, deferred },
      }) as unknown as PromptInput;

    expect(
      await instructionsSection?.render(
        promptInput(personalId, [], []),
        {} as never,
      ),
    ).toBe("Always follow persona memory policy.");
    expect(
      await instructionsSection?.render(
        promptInput(routineId, [], []),
        {} as never,
      ),
    ).toBeUndefined();

    const routineListTool = installed.get("cocurdex-tool:routine_list")
      ?.tools?.[0] as ToolRegistration;
    const toolSearchTool = { name: TOOL_SEARCH_TOOL_NAME } as ToolRegistration;

    expect(
      await deferredSection?.render(
        promptInput(personalId, [toolSearchTool], [routineListTool]),
        {} as never,
      ),
    ).toContain("routine_list");
    expect(
      await deferredSection?.render(
        promptInput(personalId, [], [routineListTool]),
        {} as never,
      ),
    ).toBeUndefined();
  });
});
