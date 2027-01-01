import type { GoalRepository } from "@cocurdex/db";
import {
  type AssistantGoal,
  type AssistantGoalRecord,
  type CreateGoalPayload,
  canMoveGoal,
  type DelegatedWorkRecord,
  type DropGoalPayload,
  type FinishGoalPayload,
  finishedGoalPhase,
  GOAL_LIST_MAX_ITEMS,
  GOAL_TEXT_MAX_LENGTH,
  type GoalCheck,
  type GoalCheckInput,
  type GoalFields,
  type GoalPhase,
  type GoalRef,
  type GoalTarget,
  type GoalWorkPlan,
  type IssueActor,
  type IssueRecord,
  type IssueStatusCategory,
  isOpenGoalPhase,
  type ListGoalsPayload,
  openGoalChecks,
  ReasonError,
  similarGoals,
  type UpdateGoalPayload,
} from "@cocurdex/shared";

const LIST_LIMIT = 200;
const CLOSED_LIST_LIMIT = 50;

export type GoalErrorReason =
  | "goal.notFound"
  | "goal.issueNotFound"
  | "goal.otherAssistant"
  | "goal.changed"
  | "goal.closed"
  | "goal.badPhase"
  | "goal.openChecks"
  | "goal.checkNeedsResult"
  | "goal.stillRunning"
  | "goal.stillWaiting"
  | "payload.invalid";

export class GoalError extends ReasonError<GoalErrorReason> {}

export interface GoalIssues {
  resolve(ref: string): Promise<IssueRecord | null>;
  create(input: {
    title: string;
    description: string | null;
    workspaceId: string | null;
    priority: string | null;
    actor: IssueActor;
  }): Promise<IssueRecord>;
  rename(issueId: string, title: string, actor: IssueActor): Promise<void>;
  /** Moves the issue to the first status of these categories that exists, unless it is in one already. */
  moveTo(
    issueId: string,
    categories: readonly IssueStatusCategory[],
    actor: IssueActor,
  ): Promise<void>;
  comment(issueId: string, body: string, actor: IssueActor): Promise<void>;
  delete(issueId: string): Promise<void>;
}

export interface GoalServiceDeps {
  repository: GoalRepository;
  issues: GoalIssues;
  personaExists(personaId: string): boolean;
  workOf(issueId: string): Promise<DelegatedWorkRecord[]>;
  /** What the goal still waits for besides its sessions: unanswered questions, events. */
  openWaits(issueId: string): string[];
  onClosed(goal: AssistantGoal): void;
  announceChanged(): void;
  now?: () => string;
}

function text(value: string, field: string) {
  const trimmed = value.trim();
  if (trimmed.length > GOAL_TEXT_MAX_LENGTH) {
    throw new GoalError(
      "payload.invalid",
      `The ${field} is longer than ${GOAL_TEXT_MAX_LENGTH} characters.`,
    );
  }
  return trimmed;
}

function lines(values: readonly string[], field: string) {
  const kept = values.map((value) => text(value, field)).filter(Boolean);
  if (kept.length > GOAL_LIST_MAX_ITEMS) {
    throw new GoalError(
      "payload.invalid",
      `At most ${GOAL_LIST_MAX_ITEMS} ${field} fit in one goal.`,
    );
  }
  return kept;
}

/** Updates the checks it names and adds the others; checks it does not mention stay. */
export function mergeGoalChecks(
  current: readonly GoalCheck[],
  inputs: readonly GoalCheckInput[],
): GoalCheck[] {
  const checks = [...current];
  for (const input of inputs) {
    const wanted = input.text?.trim();
    const index = checks.findIndex(
      (check) => check.id === input.id || (!input.id && check.text === wanted),
    );
    const existing = checks[index];
    if (!existing && !wanted) {
      throw new GoalError(
        "payload.invalid",
        input.id
          ? `No check ${input.id} in this goal.`
          : "A new check needs a text.",
      );
    }
    const next: GoalCheck = {
      id: existing?.id ?? nextCheckId(checks),
      text: wanted ? text(wanted, "check") : (existing?.text ?? ""),
      state: input.state ?? existing?.state ?? "todo",
      result:
        input.result === undefined
          ? (existing?.result ?? null)
          : text(input.result ?? "", "check result") || null,
    };
    if (next.state !== "todo" && !next.result) {
      throw new GoalError(
        "goal.checkNeedsResult",
        `Say what was run and how it came out for "${next.text}".`,
      );
    }
    if (existing) checks[index] = next;
    else checks.push(next);
  }
  if (checks.length > GOAL_LIST_MAX_ITEMS) {
    throw new GoalError(
      "payload.invalid",
      `At most ${GOAL_LIST_MAX_ITEMS} checks fit in one goal.`,
    );
  }
  return checks;
}

