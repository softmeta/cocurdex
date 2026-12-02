import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { createCocurdexDatabase } from "@cocurdex/db/internal/sqlite";
import { createTempDirs } from "@cocurdex/test-fixtures/temp-dirs";
import { afterAll, describe, expect, it } from "vitest";

const tempDirs = createTempDirs();

afterAll(() => tempDirs.cleanup());

function explain(
  inspector: DatabaseSync,
  sql: string,
  params: readonly SQLInputValue[],
) {
  const rows = inspector
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...params) as Array<{ detail: string }>;
  return rows.map((row) => row.detail);
}

describe("SQLite hot query plans", () => {
  it("uses declared indexes without temporary B-trees on core queries", () => {
    const target = path.join(
      tempDirs.createSync("cocurdex-query-plans-"),
      "cocurdex.sqlite",
    );
    const db = createCocurdexDatabase(target);
    db.close();

    const inspector = new DatabaseSync(target, { readOnly: true });
    try {
      const cases: Array<{
        name: string;
        sql: string;
        params: readonly SQLInputValue[];
        expectedIndex: string;
      }> = [
        {
          name: "messages by session ordered by seq",
          sql: "SELECT * FROM messages WHERE session_id = ? ORDER BY seq ASC",
          params: ["s1"],
          expectedIndex: "idx_messages_session_seq",
        },
        {
          name: "latest reply by session",
          sql: `SELECT * FROM messages
                WHERE session_id = ?
                  AND role IN ('user', 'assistant')
                  AND (kind IS NULL OR kind <> 'reasoning')
                  AND content <> ''
                ORDER BY seq DESC
                LIMIT 1`,
          params: ["s1"],
          expectedIndex: "idx_messages_session_seq",
        },
        {
          name: "tool calls by session ordered by seq",
          sql: "SELECT * FROM tool_calls WHERE session_id = ? ORDER BY seq ASC",
          params: ["s1"],
          expectedIndex: "idx_tool_calls_session_seq",
        },
        {
          name: "sessions delta sync by change_seq",
          sql: "SELECT * FROM sessions WHERE change_seq > ?",
          params: [0],
          expectedIndex: "idx_sessions_change_seq",
        },
        {
          name: "session usage delta sync by change_seq",
          sql: "SELECT * FROM session_usage WHERE change_seq > ?",
          params: [0],
          expectedIndex: "idx_session_usage_change_seq",
        },
        {
          name: "push outbox due items",
          sql: "SELECT * FROM push_outbox WHERE next_attempt_at <= ? ORDER BY next_attempt_at, created_at LIMIT +?",
          params: ["2026-01-01T00:00:00.000Z", 50],
          expectedIndex: "idx_push_outbox_next_attempt",
        },
        {
          name: "delegations by persona",
          sql: "SELECT * FROM delegations WHERE persona_id = ? ORDER BY created_at DESC LIMIT +?",
          params: ["p1", 50],
          expectedIndex: "idx_delegations_persona",
        },
        {
          name: "routine runs by routine",
          sql: "SELECT * FROM routine_runs WHERE routine_id = ? ORDER BY started_at DESC, id DESC LIMIT +?",
          params: ["r1", 50],
          expectedIndex: "idx_routine_runs_routine_started",
        },
        {
          name: "host access audit tail",
          sql: "SELECT * FROM host_access_audit ORDER BY at DESC, rowid DESC LIMIT +?",
          params: [50],
          expectedIndex: "idx_host_access_audit_at",
        },
        {
          name: "memory history by entry",
          sql: "SELECT * FROM memory_entry_history WHERE entry_id = ? ORDER BY seq DESC LIMIT +?",
          params: ["m1", 50],
          expectedIndex: "idx_memory_entry_history_entry",
        },
      ];

      for (const entry of cases) {
        const plan = explain(inspector, entry.sql, entry.params);
        const joined = plan.join("\n");
        expect(joined, `${entry.name}: ${joined}`).toContain(
          entry.expectedIndex,
        );
        expect(joined, `${entry.name}: ${joined}`).not.toContain(
          "USE TEMP B-TREE",
        );
      }

      const boundLimitPlanSmall = explain(
        inspector,
        "SELECT * FROM delegations WHERE persona_id = ? ORDER BY created_at DESC LIMIT +?",
        ["p1", 1],
      );
      const boundLimitPlanLarge = explain(
        inspector,
        "SELECT * FROM delegations WHERE persona_id = ? ORDER BY created_at DESC LIMIT +?",
        ["p1", 100],
      );
      expect(boundLimitPlanSmall).toEqual(boundLimitPlanLarge);
    } finally {
      inspector.close();
    }
  });
});
