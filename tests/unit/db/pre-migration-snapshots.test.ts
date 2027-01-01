import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createWindiloDatabase } from "@windilo/db";
import { selectExpiredSnapshots } from "@windilo/db/internal/pre-migration-snapshots";
import { createTempDirs } from "@windilo/test-fixtures/temp-dirs";
import { afterAll, describe, expect, it } from "vitest";

const database = "windilo.sqlite";
const now = new Date("2026-10-20T12:00:00.000Z");

function snapshot(isoTime: string, id = "a1b2c3") {
  return `${database}.pre-migration-${isoTime.replace(/[:.]/g, "-")}-${id}`;
}

describe("selectExpiredSnapshots", () => {
  it("keeps the newest snapshot no matter how old it is", () => {
    const newest = snapshot("2026-01-01T00:00:00.000Z");

    expect(selectExpiredSnapshots([newest], database, now)).toEqual([]);
  });

  it("expires older snapshots after fourteen days", () => {
    const newest = snapshot("2026-10-19T00:00:00.000Z");
    const recent = snapshot("2026-10-10T00:00:00.000Z");
    const old = snapshot("2026-10-01T00:00:00.000Z");

    expect(
      selectExpiredSnapshots([old, newest, recent], database, now),
    ).toEqual([old]);
  });

  it("keeps at most three snapshots even when all are recent", () => {
    const names = [
      snapshot("2026-10-20T01:00:00.000Z"),
      snapshot("2026-10-20T02:00:00.000Z"),
      snapshot("2026-10-20T03:00:00.000Z"),
      snapshot("2026-10-20T04:00:00.000Z"),
    ];

    expect(selectExpiredSnapshots(names, database, now)).toEqual([names[0]]);
  });

  it("ignores unrelated files and expires unreadable snapshot names", () => {
    const newest = snapshot("2026-10-19T00:00:00.000Z");
    const unreadable = `${database}.pre-migration-garbage`;

    expect(
      selectExpiredSnapshots(
        [
          newest,
          unreadable,
          `${database}-wal`,
          `${database}.bak-2026-01-01T00-00-00-000Z-abcdef`,
          "other.sqlite.pre-migration-2026-01-01T00-00-00-000Z-abcdef",
        ],
        database,
        now,
      ),
    ).toEqual([unreadable]);
  });
});

describe("legacy provider secrets", () => {
  const tempDirs = createTempDirs();
  afterAll(() => tempDirs.cleanup());

  it("erases keys from the database and every snapshot, past a damaged one, and keeps user data", () => {
    const directory = tempDirs.createSync("windilo-legacy-secrets-");
    const databasePath = path.join(directory, database);
    createWindiloDatabase(databasePath).close();
    const key = "sk-legacy-plaintext-key";
    const at = "2026-09-01T00:00:00.000Z";
    const seeded = new DatabaseSync(databasePath);
    seeded.exec(`
      INSERT INTO workspaces (id, name, root_paths, created_at, updated_at, last_opened_at)
      VALUES ('w1', 'Shop', '[]', '${at}', '${at}', '${at}');
      INSERT INTO sessions (id, workspace_id, title, agent_type, status, write_mode, created_at, updated_at)
      VALUES ('s1', 'w1', 'Fix checkout', 'pi', 'idle', 'read-only', '${at}', '${at}');
      INSERT INTO messages (id, session_id, role, content, attachments_json, created_at)
      VALUES ('m1', 's1', 'user', 'hello', '[]', '${at}');
      INSERT INTO notes (id, workspace_id, kind, title, body_markdown, created_at, updated_at)
      VALUES ('n1', 'w1', 'note', 'Spec', 'body', '${at}', '${at}');
      INSERT INTO issues (id, title, workspace_id, created_at, updated_at)
      VALUES ('i1', 'Bug', 'w1', '${at}', '${at}');
      INSERT INTO provider_configs (id, name, base_url, api_key_secret_id, created_at, updated_at)
      VALUES ('p1', 'Example', 'https://example.invalid', 'k1', '${at}', '${at}');
      INSERT INTO provider_secrets (id, encrypted_value, created_at, updated_at)
      VALUES ('k1', '${key}', '${at}', '${at}');
      PRAGMA user_version = 60;
    `);
    const recent = (daysAgo: number) =>
      path.join(
        directory,
        snapshot(new Date(Date.now() - daysAgo * 86_400_000).toISOString()),
      );
    seeded.prepare("VACUUM INTO ?").run(recent(2));
    seeded.close();
    writeFileSync(recent(1), "damaged");

    const upgraded = createWindiloDatabase(databasePath);
    expect(readFileSync(databasePath).includes(key)).toBe(false);
    upgraded.close();

    const files = readdirSync(directory).filter((name) =>
      name.startsWith(database),
    );
    expect(files).toHaveLength(4);
    for (const name of files) {
      const file = path.join(directory, name);
      expect(readFileSync(file).includes(key)).toBe(false);
      if (readFileSync(file).length < 100) continue;
      const opened = new DatabaseSync(file);
      for (const [table, id] of [
        ["workspaces", "w1"],
        ["sessions", "s1"],
        ["messages", "m1"],
        ["notes", "n1"],
        ["issues", "i1"],
      ]) {
        expect(opened.prepare(`SELECT id FROM ${table}`).all()).toEqual([
          { id },
        ]);
      }
      expect(
        opened.prepare("SELECT api_key_secret_id FROM provider_configs").all(),
      ).toEqual([{ api_key_secret_id: "k1" }]);
      opened.close();
    }
  });
});
