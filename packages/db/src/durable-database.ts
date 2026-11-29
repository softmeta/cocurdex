import { existsSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Pi-durable's own SQLite file, next to cocurdex.sqlite. */
export const DURABLE_DATABASE_FILENAME = "pi-durable.sqlite";

/** The prefix pi-durable's tables carried while they lived in cocurdex.sqlite (schema 41 to 54). */
const SHARED_TABLE_PREFIX = "pi_durable_";
const SHARED_IDENTIFIER = /\bpi_durable_/g;

export function durableDatabasePath(databasePath: string) {
  return path.join(path.dirname(databasePath), DURABLE_DATABASE_FILENAME);
}

interface SchemaObject {
  type: string;
  name: string;
  sql: string;
}

function sqliteFiles(file: string) {
  return [file, `${file}-wal`, `${file}-shm`, `${file}-journal`];
}

function mainDatabaseFile(database: DatabaseSync) {
  const row = database
    .prepare("SELECT file FROM pragma_database_list WHERE name = 'main'")
    .get() as { file?: string } | undefined;
  return row?.file ?? "";
}

function sharedDurableObjects(database: DatabaseSync): SchemaObject[] {
  return database
    .prepare(
      `SELECT type, name, sql FROM sqlite_master
       WHERE substr(name, 1, ${SHARED_TABLE_PREFIX.length}) = '${SHARED_TABLE_PREFIX}'
         AND sql IS NOT NULL
       ORDER BY type = 'index', rowid`,
    )
    .all()
    .map((row) => ({
      type: String(row.type),
      name: String(row.name),
      sql: String(row.sql),
    }));
}

function copyInto(target: string, source: string, objects: SchemaObject[]) {
  const copy = new DatabaseSync(target);
  try {
    copy.prepare("ATTACH DATABASE ? AS source").run(source);
    copy.exec("BEGIN");
    for (const object of objects) {
      copy.exec(object.sql.replace(SHARED_IDENTIFIER, ""));
      if (object.type !== "table") continue;
      const name = object.name.slice(SHARED_TABLE_PREFIX.length);
      copy.exec(`INSERT INTO "${name}" SELECT * FROM source."${object.name}"`);
    }
    copy.exec("COMMIT");
    copy.exec("DETACH DATABASE source");
  } finally {
    copy.close();
  }
}

/**
 * Moves pi-durable's tables out of cocurdex.sqlite into their own file, unprefixed, where
 * pi-durable runs on its own connection. The copy is built beside the target and renamed into
 * place before the shared tables are dropped, so a crash leaves them to copy again; a file
 * already at the target is moved aside, never overwritten.
 */
export function moveDurableTablesToOwnFile(database: DatabaseSync) {
  const objects = sharedDurableObjects(database);
  if (objects.length === 0) return;
  const source = mainDatabaseFile(database);
  if (source) {
    const target = durableDatabasePath(source);
    const building = `${target}.moving`;
    for (const file of sqliteFiles(building)) rmSync(file, { force: true });
    copyInto(building, source, objects);
    const suffix = `.replaced-${new Date().toISOString().replaceAll(":", "-")}`;
    for (const file of sqliteFiles(target)) {
      if (existsSync(file)) renameSync(file, `${file}${suffix}`);
    }
    renameSync(building, target);
  }
  for (const object of objects) {
    if (object.type === "table") {
      database.exec(`DROP TABLE IF EXISTS "${object.name}"`);
    }
  }
}
