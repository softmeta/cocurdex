import { DatabaseSync } from "node:sqlite";
import { createSqliteWorkspaceRepository } from "@cocurdex/db/internal/repositories/sqlite-workspace-repository";
import { createSchemaSql } from "@cocurdex/db/internal/schema";
import { describe, expect, it } from "vitest";

function createDatabase() {
  const database = new DatabaseSync(":memory:");
  database.exec("PRAGMA foreign_keys = ON");
  database.exec(createSchemaSql());
  return database;
}

describe("createSqliteWorkspaceRepository", () => {
  it("lists workspaces by sort_order ascending", async () => {
    const database = createDatabase();
    const repository = createSqliteWorkspaceRepository(database);

    await repository.upsert({
      id: "newer-created",
      name: "newer",
      rootPaths: ["/tmp/newer"],
      createdAt: "2026-04-20T10:00:00.000Z",
      updatedAt: "2026-04-20T12:00:00.000Z",
      lastOpenedAt: "2026-04-20T12:00:00.000Z",
      sortOrder: 1000,
    });
    await repository.upsert({
      id: "older-created",
      name: "older",
      rootPaths: ["/tmp/older"],
      createdAt: "2026-04-20T09:00:00.000Z",
      updatedAt: "2026-04-20T13:00:00.000Z",
      lastOpenedAt: "2026-04-20T13:00:00.000Z",
      sortOrder: 2000,
    });

    const listed = await repository.list();
    expect(listed.map((workspace) => workspace.id)).toEqual([
      "newer-created",
      "older-created",
    ]);
  });
});
