import type { DatabaseSync } from "node:sqlite";

/**
 * Erases the model keys that releases before 0.1.35 kept in the database, some of them in plain
 * text. Keys live in the credential vault now. Secure delete overwrites the freed pages, so the
 * old values do not linger in the file.
 */
export function clearLegacyProviderSecrets(database: DatabaseSync): void {
  const exists = database
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'provider_secrets'",
    )
    .get();
  if (!exists) return;
  const previous = Number(
    database.prepare("PRAGMA secure_delete").get()?.secure_delete ?? 0,
  );
  database.exec("PRAGMA secure_delete = ON");
  try {
    database.exec("DELETE FROM provider_secrets");
  } finally {
    database.exec(
      `PRAGMA secure_delete = ${previous === 2 ? "FAST" : previous}`,
    );
  }
}
