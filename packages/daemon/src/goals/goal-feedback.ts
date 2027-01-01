import {
  type DelegatedWorkRecord,
  errorReason,
  type IssueActor,
  type ReopenGoalPayload,
} from "@cocurdex/shared";
import type { DelegationModule } from "../delegation";
import { logDaemonDiagnostic } from "../diagnostics";
import type { GoalIssues, GoalService } from "./goal-service";

export interface GoalFeedbackDeps {
  goals: GoalService;
  issues: Pick<GoalIssues, "comment">;
  delegations: Pick<DelegationModule, "send" | "start">;
  restoreSession(sessionId: string): Promise<unknown>;
  /** Hands the request to the assistant when no session can take it. */
  tellAssistant(personaId: string, content: string): Promise<unknown>;
}

/** Reopens a goal and returns the user's words to the session that did the work. */
export async function reopenGoal(
  deps: GoalFeedbackDeps,
  payload: ReopenGoalPayload,
  actor: IssueActor,
) {
  const goal = await deps.goals.reopen(payload, actor);
  const feedback = payload.feedback?.trim();
  if (!feedback) return goal;
  await deps.issues.comment(goal.issueId, feedback, actor);
  const [latest] = goal.work;
  if (latest) {
    try {
      await returnToSession(deps, latest, feedback);
      return deps.goals.read({ goal: goal.issueId });
    } catch (error) {
      logDaemonDiagnostic("warn", "goal.feedbackSessionUnavailable", {
        issueId: goal.issueId,
        sessionId: latest.sessionId,
        reason: errorReason(error),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  await deps.tellAssistant(
    goal.personaId,
    [
      `I looked at ${goal.identifier} "${goal.title}" (cocurdex://issue/${goal.issueId}) and want changes:`,
      feedback,
      ...(goal.conclusion ? [`Its result so far: ${goal.conclusion}`] : []),
    ].join("\n\n"),
  );
  return deps.goals.read({ goal: goal.issueId });
}

async function returnToSession(
  deps: GoalFeedbackDeps,
  work: DelegatedWorkRecord,
  feedback: string,
) {
  if (work.state === "archived") {
    if (work.host) throw new Error("The session is archived on its computer.");
    await deps.restoreSession(work.sessionId);
  }
  await deps.delegations.send(
    {
      personaId: work.personaId,
      sessionId: work.sessionId,
      message: `The user looked at the result and wants changes. Their words:\n${feedback}`,
    },
    { byUser: true },
  );
}