function nextCheckId(checks: readonly GoalCheck[]) {
  const used = checks.map((check) => Number(check.id.replace(/^c/, "")) || 0);
  return `c${Math.max(0, ...used) + 1}`;
}

function withFields(goal: AssistantGoal, fields: GoalFields): AssistantGoal {
  const optional = (
    value: string | null | undefined,
    current: string | null,
    field: string,
  ) => (value === undefined ? current : text(value ?? "", field) || null);
  return {
    ...goal,
    doneWhen:
      optional(fields.doneWhen, goal.doneWhen, "completion criterion") ?? "",
    constraints: fields.constraints
      ? lines(fields.constraints, "constraints")
      : goal.constraints,
    checks: fields.checks
      ? mergeGoalChecks(goal.checks, fields.checks)
      : goal.checks,
    nextAction: optional(fields.nextAction, goal.nextAction, "next action"),
    waitingFor: optional(fields.waitingFor, goal.waitingFor, "waiting reason"),
    acceptanceSteps: fields.acceptanceSteps
      ? lines(fields.acceptanceSteps, "acceptance steps")
      : goal.acceptanceSteps,
    conclusion: optional(fields.conclusion, goal.conclusion, "conclusion"),
    deliverable: fields.deliverable ?? goal.deliverable,
  };
}

export function goalWorkPlan(plan: Partial<GoalWorkPlan>): GoalWorkPlan {
  return {
    workspace: plan.workspace?.trim() || null,
    prompt: plan.prompt?.trim() || null,
    agentRole: plan.agentRole?.trim() || null,
    teamTemplate: plan.teamTemplate?.trim() || null,
    host: plan.host?.trim() || null,
    isolateWorktree: plan.isolateWorktree === true,
    baseRef: plan.baseRef?.trim() || null,
    mode: plan.mode ?? "edit",
  };
}

/** Keeps what the user asked an assistant for as one thing, however many sessions it takes. */
export class GoalService {
  constructor(private readonly deps: GoalServiceDeps) {}

  async list(payload: ListGoalsPayload = {}): Promise<AssistantGoalRecord[]> {
    const goals = this.stored(payload);
    const records = await Promise.all(goals.map((goal) => this.record(goal)));
    return records.filter((record) => record !== null);
  }

  /** The goals themselves, without their issues and sessions. */
  stored({ personaId = null, closed = false }: ListGoalsPayload = {}) {
    const open = this.deps.repository.list({
      personaId,
      closed: false,
      limit: LIST_LIMIT,
    });
    if (!closed) return open;
    return [
      ...open,
      ...this.deps.repository.list({
        personaId,
        closed: true,
        limit: CLOSED_LIST_LIMIT,
      }),
    ];
  }

  get(issueId: string) {
    return this.deps.repository.get(issueId);
  }

  async read(target: GoalTarget) {
    return this.requireRecord((await this.require(target)).issueId);
  }

  async ref(issueId: string): Promise<GoalRef | null> {
    const issue = await this.deps.issues.resolve(issueId);
    return issue
      ? { issueId: issue.id, identifier: issue.identifier, title: issue.title }
      : null;
  }

