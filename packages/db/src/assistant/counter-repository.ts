import type { DatabaseSync } from "node:sqlite";
import type { AssistantMetric } from "@cocurdex/shared";
import type { SqliteRow } from "../sqlite-types";

export interface AssistantCounterRepository {
  add(
    personaId: string,
    day: string,
    metric: AssistantMetric,
    amount: number,
  ): void;
  /** Keeps the larger of the stored and the given value. */
  peak(
    personaId: string,
    day: string,
    metric: AssistantMetric,
    value: number,
  ): void;
  since(
    personaId: string,
    day: string,
  ): Partial<Record<AssistantMetric, number>>;
  deleteByPersona(personaId: string): void;
}

export function createSqliteAssistantCounterRepository(
  database: DatabaseSync,
): AssistantCounterRepository {
  const write = (merge: string) =>
    database.prepare(
      `INSERT INTO assistant_counters (persona_id, day, metric, value)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(persona_id, day, metric) DO UPDATE SET value = ${merge}`,
    );
  const add = write("value + excluded.value");
  const peak = write("MAX(value, excluded.value)");
  return {
    add(personaId, day, metric, amount) {
      add.run(personaId, day, metric, amount);
    },
    peak(personaId, day, metric, value) {
      peak.run(personaId, day, metric, value);
    },
    since(personaId, day) {
      const rows = database
        .prepare(
          `SELECT metric, SUM(value) AS total, MAX(value) AS peak
           FROM assistant_counters WHERE persona_id = ? AND day >= ?
           GROUP BY metric`,
        )
        .all(personaId, day) as SqliteRow[];
      return Object.fromEntries(
        rows.map((row) => [
          String(row.metric),
          Number(row.metric === "contextTokensPeak" ? row.peak : row.total),
        ]),
      );
    },
    deleteByPersona(personaId) {
      database
        .prepare("DELETE FROM assistant_counters WHERE persona_id = ?")
        .run(personaId);
    },
  };
}
