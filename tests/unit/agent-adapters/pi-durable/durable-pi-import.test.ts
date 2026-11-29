import { copyFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { closeDurableHosts } from "@cocurdex/agent-adapters";
import { readDurableConversation } from "@cocurdex/agent-adapters/internal/pi-durable/durable-conversations";
import { createDurablePiSession } from "@cocurdex/agent-adapters/internal/pi-durable/durable-session";
import { DURABLE_DATABASE_FILENAME } from "@cocurdex/db";
import type { AgentProviderSessionRecord } from "@cocurdex/shared";
import { createTempDirs } from "@cocurdex/test-fixtures/temp-dirs";
import { startStubLlmServer } from "@cocurdex/test-harness/helpers/llm-stub";
import { SessionManager } from "@earendil-works/pi-coding-agent";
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

const DURABLE_TABLES = [
  "document_revisions",
  "durable_metadata",
  "durable_schema",
  "record_ids",
  "conversations",
  "submissions",
  "documents",
  "entries",
  "tasks",
];

/**
 * Turns the cocurdex.sqlite in `after` into a schema 54 one: pi-durable's tables from `before`,
 * copied in under the pi_durable_ prefix they carried then.
 */
function seedSharedDurableTables(before: string, after: string) {
  const target = path.join(after, "cocurdex.sqlite");
  copyFileSync(path.join(before, "cocurdex.sqlite"), target);
  const database = new DatabaseSync(target);
  database
    .prepare("ATTACH DATABASE ? AS source")
    .run(path.join(before, DURABLE_DATABASE_FILENAME));
  const objects = database
    .prepare(
      "SELECT type, name, sql FROM source.sqlite_master WHERE sql IS NOT NULL ORDER BY type = 'index', rowid",
    )
    .all();
  const names = new RegExp(`\\b(${DURABLE_TABLES.join("|")})\\b`, "g");
  for (const object of objects) {
    const sql = String(object.sql).replace(names, "pi_durable_$1");
    database.exec(
      sql.replace(/^(CREATE (?:UNIQUE )?INDEX )(\w+)/, "$1pi_durable_$2"),
    );
    if (object.type === "table") {
      database.exec(
        `INSERT INTO pi_durable_${object.name} SELECT * FROM source.${object.name}`,
      );
    }
  }
  database.exec("DETACH DATABASE source");
  database.exec("PRAGMA user_version = 54");
  database.close();
}

function assistant(text: string) {
  return {
    role: "assistant" as const,
    content: [{ type: "text" as const, text }],
    api: "openai-completions" as const,
    provider: "e2e-stub",
    model: "e2e-model",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop" as const,
    timestamp: Date.now(),
  };
}

describe("chat sessions that ran on the pi coding agent", () => {
  it("carry their pi context into the durable conversation on first open", async () => {
    const stub = await startStubLlmServer();
    try {
      const userDataPath = await tempDirs.create("cocurdex-durable-import-");
      useCocurdexDatabase(userDataPath);
      const workspaceRootPath = path.join(userDataPath, "chat");
      const manager = SessionManager.create(
        workspaceRootPath,
        path.join(userDataPath, "pi-agent", "sessions"),
      );
      manager.appendMessage({
        role: "user",
        content: "My cat is called Miso",
        timestamp: 0,
      });
      manager.appendMessage(assistant("Noted, Miso it is."));
      const sessionFile = manager.getSessionFile() ?? "";

      const snapshot = stubSnapshot(stub.baseUrl);
      const providerConfig = { ...snapshot, apiKey: "stub-key" };
      const updates: (AgentProviderSessionRecord | null)[] = [];
      stub.plan = { kind: "stream", chunks: ["Miso", " again"] };

      const session = createDurablePiSession(
        {
          session: chatSession(snapshot),
          workspaceRootPath,
          userDataPath,
          providerConfig,
          providerSession: {
            sessionId: "chat-session",
            providerSessionId: manager.getSessionId(),
            providerStateJson: JSON.stringify({ adapter: "pi", sessionFile }),
            providerVersion: "pi-sdk",
            resumable: true,
            updatedAt: "2026-11-14T00:00:00.000Z",
          },
          onProviderSessionUpdate: (record) => updates.push(record),
        },
        () => {},
      );
      const response = await session.sendMessage({
        messageId: crypto.randomUUID(),
        content: "What is my cat called?",
        history: [],
        providerConfig,
      });
      await session.dispose();

      expect(response.content).toBe("Miso again");
      const sent = JSON.stringify(stub.requests.at(-1)?.body.messages);
      expect(sent).toContain("My cat is called Miso");
      expect(sent).toContain("Noted, Miso it is.");
      expect(sent).toContain("What is my cat called?");
      const stored = updates.at(-1)?.providerStateJson ?? "";
      expect(readDurableConversation(stored)).not.toBeNull();
    } finally {
      await stub.close();
    }
  });
});

describe("durable conversations kept in cocurdex.sqlite", () => {
  it("move into their own file and keep their context", async () => {
    const stub = await startStubLlmServer();
    try {
      const before = await tempDirs.create("cocurdex-durable-legacy-a-");
      const after = await tempDirs.create("cocurdex-durable-legacy-b-");
      const workspaceRootPath = path.join(before, "chat");
      const snapshot = stubSnapshot(stub.baseUrl);
      const providerConfig = { ...snapshot, apiKey: "stub-key" };
      const turn = async (
        userDataPath: string,
        content: string,
        providerSession: AgentProviderSessionRecord | null,
      ) => {
        const updates: (AgentProviderSessionRecord | null)[] = [];
        const session = createDurablePiSession(
          {
            session: chatSession(snapshot),
            workspaceRootPath,
            userDataPath,
            providerConfig,
            providerSession,
            onProviderSessionUpdate: (record) => updates.push(record),
          },
          () => {},
        );
        await session.sendMessage({
          messageId: crypto.randomUUID(),
          content,
          history: [],
          providerConfig,
        });
        await session.dispose();
        await closeDurableHosts();
        return updates.at(-1) ?? providerSession;
      };

      const first = useCocurdexDatabase(before);
      stub.plan = { kind: "stream", chunks: ["Noted"] };
      const providerSession = await turn(before, "My cat is called Miso", null);
      first.database.close();
      seedSharedDurableTables(before, after);
      const stale = path.join(after, DURABLE_DATABASE_FILENAME);
      writeFileSync(stale, "left by an earlier build");

      const second = useCocurdexDatabase(after);
      stub.plan = { kind: "stream", chunks: ["Miso"] };
      await turn(after, "What is my cat called?", providerSession);

      const sent = JSON.stringify(stub.requests.at(-1)?.body.messages);
      expect(sent).toContain("My cat is called Miso");
      second.database.close();
      const migrated = new DatabaseSync(second.databasePath);
      expect(
        migrated
          .prepare(
            "SELECT name FROM sqlite_master WHERE name LIKE 'pi\\_durable\\_%' ESCAPE '\\'",
          )
          .all(),
      ).toEqual([]);
      migrated.close();
      expect(
        readdirSync(after).filter((name) =>
          name.startsWith(`${DURABLE_DATABASE_FILENAME}.replaced-`),
        ),
      ).toHaveLength(1);
    } finally {
      await stub.close();
    }
  });
});
