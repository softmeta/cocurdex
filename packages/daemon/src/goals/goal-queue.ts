import {
  type AgentRunLimits,
  type AssistantGoal,
  type AssistantGoalRecord,
  type DelegationCatalog,
  errorReason,
  type GoalHold,
  type GoalWorkPlan,
  type IssueActor,
  type IssueRelation,
  isGoalAdvancing,
  orderQueuedGoals,
  type StartDelegatedWorkPayload,
} from "@cocurdex/shared";
import { logDaemonDiagnostic } from "../diagnostics";
import type { GoalService } from "./goal-service";

const SETTLE_MS = 250;
const RECHECK_MS = 5 * 60_000;
const DIGEST_MAX_MS = 60 * 60_000;

const NO_WORKSPACE = new Set([
  "delegation.workspaceAmbiguous",
  "delegation.workspaceNotFound",
]);
const HOST_OFFLINE = "delegation.hostUnreachable";

export interface GoalQueueDeps {
  goals: Pick<GoalService, "list" | "stored" | "progress">;
  persona(id: string): {
    homeSessionId: string;
    queuePausedAt: string | null;
    queueLimit: number;
  } | null;
  paused(): Promise<boolean>;
  activeRuns(): number;
  limits(): Promise<AgentRunLimits>;
  relations(issueId: string): Promise<IssueRelation[]>;
  /** The one workspace work can go to when none is named. */
  onlyWorkspace(): Promise<string | null>;
  hosts(): Promise<NonNullable<DelegationCatalog["hosts"]>>;
  start(payload: StartDelegatedWorkPayload): Promise<unknown>;
  /** One notification for everything the queue finished. */
  digest(personaId: string, titles: readonly string[]): void;
  now?: () => Date;
}

interface Digest {
  since: number;
  titles: string[];
}

function sameHold(left: GoalHold | null, right: GoalHold | null) {
  return left?.reason === right?.reason && left?.detail === right?.detail;
}

/** Starts what the user queued for an assistant as soon as there is room, one thing at a time. */
export class GoalQueue {
  private running = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pass: Promise<void> | null = null;
  private again = false;
  private readonly digests = new Map<string, Digest>();

  constructor(private readonly deps: GoalQueueDeps) {}

  start() {
    this.running = true;
    this.poke();
  }

