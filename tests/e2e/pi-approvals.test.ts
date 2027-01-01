import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { killProcessTree } from "@cocurdex/agent-adapters";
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

async function crash(daemon: DaemonProcess) {
  if (process.platform === "win32" && daemon.child.pid) {
    await killProcessTree(daemon.child.pid);
  } else {
    daemon.child.kill("SIGKILL");
  }
  await daemon.exit;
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
        id: "approvals-workspace",
        name: "approvals-workspace",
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
      workspaceId: "approvals-workspace",
      sessionKind: "main",
      title: "Approvals",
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

const writeNotes = {
  toolCalls: [
    { name: "write", arguments: { path: "notes.txt", content: "approved" } },
  ],
};

describe("pi tool approvals", () => {
  it("runs a gated write only after the user allows it", async () => {
    const stub = await startStubLlmServer();
    const rootPath = tempDirs.createSync("cocu-approvals-");
    const daemon = await spawnDaemon();
    try {
      const { id } = await startPiSession(daemon, stub, rootPath, "pi-ask");
      const read = session(daemon, id);
      stub.plan = {
        kind: "script",
        turns: [
          writeNotes,
          { text: ["Skipped"] },
          writeNotes,
          { text: ["Saved"] },
        ],
      };

      await send(daemon, id, "Save the notes");
      const denied = await eventually(
        read,
        (state) => state.interactions.permissions.length === 1,
      );
      expect(denied.interactions.permissions[0]).toMatchObject({
        kind: "write",
        access: { operation: "edit", path: "notes.txt" },
      });
      await requestDaemon(
        "permission.resolve",
        {
          requestId: denied.interactions.permissions[0].id,
          optionId: "reject_once",
        },
        daemon.options,
      );
      await eventually(
        read,
        (state) => answers(state.messages).length === 1 && !state.activeRun,
      );
      expect(existsSync(path.join(rootPath, "notes.txt"))).toBe(false);

      await send(daemon, id, "Save them after all");
      const allowed = await eventually(
        read,
        (state) => state.interactions.permissions.length === 1,
      );
      await requestDaemon(
        "permission.resolve",
        {
          requestId: allowed.interactions.permissions[0].id,
          optionId: "allow_once",
        },
        daemon.options,
      );
      await eventually(read, (state) => answers(state.messages).length === 2);
      expect(readFileSync(path.join(rootPath, "notes.txt"), "utf8")).toBe(
        "approved",
      );
    } finally {
      await daemon.stop();
      await stub.close();
    }
  });

  it("asks again for a write the daemon crashed while it waited", async () => {
    const stub = await startStubLlmServer();
    const userDataPath = tempDirs.createSync("cocu-approvals-data-");
    const rootPath = tempDirs.createSync("cocu-approvals-");
    let daemon = await spawnDaemon({ userDataPath });
    try {
      const { id } = await startPiSession(daemon, stub, rootPath, "pi-ask");
      stub.plan = { kind: "script", turns: [writeNotes, { text: ["Saved"] }] };
      await send(daemon, id, "Save the notes");
      await eventually(
        session(daemon, id),
        (state) => state.interactions.permissions.length === 1,
      );
      await crash(daemon);

      daemon = await spawnDaemon({ userDataPath });
      const read = session(daemon, id);
      const asked = await eventually(
        read,
        (state) => state.interactions.permissions.length === 1,
      );
      expect(existsSync(path.join(rootPath, "notes.txt"))).toBe(false);
      await requestDaemon(
        "permission.resolve",
        {
          requestId: asked.interactions.permissions[0].id,
          optionId: "allow_once",
        },
        daemon.options,
      );
      const done = await eventually(
        read,
        (state) => answers(state.messages).length === 1 && !state.activeRun,
      );
      expect(answers(done.messages)[0]?.content).toBe("Saved");
      expect(readFileSync(path.join(rootPath, "notes.txt"), "utf8")).toBe(
        "approved",
      );
    } finally {
      await daemon.stop();
      await stub.close();
    }
  });

  it("asks before writing in a workspace the user has not trusted, until they trust it", async () => {
    const stub = await startStubLlmServer();
    const rootPath = tempDirs.createSync("cocu-approvals-");
    const daemon = await spawnDaemon();
    try {
      const { id } = await startPiSession(daemon, stub, rootPath, null, {
        trusted: false,
      });
      const read = session(daemon, id);
      stub.plan = {
        kind: "script",
        turns: [
          writeNotes,
          { text: ["Skipped"] },
          writeNotes,
          { text: ["Saved"] },
        ],
      };

      await send(daemon, id, "Save the notes");
      const asked = await eventually(
        read,
        (state) => state.interactions.permissions.length === 1,
      );
      await requestDaemon(
        "permission.resolve",
        {
          requestId: asked.interactions.permissions[0].id,
          optionId: "reject_once",
        },
        daemon.options,
      );
      await eventually(
        read,
        (state) => answers(state.messages).length === 1 && !state.activeRun,
      );
      expect(existsSync(path.join(rootPath, "notes.txt"))).toBe(false);

      const trusted = await requestDaemon(
        "workspace.setTrust",
        { workspaceId: "approvals-workspace", trusted: true },
        daemon.options,
      );
      expect(trusted.trustedAt).toEqual(expect.any(String));
      await send(daemon, id, "Save them now");
      const done = await eventually(
        read,
        (state) => answers(state.messages).length === 2 && !state.activeRun,
      );
      expect(done.interactions.permissions).toEqual([]);
      expect(readFileSync(path.join(rootPath, "notes.txt"), "utf8")).toBe(
        "approved",
      );
    } finally {
      await daemon.stop();
      await stub.close();
    }
  });

  it("hands the user's answer to ask_user back to the model", async () => {
    const stub = await startStubLlmServer();
    const rootPath = tempDirs.createSync("cocu-approvals-");
    const daemon = await spawnDaemon();
    try {
      const { id } = await startPiSession(daemon, stub, rootPath, "pi-ask");
      const read = session(daemon, id);
      stub.plan = {
        kind: "script",
        turns: [
          {
            toolCalls: [
              {
                name: "ask_user",
                arguments: { question: "Which color should the button be?" },
              },
            ],
          },
          { text: ["Blue it is"] },
        ],
      };
      await send(daemon, id, "Style the button");
      const asked = await eventually(
        read,
        (state) => state.interactions.questions.length === 1,
      );
      expect(asked.interactions.questions[0]?.question).toBe(
        "Which color should the button be?",
      );
      await requestDaemon(
        "question.resolve",
        { questionId: asked.interactions.questions[0].id, answer: "Blue" },
        daemon.options,
      );
      await eventually(read, (state) => answers(state.messages).length === 1);
      expect(JSON.stringify(stub.requests.at(-1)?.body.messages)).toContain(
        "The user answered: Blue",
      );
    } finally {
      await daemon.stop();
      await stub.close();
    }
  });
});
