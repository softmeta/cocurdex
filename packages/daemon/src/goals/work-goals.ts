import {
  type AssistantGoal,
  type DelegatedWorkRecord,
  type DelegationReportOutcome,
  finishedGoalPhase,
  type GoalRef,
  type IssueActor,
  isOpenGoalPhase,
  openGoalChecks,
  renderGoalBriefing,
  type StartDelegatedWorkPayload,
  type WorkReport,
} from "@cocurdex/shared";
import { logDaemonDiagnostic } from "../diagnostics";
import { GoalError, type GoalService, mergeGoalChecks } from "./goal-service";

export interface WorkGoal {
  ref: GoalRef;
  /** Null when another assistant tracks the issue: the work is linked, the goal is left alone. */
  goal: AssistantGoal | null;
  created: boolean;
  similar: GoalRef[];
  briefing: string;
}

export interface EndedWork {
  outcome: DelegationReportOutcome;
  report: WorkReport | null;
  error: string | null;
  changedFiles: boolean;
  nextStep: string | null;
}

export interface WorkGoalsDeps {
  goals: GoalService;
  workOf(issueId: string): Promise<DelegatedWorkRecord[]>;
  openWaits(issueId: string): string[];
  deleteIssue(issueId: string): Promise<void>;
}

/** Ties delegated work to the thing the user asked for, so the assistant need not remember to. */
export class WorkGoals {
  constructor(private readonly deps: WorkGoalsDeps) {}

  /** Finds the goal the work names or continues; fails before anything is created. */
  async find(payload: StartDelegatedWorkPayload, continued: string | null) {
    if (payload.goal) {
      const goal = await this.deps.goals.require({
        goal: payload.goal,
        personaId: payload.personaId,
      });
      return goal.issueId;
    }
    return continued;
  }

  async begin(input: {
    payload: StartDelegatedWorkPayload;
    issueId: string | null;
    title: string;
    workspaceId: string | null;
    actor: IssueActor;
  }): Promise<WorkGoal> {
    const { payload, issueId, actor } = input;
    const known = issueId ? this.deps.goals.get(issueId) : null;
    if (known && known.personaId !== payload.personaId) {
      const ref = await this.ref(known.issueId);
      return { ref, goal: null, created: false, similar: [], briefing: "" };
    }
    const record = await this.deps.goals.create(
      {
        personaId: payload.personaId,
        issue: issueId,
        title: input.title,
        workspaceId: input.workspaceId,
        ...(payload.doneWhen ? { doneWhen: payload.doneWhen } : {}),
        ...(payload.constraints ? { constraints: payload.constraints } : {}),
        ...(payload.checks
          ? { checks: payload.checks.map((text) => ({ text })) }
          : {}),
      },
      actor,
    );
    const goal = await this.deps.goals.progress(
      record.issueId,
      (current) =>
        current.phase === "active" && !current.waitingFor
          ? null
          : { phase: "active", waitingFor: null },
      actor,
    );
    return {
      ref: {
        issueId: record.issueId,
        identifier: record.identifier,
        title: record.title,
      },
      goal,
      created: issueId === null,
      similar:
        issueId === null
          ? await this.deps.goals.similar(
              payload.personaId,
              record.title,
              record.issueId,
            )
          : [],
      briefing: goal ? renderGoalBriefing(goal) : "",
    };
  }

  /** The work never started, so a goal made only for it goes too. */
  async undo(goal: WorkGoal) {
    if (goal.created) await this.deps.deleteIssue(goal.ref.issueId);
  }

  ref(issueId: string) {
    return this.deps.goals.ref(issueId).then((ref) => {
      if (ref) return ref;
      throw new GoalError("goal.notFound", "The goal is gone.");
    });
  }

  /** Follow-up instructions resume a goal that waited or was under review. */
  async resumed(issueId: string, actor: IssueActor) {
    const goal = this.deps.goals.get(issueId);
    if (!goal || goal.phase === "active") return;
    if (!isOpenGoalPhase(goal.phase) || goal.phase === "review") {
      await this.deps.goals.reopen({ goal: issueId }, actor);
      return;
    }
    await this.deps.goals.progress(
      issueId,
      () => ({ phase: "active", waitingFor: null }),
      actor,
    );
  }

  /**
   * Records what came out of a turn. When nothing is left to check, run, or decide, the goal is
   * finished here and the caller need not wake the assistant for it.
   */
  async ended(
    issueId: string,
    work: EndedWork,
    actor: IssueActor,
  ): Promise<{ goal: AssistantGoal | null; settled: boolean }> {
    const others = (await this.deps.workOf(issueId)).some(
      (item) => item.state === "running" || item.waitingFor || item.queuedBy,
    );
    const waiting = this.deps.openWaits(issueId).length > 0;
    let settled = false;
    const goal = await this.deps.goals.progress(
      issueId,
      (current) => {
        const next = { ...current, ...this.outcomeFields(current, work) };
        settled =
          work.outcome === "ready" &&
          !work.nextStep &&
          !others &&
          !waiting &&
          openGoalChecks(next.checks).length === 0;
        return settled
          ? { ...next, phase: finishedGoalPhase(next), nextAction: null }
          : next;
      },
      actor,
    );
    return { goal, settled };
  }

  private outcomeFields(
    goal: AssistantGoal,
    work: EndedWork,
  ): Partial<AssistantGoal> {
    const report = work.report;
    const common = {
      conclusion: report?.summary || goal.conclusion,
      checks: this.reportedChecks(goal, report),
      acceptanceSteps: report?.verify?.length
        ? report.verify
        : goal.acceptanceSteps,
      deliverable:
        goal.deliverable || work.changedFiles || report?.deliverable === true,
      nextAction: work.nextStep ?? goal.nextAction,
    };
    if (work.outcome === "needs_you") {
      return {
        ...common,
        phase: "waiting_user",
        waitingFor: report?.question ?? null,
      };
    }
    return { ...common, phase: "active", waitingFor: null };
  }

  private reportedChecks(goal: AssistantGoal, report: WorkReport | null) {
    if (!report?.checks?.length) return goal.checks;
    const checks = report.checks.filter(
      (check) =>
        check.text || goal.checks.some((existing) => existing.id === check.id),
    );
    try {
      return mergeGoalChecks(goal.checks, checks);
    } catch (error) {
      logDaemonDiagnostic("warn", "goal.reportedChecksIgnored", {
        issueId: goal.issueId,
        error: error instanceof Error ? error.message : String(error),
      });
      return goal.checks;
    }
  }
}
