import path from "node:path";
import { closeDurableHosts } from "@cocurdex/agent-adapters";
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

describe("a turn stopped before its prompt reaches the harness", () => {
  it("ends without sending the prompt, as when Stop lands during a cold compaction", async () => {
    const stub = await startStubLlmServer();
    try {
      const userDataPath = await tempDirs.create(
        "cocurdex-durable-early-stop-",
      );
      useCocurdexDatabase(userDataPath);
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
      const answered = stub.requests.length;

      stub.plan = { kind: "stream", chunks: ["A poem"] };
      const stopped = send("Write a poem about her");
      session.stop();
      await stopped;
      stub.plan = { kind: "stream", chunks: ["Hello"] };
      await send("Say hello");
      await session.dispose();

      const sent = stub.requests
        .slice(answered)
        .map((request) => JSON.stringify(request.body.messages));
      expect(sent).toHaveLength(1);
      expect(sent[0]).not.toContain("Write a poem about her");
    } finally {
      await stub.close();
    }
  });
});
