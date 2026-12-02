import path from "node:path";
import { createCocurdexDatabase } from "@cocurdex/db/internal/sqlite";
import { createTempDirs } from "@cocurdex/test-fixtures/temp-dirs";
import { afterAll, describe, expect, it } from "vitest";

const tempDirs = createTempDirs();

afterAll(() => tempDirs.cleanup());

const NOW = "2026-12-02T00:00:00.000Z";
const REPORT = {
  status: "needs_you" as const,
  summary: "Checkout fixed; the refund path is unverified.",
  question: "Ship it before the sale?",
};

async function openWithWorkSession(databasePath: string) {
  const database = createCocurdexDatabase(databasePath);
  await database.workspaces.upsert({
    id: "w",
    name: "workspace",
    rootPaths: [tempDirs.createSync("cocurdex-ws-")],
    createdAt: NOW,
    updatedAt: NOW,
    lastOpenedAt: NOW,
    sortOrder: 1000,
  });
  await database.sessions.upsert({
    id: "work",
    workspaceId: "w",
    title: "Fix checkout",
    agentType: "pi",
    status: "idle",
    writeMode: "read-only",
    sessionModeId: null,
    createdAt: NOW,
    updatedAt: NOW,
    lastMessageAt: null,
    archivedAt: null,
    providerSnapshot: null,
  });
  return database;
}

function databasePath() {
  return path.join(tempDirs.createSync("cocurdex-db-"), "cocurdex.sqlite");
}

describe("work reports", () => {
  it("keeps a recorded report and an enrollment across a daemon restart", async () => {
    const file = databasePath();
    const first = await openWithWorkSession(file);
    first.workReports.enroll("work", NOW);
    first.workReports.record("work", "run-1", REPORT, NOW);
    first.close();

    const reopened = createCocurdexDatabase(file);
    tempDirs.onCleanup(() => reopened.close());
    expect(reopened.workReports.isEnrolled("work")).toBe(true);
    expect(reopened.workReports.latest("work")).toEqual({
      runId: "run-1",
      report: REPORT,
    });
  });
});