  async create(
    payload: CreateGoalPayload,
    actor: IssueActor,
  ): Promise<AssistantGoalRecord> {
    if (!this.deps.personaExists(payload.personaId)) {
      throw new ReasonError("assistant.notFound", "Assistant was not found.");
    }
    const named = payload.issue
      ? await this.deps.issues.resolve(payload.issue)
      : null;
    if (payload.issue && !named) {
      throw new GoalError(
        "goal.issueNotFound",
        `No issue matches "${payload.issue}".`,
      );
    }
    const existing = named ? this.deps.repository.get(named.id) : null;
    if (existing) return this.adopt(existing, payload, actor);
    const title = payload.title?.trim();
    if (!named && !title) {
      throw new GoalError("payload.invalid", "A goal needs a title.");
    }
    const now = this.now();
    const draft = withFields(
      {
        issueId: named?.id ?? "",
        personaId: payload.personaId,
        phase: payload.queue ? "queued" : "active",
        doneWhen: "",
        constraints: [],
        conclusion: null,
        checks: [],
        nextAction: null,
        waitingFor: null,
        acceptanceSteps: [],
        // An issue the user already had is theirs to close.
        deliverable: named !== null,
        plan: payload.queue ? goalWorkPlan(payload.queue) : null,
        hold: null,
        snoozedUntil: null,
        revision: 1,
        createdAt: now,
        updatedAt: now,
        finishedAt: null,
      },
      payload,
    );
    const issue =
      named ??
      (await this.deps.issues.create({
        title: title ?? "",
        description: payload.description?.trim() || null,
        workspaceId: payload.workspaceId ?? null,
        priority: payload.priority ?? null,
        actor,
      }));
    try {
      this.deps.repository.insert({ ...draft, issueId: issue.id });
    } catch (error) {
      if (!named) await this.deps.issues.delete(issue.id);
      throw error;
    }
    await this.projectPhase(issue.id, draft.phase, actor);
    this.deps.announceChanged();
    return this.requireRecord(issue.id);
  }

  private async adopt(
    goal: AssistantGoal,
    payload: CreateGoalPayload,
    actor: IssueActor,
  ) {
    this.requireOwner(goal, payload.personaId);
    if (
      payload.queue &&
      goal.phase !== "active" &&
      goal.phase !== "queued" &&
      isOpenGoalPhase(goal.phase)
    )
      throw new GoalError(
        "goal.badPhase",
        `This is already being handled (${goal.phase}).`,
      );
    const plan = payload.queue ? goalWorkPlan(payload.queue) : goal.plan;
    const phase = payload.queue
      ? "queued"
      : isOpenGoalPhase(goal.phase)
        ? goal.phase
        : "active";
    await this.write(
      goal,
      { ...withFields(goal, payload), plan, phase, hold: null },
      actor,
    );
    return this.requireRecord(goal.issueId);
  }

  async update(payload: UpdateGoalPayload, actor: IssueActor) {
    const goal = await this.require(payload);
    if (
      payload.expectedRevision &&
      payload.expectedRevision !== goal.revision
    ) {
      throw this.changed();
    }
    if (!isOpenGoalPhase(goal.phase)) throw this.closed(goal);
    const phase = payload.phase ?? goal.phase;
    if (!canMoveGoal(goal.phase, phase)) {
      throw new GoalError(
        "goal.badPhase",
        `A goal cannot go from ${goal.phase} to ${phase}.`,
      );
    }
    const title = payload.title?.trim();
    if (title) await this.deps.issues.rename(goal.issueId, title, actor);
    const next = withFields(goal, payload);
    await this.write(
      goal,
      {
        ...next,
        phase,
        waitingFor:
          phase === "active" && payload.waitingFor === undefined
            ? null
            : next.waitingFor,
      },
      actor,
    );
    return this.requireRecord(goal.issueId);
  }

  /** The assistant considers the goal done. What the user must look at goes to review first. */
  async finish(payload: FinishGoalPayload, actor: IssueActor) {
    const goal = await this.require(payload);
    if (!isOpenGoalPhase(goal.phase)) throw this.closed(goal);
    const next = withFields(goal, payload);
    if (!next.conclusion) {
      throw new GoalError("payload.invalid", "State the conclusion.");
    }
    const open = openGoalChecks(next.checks);
    if (open.length > 0) {
      throw new GoalError(
        "goal.openChecks",
        `These checks have no result yet: ${open.map((check) => `[${check.id}] ${check.text}`).join("; ")}. Report what was run, or mark them blocked with the reason.`,
      );
    }
    await this.requireSettled(goal.issueId);
    await this.write(
      goal,
      {
        ...next,
        phase: finishedGoalPhase(next),
        nextAction: null,
        waitingFor: null,
      },
      actor,
    );
    return this.requireRecord(goal.issueId);
  }

