import type {
  AgentInputDelivery,
  CreateSessionPayload,
  DelegatedWorkWaitingFor,
  MessageRecord,
  RunLimit,
  SendSessionCommand,
  SessionRecord,
} from "@cocurdex/shared";
import type { TeamProgress } from "../team";
import type { WorkReports } from "./work-reports";
import { branchSlug, DelegationError } from "./work-targets";

export interface WorkSessionDependencies {
  reports: WorkReports;
  createSession(input: CreateSessionPayload): Promise<SessionRecord>;
  saveSession(session: SessionRecord): Promise<void>;
  createWorktree(input: {
    workspaceId: string;
    branch: string;
  }): Promise<{ path: string }>;
  sendSessionMessage(command: SendSessionCommand): Promise<MessageRecord>;
  hasActiveRun(sessionId: string): boolean;
  /** Whether the session leads a team with a teammate still working. */
  teamBusy(sessionId: string): Promise<boolean>;
  /** How the team the session leads moved on since its last turn ended; null when it leads none. */
  teamProgress(
    sessionId: string,
    turnEndedAt: string | null,
  ): Promise<TeamProgress | null>;
  supportsSteering(session: SessionRecord): Promise<boolean>;
  latestDirectUserMessageAt(sessionId: string): Promise<string | null>;
  waitingFor(sessionId: string): DelegatedWorkWaitingFor | null;
  /** The run limit the session waits on before it can start, if any. */
  queuedBy(sessionId: string): RunLimit | null;
  stalledSince(sessionId: string): string | null;
  archiveSession(sessionId: string): Promise<unknown>;
  deleteSession?(sessionId: string): Promise<unknown>;
}

export type OwnershipDependencies = Pick<
  WorkSessionDependencies,
  "reports" | "latestDirectUserMessageAt"
>;

type IdleCheckDependencies = Pick<
  WorkSessionDependencies,
  "hasActiveRun" | "teamBusy" | "waitingFor"
>;

/** Briefings, follow-ups, and peers all carry an origin; only what the user typed has none. */
export async function sessionTakenOver(
  deps: OwnershipDependencies,
  sessionId: string,
) {
  const typedAt = await deps.latestDirectUserMessageAt(sessionId);
  if (!typedAt) return false;
  const handedBackAt = deps.reports.handedBackAt(sessionId);
  return !handedBackAt || Date.parse(typedAt) > Date.parse(handedBackAt);
}

export function takenOverError() {
  return new DelegationError(
    "work_taken_over",
    "The user took this session over; leave it to them.",
  );
}

export async function requireAssistantOwns(
  deps: OwnershipDependencies,
  sessionId: string,
) {
  if (await sessionTakenOver(deps, sessionId)) throw takenOverError();
}

async function requireIdle(deps: IdleCheckDependencies, sessionId: string) {
  if (
    deps.hasActiveRun(sessionId) ||
    deps.waitingFor(sessionId) ||
    (await deps.teamBusy(sessionId))
  ) {
    throw new DelegationError(
      "work_busy",
      "The session is still working or waiting for the user; wait until it finishes.",
    );
  }
}

/** The user returns a session they took over; their next message in it takes it over again. */
export async function handBackWorkSession(
  deps: OwnershipDependencies,
  sessionId: string,
) {
  const typedAt = await deps.latestDirectUserMessageAt(sessionId);
  if (typedAt) deps.reports.handBack(sessionId, typedAt);
}

/** Lets an instruction through to the assistant's own session, or to one it reclaims while idle. */
export async function claimWorkSession(
  deps: OwnershipDependencies & IdleCheckDependencies,
  sessionId: string,
  reclaim: boolean,
) {
  if (!(await sessionTakenOver(deps, sessionId))) return;
  if (!reclaim) throw takenOverError();
  await requireIdle(deps, sessionId);
  await handBackWorkSession(deps, sessionId);
}

/**
 * Archives a delegated session once it is idle and still the assistant's. Its worktree stays:
 * unmerged work in it is the user's to keep or remove.
 */
export async function archiveWorkSession(
  deps: OwnershipDependencies &
    IdleCheckDependencies &
    Pick<WorkSessionDependencies, "archiveSession">,
  session: SessionRecord,
) {
  if (session.archivedAt) return;
  await requireAssistantOwns(deps, session.id);
  await requireIdle(deps, session.id);
  await deps.archiveSession(session.id);
}

export async function createWorkSession(
  deps: WorkSessionDependencies,
  input: {
    workspaceId: string;
    agentRoleId: string | null;
    title: string;
    isolateWorktree: boolean;
  },
) {
  const created = await deps.createSession({
    workspaceId: input.workspaceId,
    agentRoleId: input.agentRoleId,
    title: input.title,
  });
  if (!input.isolateWorktree) return created;
  try {
    const { path } = await deps.createWorktree({
      workspaceId: created.workspaceId,
      branch: `assistant/${branchSlug(input.title)}-${created.id.slice(0, 6)}`,
    });
    const isolated = { ...created, worktreePath: path };
    await deps.saveSession(isolated);
    return isolated;
  } catch (error) {
    await deps.deleteSession?.(created.id).catch(() => undefined);
    throw error;
  }
}

export async function followUpDelivery(
  deps: Pick<WorkSessionDependencies, "hasActiveRun" | "supportsSteering">,
  session: SessionRecord,
): Promise<AgentInputDelivery> {
  if (!deps.hasActiveRun(session.id)) return "start-new-run";
  return (await deps.supportsSteering(session))
    ? "steer-active-run"
    : "queue-after-run";
}