  async stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.pass;
  }

  /** Something changed that may make room or unblock a goal. */
  poke() {
    this.wakeIn(SETTLE_MS);
  }

  /** A queued goal ended; the user hears about it together with the others. */
  finished(personaId: string, title: string) {
    const digest = this.digests.get(personaId) ?? {
      since: this.now(),
      titles: [],
    };
    this.digests.set(personaId, {
      ...digest,
      titles: [...digest.titles, title],
    });
    this.poke();
  }

  run(): Promise<void> {
    this.again = true;
    this.pass ??= this.untilQuiet()
      .catch((error: unknown) =>
        logDaemonDiagnostic("warn", "goalQueue.failed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      )
      .finally(() => {
        this.pass = null;
        if (this.hasWork()) this.wakeIn(RECHECK_MS);
      });
    return this.pass;
  }

  private async untilQuiet() {
    while (this.again && this.running) {
      this.again = false;
      for (const personaId of this.personaIds()) await this.advance(personaId);
    }
  }

  private personaIds() {
    return new Set([
      ...this.queued().map((goal) => goal.personaId),
      ...this.digests.keys(),
    ]);
  }

  private queued() {
    return this.deps.goals.stored().filter((goal) => goal.phase === "queued");
  }

  private hasWork() {
    return this.digests.size > 0 || this.queued().length > 0;
  }

  private async advance(personaId: string) {
    const persona = this.deps.persona(personaId);
    if (!persona) {
      this.digests.delete(personaId);
      return;
    }
    const goals = await this.deps.goals.list({ personaId });
    const now = new Date(this.now());
    let advancing = goals.filter((goal) => isGoalAdvancing(goal, now)).length;
    const actor: IssueActor = {
      kind: "session",
      sessionId: persona.homeSessionId,
    };
    const paused = persona.queuePausedAt !== null || (await this.deps.paused());
    let started = false;
    for (const goal of orderQueuedGoals(goals)) {
      if (!this.running) return;
      // It stays until the user changes or queues it again.
      if (goal.hold?.reason === "start-failed") continue;
      const hold =
        (paused ? { reason: "paused" as const, detail: null } : null) ??
        (await this.blocked(goal)) ??
        (await this.unplaced(goal)) ??
        (await this.full(advancing, persona.queueLimit, started));
      if (hold) {
        await this.hold(goal, hold, actor);
        continue;
      }
      if (await this.begin(goal, actor)) {
        advancing += 1;
        started = true;
      }
    }
    this.flushDigest(personaId, advancing === 0);
  }

  private async begin(goal: AssistantGoalRecord, actor: IssueActor) {
    try {
      await this.deps.start(await this.payload(goal));
      return true;
    } catch (error) {
      const reason = errorReason(error) ?? "";
      const detail = error instanceof Error ? error.message : String(error);
      await this.hold(
        goal,
        {
          reason: NO_WORKSPACE.has(reason)
            ? "no-workspace"
            : reason === HOST_OFFLINE
              ? "host-offline"
              : "start-failed",
          detail,
        },
        actor,
      );
      return false;
    }
  }

  private async hold(goal: AssistantGoal, hold: GoalHold, actor: IssueActor) {
    await this.deps.goals.progress(
      goal.issueId,
      (current) =>
        current.phase === "queued" && sameHold(current.hold, hold)
          ? null
          : { phase: "queued", hold },
      actor,
    );
  }

  private async blocked(goal: AssistantGoalRecord): Promise<GoalHold | null> {
    const blocker = (await this.deps.relations(goal.issueId)).find(
      (relation) =>
        relation.kind === "blocks" &&
        relation.direction === "incoming" &&
        relation.issue.statusCategory !== "completed" &&
        relation.issue.statusCategory !== "canceled",
    );
    return blocker
      ? {
          reason: "blocked",
          detail: `${blocker.issue.identifier} ${blocker.issue.title}`,
        }
      : null;
  }

  private async unplaced(goal: AssistantGoalRecord): Promise<GoalHold | null> {
    const host = goal.plan?.host;
    if (host) {
      const known = (await this.deps.hosts()).find(
        (item) => item.id === host || item.name === host,
      );
      return known?.status === "connected" || known?.status === "unknown"
        ? null
        : { reason: "host-offline", detail: known?.name ?? host };
    }
    return (await this.workspaceOf(goal))
      ? null
      : { reason: "no-workspace", detail: null };
  }

  private async full(
    advancing: number,
    queueLimit: number,
    started: boolean,
  ): Promise<GoalHold | null> {
    const { maxConcurrentRuns } = await this.deps.limits();
    // One place stays free for what the user asks for directly.
    const room = Math.max(1, maxConcurrentRuns - 1);
    const runs = this.deps.activeRuns() + (started ? 1 : 0);
    return advancing >= queueLimit || runs >= room
      ? { reason: "no-slot", detail: null }
      : null;
  }

  private async workspaceOf(goal: AssistantGoalRecord) {
    return (
      goal.plan?.workspace ??
      goal.workspaceId ??
      (await this.deps.onlyWorkspace())
    );
  }

  private async payload(
    goal: AssistantGoalRecord,
  ): Promise<StartDelegatedWorkPayload> {
    const plan: Partial<GoalWorkPlan> = goal.plan ?? {};
    return {
      personaId: goal.personaId,
      goal: goal.issueId,
      title: goal.title,
      prompt:
        plan.prompt ??
        [
          `Do what issue ${goal.identifier} asks: ${goal.title}`,
          ...(goal.description ? [goal.description] : []),
        ].join("\n\n"),
      workspace: (await this.workspaceOf(goal)) ?? "",
      agentRole: plan.agentRole ?? null,
      teamTemplate: plan.teamTemplate ?? null,
      host: plan.host ?? null,
      isolateWorktree: plan.isolateWorktree === true,
      baseRef: plan.baseRef ?? null,
      mode: plan.mode ?? "edit",
    };
  }

  private flushDigest(personaId: string, idle: boolean) {
    const digest = this.digests.get(personaId);
    if (!digest) return;
    if (!idle && this.now() - digest.since < DIGEST_MAX_MS) return;
    this.digests.delete(personaId);
    this.deps.digest(personaId, digest.titles);
  }

  private wakeIn(ms: number) {
    if (!this.running) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(), ms);
    this.timer.unref?.();
  }

  private now() {
    return (this.deps.now?.() ?? new Date()).getTime();
  }
}