  /** The user confirms the result. */
  async accept(target: GoalTarget, actor: IssueActor) {
    const goal = await this.require(target);
    if (goal.phase === "done") return this.requireRecord(goal.issueId);
    if (goal.phase !== "review") {
      throw new GoalError(
        "goal.badPhase",
        "Only a result under review can be accepted.",
      );
    }
    await this.write(goal, { ...goal, phase: "done" }, actor);
    return this.requireRecord(goal.issueId);
  }

  async reopen(target: GoalTarget, actor: IssueActor) {
    const goal = await this.require(target);
    if (goal.phase !== "review" && isOpenGoalPhase(goal.phase)) {
      throw new GoalError("goal.badPhase", "This goal is still open.");
    }
    await this.write(
      goal,
      { ...goal, phase: "active", finishedAt: null, snoozedUntil: null },
      actor,
    );
    return this.requireRecord(goal.issueId);
  }

  async drop(payload: DropGoalPayload, actor: IssueActor) {
    const goal = await this.require(payload);
    if (!isOpenGoalPhase(goal.phase)) throw this.closed(goal);
    const reason = payload.reason?.trim();
    if (reason) await this.deps.issues.comment(goal.issueId, reason, actor);
    await this.write(
      goal,
      { ...goal, phase: "dropped", waitingFor: null },
      actor,
    );
    return this.requireRecord(goal.issueId);
  }

  /** The user gives the goal to another assistant; its sessions stay with the one that started them. */
  async assign(goal: string, personaId: string, actor: IssueActor) {
    if (!this.deps.personaExists(personaId)) {
      throw new ReasonError("assistant.notFound", "Assistant was not found.");
    }
    const current = await this.require({ goal });
    if (!isOpenGoalPhase(current.phase)) throw this.closed(current);
    await this.write(current, { ...current, personaId }, actor);
    return this.requireRecord(current.issueId);
  }

  async snooze(target: GoalTarget, until: string) {
    const goal = await this.require(target);
    await this.write(goal, { ...goal, snoozedUntil: until }, null);
    return this.requireRecord(goal.issueId);
  }

  /** Changes the daemon makes as work goes on. A goal the user closed meanwhile stays closed. */
  async progress(
    issueId: string,
    change: (goal: AssistantGoal) => Partial<AssistantGoal> | null,
    actor: IssueActor,
  ): Promise<AssistantGoal | null> {
    const goal = this.deps.repository.get(issueId);
    if (!goal || !isOpenGoalPhase(goal.phase)) return goal;
    const fields = change(goal);
    if (!fields) return goal;
    return this.write(goal, { ...goal, ...fields }, actor);
  }

  /** The user moved the issue on the board: closing it ends the goal, and reopening it resumes it. */
  onIssueChanged(issue: Pick<IssueRecord, "id" | "statusCategory">) {
    const goal = this.deps.repository.get(issue.id);
    if (!goal) return;
    const closed =
      issue.statusCategory === "completed" ||
      issue.statusCategory === "canceled";
    if (closed === !isOpenGoalPhase(goal.phase)) return;
    const phase: GoalPhase = closed
      ? issue.statusCategory === "canceled"
        ? "dropped"
        : "done"
      : "active";
    this.store(goal, { ...goal, phase, waitingFor: null });
  }

  onIssueDeleted() {
    this.deps.announceChanged();
  }

  forgetPersona(personaId: string) {
    this.deps.repository.deleteByPersona(personaId);
  }

  similar(personaId: string, title: string, exceptIssueId: string | null) {
    const open = this.stored({ personaId }).filter(
      (goal) => goal.issueId !== exceptIssueId,
    );
    return Promise.all(open.map((goal) => this.ref(goal.issueId))).then(
      (refs) =>
        similarGoals(
          title,
          refs.filter((ref) => ref !== null),
        ),
    );
  }

