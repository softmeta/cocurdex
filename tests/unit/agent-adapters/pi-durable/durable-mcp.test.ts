import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { DurableMcpServers } from "@cocurdex/agent-adapters/internal/pi-durable/durable-mcp";
import { createTempDirs } from "@cocurdex/test-fixtures/temp-dirs";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Extension } from "@earendil-works/pi-durable";
import { afterAll, describe, expect, it } from "vitest";

const tempDirs = createTempDirs();
const fixtureServer = createRequire(import.meta.url).resolve(
  "./fixtures/mcp-stdio-fixture.mjs",
);

afterAll(() => tempDirs.cleanup());

async function waitFor<T>(read: () => T | undefined, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Timed out waiting for MCP extension tools");
}

describe("DurableMcpServers", () => {
  it("skips project MCP servers when untrusted and bridges namespace and structured output when trusted", async () => {
    const agentDir = await tempDirs.create("cocurdex-durable-mcp-agent-");
    const workspaceRoot = await tempDirs.create("cocurdex-durable-mcp-ws-");
    await mkdir(path.join(workspaceRoot, ".pi"), { recursive: true });
    await writeFile(
      path.join(workspaceRoot, ".pi", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          "my-project": {
            command: process.execPath,
            args: [fixtureServer],
            description: "Project tools",
          },
        },
      }),
    );

    const installed = new Map<string, Extension>();
    const mcp = new DurableMcpServers(agentDir, (extension) => {
      installed.set(extension.name, extension);
    });

    try {
      expect(mcp.ensure(workspaceRoot, false)).toEqual([]);
      expect(installed.size).toBe(0);

      expect(mcp.ensure(workspaceRoot, true)).toEqual(["mcp:my-project"]);
      expect(installed.get("mcp:my-project")?.namespace).toMatchObject({
        name: "mcp__my_project",
      });

      const populated = await waitFor(() => {
        const extension = installed.get("mcp:my-project");
        return extension?.tools && extension.tools.length > 0
          ? extension
          : undefined;
      });

      expect(populated.namespace).toEqual({
        name: "mcp__my_project",
        description:
          'Project tools\nTools of the MCP server "my-project" (find them with searchTools()).',
        instructions: "Use project fixture tools for verification.",
      });
      const tool = populated.tools?.[0];
      expect(tool?.name).toBe("mcp__my_project__ping");
      expect(tool?.structuredOutputSchema).toBeDefined();

      const result = await tool?.execute(
        { value: "hello" },
        {} as never,
        BACKGROUND_CONTEXT,
      );
      expect(result).toMatchObject({
        isError: false,
        output: [{ type: "text", text: "pong:hello" }],
        details: { server: "my-project", tool: "ping" },
        structuredOutput: {
          content: [{ type: "text", text: "pong:hello" }],
          structuredContent: { pong: "hello" },
        },
      });
      expect(
        (result as { structuredOutput?: Record<string, unknown> })
          ?.structuredOutput?._meta,
      ).toBeUndefined();
    } finally {
      await mcp.close();
    }
  });
});
