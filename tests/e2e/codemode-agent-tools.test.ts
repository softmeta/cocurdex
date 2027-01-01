import { requestDaemon } from "@cocurdex/daemon/client";
import {
  PERSONAL_AGENT_DELEGATED_BLOCKED_TOOLS,
  type PersonalAgentRecord,
} from "@cocurdex/shared";
import { saveStubProvider } from "@cocurdex/test-harness/helpers/chat-session";
import { spawnDaemon } from "@cocurdex/test-harness/helpers/daemon-process";
import { startStubLlmServer } from "@cocurdex/test-harness/helpers/llm-stub";
import { expect, it } from "vitest";
import { runCli } from "./helpers/cli";

it("hands a code mode script a Cocurdex tool's result as a value", async () => {
  const stub = await startStubLlmServer();
  const daemon = await spawnDaemon();
  try {
    await saveStubProvider(daemon, stub);
    const now = new Date().toISOString();
    await requestDaemon(
      "provider.model.save",
      {
        model: {
          providerId: "e2e-stub",
          modelId: "e2e-agent-model",
          name: "e2e-agent-model",
          api: "openai-completions",
          enabled: true,
          source: "manual",
          capabilities: ["chat", "agent"],
          createdAt: now,
          updatedAt: now,
        },
      },
      daemon.options,
    );
    const cli = async <T>(args: string[]) => {
      const result = await runCli([...args, "--json"], {
        userDataPath: daemon.userDataPath,
      });
      return {
        code: result.code,
        value: result.code === 0 ? (JSON.parse(result.stdout) as T) : null,
      };
    };
    const { value: coach } = await cli<PersonalAgentRecord>([
      "persona",
      "create",
      "--name",
      "Coach",
      "--provider",
      "e2e-stub",
      "--model",
      "e2e-agent-model",
    ]);
    expect(coach).not.toBeNull();
    const script = [
      "const filed = await tools.request_file({",
      '  kind: "setup", key: "tool:gh", title: "Install the GitHub CLI",',
      "});",
      'return [typeof filed, filed.status, filed.title].join(":");',
    ].join("\n");
    stub.plan = {
      kind: "script",
      turns: [
        { toolCalls: [{ name: "codemode", arguments: { code: script } }] },
        { text: ["Filed it"] },
      ],
    };
    await cli(["persona", "send", "Coach", "Set up GitHub", "--wait"]);

    const replies = JSON.stringify(stub.requests.at(-1)?.body.messages);
    expect(replies).toContain("object:open:Install the GitHub CLI");
    const request = stub.requests.at(-1);
    const tools = (request?.body.tools ?? []) as {
      function: { name: string };
    }[];
    const offered = tools.map((tool) => tool.function.name);
    expect(offered).toEqual(expect.arrayContaining(["codemode", "read"]));
    for (const blocked of PERSONAL_AGENT_DELEGATED_BLOCKED_TOOLS) {
      expect(offered).not.toContain(blocked);
    }
  } finally {
    await daemon.dispose();
    await stub.close();
  }
});