  async require(target: GoalTarget): Promise<AssistantGoal> {
    const stored =
      this.deps.repository.get(target.goal) ??
      (await this.deps.issues
        .resolve(target.goal)
        .then((issue) => (issue ? this.deps.repository.get(issue.id) : null)));
    if (!stored) {
      throw new GoalError("goal.notFound", `No goal matches "${target.goal}".`);
    }
    if (target.personaId) this.requireOwner(stored, target.personaId);
    return stored;
  }

  private requireOwner(goal: AssistantGoal, personaId: string) {
    if (goal.personaId === personaId) return;
    throw new GoalError(
      "goal.otherAssistant",
      "Another assistant is responsible for this goal.",
    );
  }

  private async requireSettled(issueId: string) {
    const running = (await this.deps.workOf(issueId)).filter(
      (work) => work.state === "running" || work.waitingFor || work.queuedBy,
    );
    if (running.length > 0) {
      throw new GoalError(
        "goal.stillRunning",
        `Work is still under way: ${running.map((work) => `"${work.title}"`).join(", ")}.`,
      );
    }
    const waits = this.deps.openWaits(issueId);
    if (waits.length > 0) {
      throw new GoalError(
        "goal.stillWaiting",
        `Still waiting: ${waits.join("; ")}.`,
      );
    }
  }

  private async write(
    current: AssistantGoal,
    next: AssistantGoal,
    actor: IssueActor | null,
  ) {
    const stored = this.store(current, next);
    if (actor && current.phase !== stored.phase) {
      await this.projectPhase(stored.issueId, stored.phase, actor);
    }
    return stored;
  }

  private store(current: AssistantGoal, next: AssistantGoal) {
    const now = this.now();
    const open = isOpenGoalPhase(next.phase);
    const stored: AssistantGoal = {
      ...next,
      hold: next.phase === "queued" ? next.hold : null,
      snoozedUntil: next.phase === "review" ? next.snoozedUntil : null,
      revision: current.revision + 1,
      updatedAt: now,
      finishedAt: open ? null : (current.finishedAt ?? now),
    };
    if (!this.deps.repository.update(stored, current.revision)) {
      throw this.changed();
    }
    if (!open && isOpenGoalPhase(current.phase)) this.deps.onClosed(stored);
    this.deps.announceChanged();
    return stored;
  }

  private async projectPhase(
    issueId: string,
    phase: GoalPhase,
    actor: IssueActor,
  ) {
    if (phase === "queued") {
      await this.deps.issues.moveTo(
        issueId,
        ["unstarted", "backlog", "started"],
        actor,
      );
    } else if (phase === "done") {
      await this.deps.issues.moveTo(issueId, ["completed"], actor);
    } else if (phase === "dropped") {
      await this.deps.issues.moveTo(issueId, ["canceled", "completed"], actor);
    } else {
      await this.deps.issues.moveTo(issueId, ["started"], actor);
    }
  }

  private async record(
    goal: AssistantGoal,
  ): Promise<AssistantGoalRecord | null> {
    const issue = await this.deps.issues.resolve(goal.issueId);
    if (!issue) return null;
    return {
      ...goal,
      identifier: issue.identifier,
      title: issue.title,
      description: issue.description,
      priority: issue.priority,
      workspaceId: issue.workspaceId,
      statusCategory: issue.statusCategory,
      work: await this.deps.workOf(goal.issueId),
    };
  }

  private async requireRecord(issueId: string) {
    const goal = this.deps.repository.get(issueId);
    const record = goal ? await this.record(goal) : null;
    if (!record) throw new GoalError("goal.notFound", "The goal is gone.");
    return record;
  }

  private closed(goal: AssistantGoal) {
    return new GoalError(
      "goal.closed",
      `This goal is already ${goal.phase}; reopen it first.`,
    );
  }

  private changed() {
    return new GoalError(
      "goal.changed",
      "The goal changed meanwhile. Read it again and apply the change to what it says now.",
    );
  }

  private now() {
    return this.deps.now?.() ?? new Date().toISOString();
  }
}
