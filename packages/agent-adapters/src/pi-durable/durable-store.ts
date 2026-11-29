import { existsSync } from "node:fs";
import { ReasonError } from "@cocurdex/shared";
import type { Storage } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

const databasePaths = new Map<string, string>();

/** Points pi-durable at the database file the daemon keeps for this user data path. */
export function useDurableStore(userDataPath: string, databasePath: string) {
  databasePaths.set(userDataPath, databasePath);
}

function databasePathFor(userDataPath: string) {
  const databasePath = databasePaths.get(userDataPath);
  if (!databasePath) {
    throw new ReasonError(
      "durable.storeMissing",
      "No durable store is configured for this user data path",
    );
  }
  return databasePath;
}

/** Whether durable storage was ever created, without opening it. */
export function hasDurableStorage(userDataPath: string) {
  return existsSync(databasePathFor(userDataPath));
}

export async function openDurableStorage(
  userDataPath: string | undefined,
): Promise<Storage> {
  if (!userDataPath) return openNodeSqliteStorage(":memory:");
  return openNodeSqliteStorage(databasePathFor(userDataPath));
}
