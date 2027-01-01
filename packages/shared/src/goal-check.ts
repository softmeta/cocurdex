export const GOAL_CHECK_STATES = ["todo", "done", "blocked"] as const;

export type GoalCheckState = (typeof GOAL_CHECK_STATES)[number];

export interface GoalCheck {
  id: string;
  text: string;
  state: GoalCheckState;
  /** What was actually run and how it came out, or why it could not be. */
  result: string | null;
}

export interface GoalCheckInput {
  id?: string | null;
  text?: string | null;
  state?: GoalCheckState | null;
  result?: string | null;
}

export interface GoalRef {
  issueId: string;
  identifier: string;
  title: string;
}
