import type { DatabaseSync } from "node:sqlite";
import {
  type AssistantGoal,
  GOAL_PHASES,
  type GoalCheck,
  type GoalHold,
  type GoalWorkPlan,
} from "@cocurdex/shared";
import { parseJson, type SqliteRow, toNullableString } from "../sqlite-types";

export interface GoalRepository {
  get(issueId: string): AssistantGoal | null;
  /** Open ones by creation, closed ones with the latest first. */
  list(filter: {
    personaId: string | null;
    closed: boolean;
    limit: number;
  }): AssistantGoal[];
  insert(goal: AssistantGoal): void;
  /** False when someone else changed the goal since this revision was read. */
  update(goal: AssistantGoal, expectedRevision: number): boolean;
  deleteByPersona(personaId: string): void;
}

function toGoal(row: SqliteRow): AssistantGoal {
  return {
    issueId: String(row.issue_id),
    personaId: String(row.persona_id),
    phase: GOAL_PHASES.find((phase) => phase === row.phase) ?? "active",
    doneWhen: String(row.done_when),
    constraints: parseJson<string[]>(row.constraints_json, []),
    conclusion: toNullableString(row.conclusion),
    checks: parseJson<GoalCheck[]>(row.checks_json, []),
    nextAction: toNullableString(row.next_action),
    waitingFor: toNullableString(row.waiting_for),
    acceptanceSteps: parseJson<string[]>(row.acceptance_steps_json, []),
    deliverable: Number(row.deliverable) === 1,
    plan: parseJson<GoalWorkPlan | null>(row.plan_json, null),
    hold: parseJson<GoalHold | null>(row.hold_json, null),
    snoozedUntil: toNullableString(row.snoozed_until),
    revision: Number(row.revision),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    finishedAt: toNullableString(row.finished_at),
  };
}

function values(goal: AssistantGoal) {
  return [
    goal.personaId,
    goal.phase,
    goal.doneWhen,
    JSON.stringify(goal.constraints),
    goal.conclusion,
    JSON.stringify(goal.checks),
    goal.nextAction,
    goal.waitingFor,
    JSON.stringify(goal.acceptanceSteps),
    goal.deliverable ? 1 : 0,
    goal.plan ? JSON.stringify(goal.plan) : null,
    goal.hold ? JSON.stringify(goal.hold) : null,
    goal.snoozedUntil,
    goal.revision,
    goal.createdAt,
    goal.updatedAt,
    goal.finishedAt,
  ];
}

const COLUMNS = [
  "persona_id",
  "phase",
  "done_when",
  "constraints_json",
  "conclusion",
  "checks_json",
  "next_action",
  "waiting_for",
  "acceptance_steps_json",
  "deliverable",
  "plan_json",
  "hold_json",
  "snoozed_until",
  "revision",
  "created_at",
  "updated_at",
  "finished_at",
];

export function createSqliteGoalRepository(
  database: DatabaseSync,
): GoalRepository {
  const get = database.prepare(
    "SELECT * FROM assistant_goals WHERE issue_id = ?",
  );
  const listOpen = database.prepare(`
    SELECT * FROM assistant_goals
    WHERE phase NOT IN ('done', 'dropped') AND (?1 IS NULL OR persona_id = ?1)
    ORDER BY created_at, issue_id LIMIT ?2
  `);
  const listClosed = database.prepare(`
    SELECT * FROM assistant_goals
    WHERE phase IN ('done', 'dropped') AND (?1 IS NULL OR persona_id = ?1)
    ORDER BY COALESCE(finished_at, updated_at) DESC, issue_id LIMIT ?2
  `);
  const insert = database.prepare(`
    INSERT INTO assistant_goals (issue_id, ${COLUMNS.join(", ")})
    VALUES (?, ${COLUMNS.map(() => "?").join(", ")})
  `);
  const update = database.prepare(`
    UPDATE assistant_goals SET ${COLUMNS.map((column) => `${column} = ?`).join(", ")}
    WHERE issue_id = ? AND revision = ?
  `);
  const deleteByPersona = database.prepare(
    "DELETE FROM assistant_goals WHERE persona_id = ?",
  );
  return {
    get(issueId) {
      const row = get.get(issueId) as SqliteRow | undefined;
      return row ? toGoal(row) : null;
    },
    list({ personaId, closed, limit }) {
      const statement = closed ? listClosed : listOpen;
      return (statement.all(personaId, limit) as SqliteRow[]).map(toGoal);
    },
    insert(goal) {
      insert.run(goal.issueId, ...values(goal));
    },
    update(goal, expectedRevision) {
      const result = update.run(
        ...values(goal),
        goal.issueId,
        expectedRevision,
      );
      return Number(result.changes) > 0;
    },
    deleteByPersona(personaId) {
      deleteByPersona.run(personaId);
    },
  };
}
