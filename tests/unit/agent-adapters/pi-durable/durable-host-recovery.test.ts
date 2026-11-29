import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { closeDurableHosts } from "@cocurdex/agent-adapters";
import { getDurableHost } from "@cocurdex/agent-adapters/internal/pi-durable/durable-host";
import { createDurablePiSession } from "@cocurdex/agent-adapters/internal/pi-durable/durable-session";
import { createTempDirs } from "@cocurdex/test-fixtures/temp-dirs";
import { startStubLlmServer } from "@cocurdex/test-harness/helpers/llm-stub";
import { afterAll, describe, expect, it } from "vitest";
import {
  chatSession,
  closeDatabases,
  stubSnapshot,
  useCocurdexDatabase,
} from "./durable-fixtures";

const tempDirs = createTempDirs();
afterAll(async () => {
  await closeDurableHosts();
  closeDatabases();
  await tempDirs.cleanup();
});

describe("a durable storage error", () => {
  it("ends that turn, and the next turn reopens the same conversation", {
    timeout: 30_000,
  }, async () => {
    const stub = await startStubLlmServer();
    try {
      const userDataPath = await tempDirs.create("cocurdex-durable-recovery-");
      const { database } = useCocurdexDatabase(userDataPath);
      const snapshot = stubSnapshot(stub.baseUrl);
      const providerConfig = { ...snapshot, apiKey: "stub-key" };
      const session = createDurablePiSession(
        {
          session: chatSession(snapshot),
          workspaceRootPath: path.join(userDataPath, "chat"),
          userDataPath,
          providerConfig,
          providerSession: null,
        },
        () => {},
      );
      const send = (content: string) =>
        session.sendMessage({
          messageId: crypto.randomUUID(),
          content,
          history: [],
          providerConfig,
        });

      stub.plan = { kind: "stream", chunks: ["Noted"] };
      await send("My cat is called Miso");
      const failed = await getDurableHost(userDataPath).harness();
      const holder = new DatabaseSync(database.durableDatabasePath);
      holder.exec("BEGIN IMMEDIATE");
      try {
        await send("Still there?").catch(() => undefined);
      } finally {
        holder.exec("ROLLBACK");
        holder.close();
      }
      await expect(failed.closed).resolves.toMatchObject({ kind: "failed" });

      stub.plan = { kind: "stream", chunks: ["Miso"] };
      const response = await send("What is my cat called?");
      await session.dispose();

      expect(response.content).toBe("Miso");
      expect(JSON.stringify(stub.requests.at(-1)?.body.messages)).toContain(
        "My cat is called Miso",
      );
    } finally {
      await stub.close();
    }
  });
});
