import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { requestDaemon } from "@cocurdex/daemon/client";
import type {
  AgentPermissionMode,
  MessageRecord,
  SessionObservationSnapshot,
} from "@cocurdex/shared";
import { createTempDirs } from "@cocurdex/test-fixtures/temp-dirs";
import { saveStubProvider } from "@cocurdex/test-harness/helpers/chat-session";
import {
  type DaemonProcess,
  spawnDaemon,
} from "@cocurdex/test-harness/helpers/daemon-process";
import {
  type StubLlmServer,
  startStubLlmServer,
} from "@cocurdex/test-harness/helpers/llm-stub";
import { trustWorkspaces } from "@cocurdex/test-harness/helpers/workspace-trust";
import { afterAll, describe, expect, it } from "vitest";

const tempDirs = createTempDirs();
afterAll(() => tempDirs.cleanup());

async function eventually<T>(
  read: () => Promise<T>,
  accept: (value: T) => boolean,
  timeoutMs = 30_000,
) {
  const deadline = Date.now() + timeoutMs;
  let value = await read();
  while (!accept(value)) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out; last value: ${JSON.stringify(value)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    value = await read();
  }
  return value;
}

async function startPiSession(
  daemon: DaemonProcess,
  stub: StubLlmServer,
  rootPath: string,
  permissionMode: AgentPermissionMode | null,
  { trusted = true }: { trusted?: boolean } = {},
) {
  const providerSnapshot = await saveStubProvider(daemon, stub);
  const now = new Date().toISOString();
  await requestDaemon(
    "workspace.save",
    {
      workspace: {
        id: "rewind-workspace",
        name: "rewind-workspace",
        rootPaths: [rootPath],
        createdAt: now,
        updatedAt: now,
        lastOpenedAt: now,
        sortOrder: 1000,
      },
    },
    daemon.options,
  );
  if (trusted) await trustWorkspaces(daemon.options);
  return requestDaemon(
    "session.configure",
    {
      id: crypto.randomUUID(),
      workspaceId: "rewind-workspace",
      sessionKind: "main",
      title: "Rewind",
      agentType: "pi",
      writeMode: "read-only",
      sessionModeId: null,
      permissionMode: permissionMode ?? undefined,
      providerSnapshot,
    },
    daemon.options,
  );
}

function session(daemon: DaemonProcess, sessionId: string) {
  return async (): Promise<SessionObservationSnapshot> => {
    const value = await requestDaemon(
      "session.snapshot",
      { sessionId },
      daemon.options,
    );
    if (!value) throw new Error(`Session ${sessionId} was not found`);
    return value;
  };
}

function send(daemon: DaemonProcess, sessionId: string, content: string) {
  return requestDaemon(
    "session.send",
    { sessionId, messageId: crypto.randomUUID(), content },
    daemon.options,
  );
}

function answers(messages: MessageRecord[]) {
  return messages.filter(
    (message) => message.role === "assistant" && message.kind === "response",
  );
}

function writeFile(content: string) {
  return {
    toolCalls: [{ name: "write", arguments: { path: "notes.txt", content } }],
  };
}

function userMessages(messages: MessageRecord[]) {
  return messages.filter((message) => message.role === "user");
}

describe("pi rewind", () => {
  it("restarts from an earlier message, restoring its files and the conversation the model sees", async () => {
    const stub = await startStubLlmServer();
    const rootPath = tempDirs.createSync("cocu-rewind-");
    const daemon = await spawnDaemon();
    try {
      const { id } = await startPiSession(
        daemon,
        stub,
        rootPath,
        "pi-full-access",
      );
      const read = session(daemon, id);
      const idle = (count: number) => (state: SessionObservationSnapshot) =>
        answers(state.messages).length === count && !state.activeRun;
      stub.plan = {
        kind: "script",
        turns: [
          writeFile("first"),
          { text: ["Wrote first"] },
          writeFile("second"),
          { text: ["Wrote second"] },
          { text: ["Third answer"] },
        ],
      };

      await send(daemon, id, "Write the first draft");
      await eventually(read, idle(1));
      await send(daemon, id, "Rewrite it as the second draft");
      const afterTwo = await eventually(read, idle(2));
      expect(readFileSync(path.join(rootPath, "notes.txt"), "utf8")).toBe(
        "second",
      );

      const second = userMessages(afterTwo.messages)[1];
      const rewound = await requestDaemon(
        "session.rewind",
        { sessionId: id, messageId: second.id },
        daemon.options,
      );
      expect(rewound).toMatchObject({
        status: "rewound",
        prompt: "Rewrite it as the second draft",
      });
      expect(readFileSync(path.join(rootPath, "notes.txt"), "utf8")).toBe(
        "first",
      );
      const afterRewind = await read();
      expect(userMessages(afterRewind.messages).map((m) => m.content)).toEqual([
        "Write the first draft",
      ]);
      expect(answers(afterRewind.messages)).toHaveLength(1);

      const before = stub.requests.length;
      await send(daemon, id, "Now a different follow-up");
      await eventually(read, idle(2));
      const seen = JSON.stringify(stub.requests[before]?.body.messages);
      expect(seen).toContain("Write the first draft");
      expect(seen).toContain("Now a different follow-up");
      expect(seen).not.toContain("Rewrite it as the second draft");

      const first = userMessages((await read()).messages)[0];
      await requestDaemon(
        "session.rewind",
        { sessionId: id, messageId: first.id },
        daemon.options,
      );
      expect(existsSync(path.join(rootPath, "notes.txt"))).toBe(false);
      expect((await read()).messages).toEqual([]);
    } finally {
      await daemon.stop();
      await stub.close();
    }
  });
});
