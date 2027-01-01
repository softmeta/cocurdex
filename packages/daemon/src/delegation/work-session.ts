import type {
  AgentInputDelivery,
  CreateSessionPayload,
  DelegatedWorkDelivered,
  DelegatedWorkDelivery,
  DelegatedWorkMode,
  DelegatedWorkWaitingFor,
  MessageRecord,
  RunLimit,
  SendSessionCommand,
  SessionRecord,
} from "@cocurdex/shared";
import type { TeamProgress } from "../team";
import { workModeSettings } from "./work-mode";
import type { WorkReports } from "./work-reports";
import { branchSlug, DelegationError } from "./work-targets";

export interface WorkSessionDependencies {
  reports: WorkReports;
  createSession(input: CreateSessionPayload): Promise<SessionRecord>;
  saveSession(session: SessionRecord): Promise<void>;
  createWorktree(input: {
    workspaceId: string;
    branch: string;
    startPoint?: string;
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
  hasDirectUserMessage(sessionId: string): Promise<boolean>;
  waitingFor(sessionId: string): DelegatedWorkWaitingFor | null;
  /** The run limit the session waits on before it can start, if any. */
  queuedBy(sessionId: string): RunLimit | null;
  stalledSince(sessionId: string): string | null;
  archiveSession(sessionId: string): Promise<unknown>;
  deleteSession?(sessionId: string): Promise<unknown>;
}

export type OwnershipDependencies = Pick<
  WorkSessionDependencies,
  "reports" | "hasDirectUserMessage"
>;

type IdleCheckDependencies = Pick<
  WorkSessionDependencies,
  "hasActiveRun" | "teamBusy" | "waitingFor" | "queuedBy"
>;

/** Briefings, follow-ups, and peers all carry an origin; only what the user typed has none. */
export async function sessionTakenOver(
  deps: OwnershipDependencies,
  sessionId: string,
) {
  if (deps.reports.isHandedBack(sessionId)) return false;
  return deps.hasDirectUserMessage(sessionId);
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
    deps.queuedBy(sessionId) ||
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
  if (await deps.hasDirectUserMessage(sessionId)) {
    deps.reports.handBack(sessionId);
  }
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

async function createWorktree(
  deps: WorkSessionDependencies,
  session: SessionRecord,
  title: string,
  baseRef: string | null,
) {
  try {
    return await deps.createWorktree({
      workspaceId: session.workspaceId,
      branch: `assistant/${branchSlug(title)}-${session.id.slice(0, 6)}`,
      ...(baseRef ? { startPoint: baseRef } : {}),
    });
  } catch (error) {
    if (!baseRef) throw error;
    throw new DelegationError(
      "base_ref_unusable",
      `Could not start a worktree from "${baseRef}": ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export async function createWorkSession(
  deps: WorkSessionDependencies,
  input: {
    workspaceId: string;
    agentRoleId: string | null;
    title: string;
    isolateWorktree: boolean;
    baseRef: string | null;
    /** Works in this existing worktree instead of a new one. */
    worktreePath?: string | null;
    mode: DelegatedWorkMode;
  },
) {
  const baseRef = input.baseRef?.trim() || null;
  if (baseRef?.startsWith("-")) {
    throw new DelegationError(
      "base_ref_unusable",
      `"${baseRef}" is not a branch, tag, or commit.`,
    );
  }
  const created = await deps.createSession({
    workspaceId: input.workspaceId,
    agentRoleId: input.agentRoleId,
    title: input.title,
  });
  try {
    let session = {
      ...created,
      ...workModeSettings(created.agentType, input.mode),
    };
    if (input.worktreePath) {
      session = { ...session, worktreePath: input.worktreePath };
    } else if (input.isolateWorktree || baseRef) {
      const { path } = await createWorktree(
        deps,
        created,
        input.title,
        baseRef,
      );
      session = { ...session, worktreePath: path };
    }
    await deps.saveSession(session);
    if (input.mode !== "edit") deps.reports.setMode(session.id, input.mode);
    return session;
  } catch (error) {
    await deps.deleteSession?.(created.id).catch(() => undefined);
    throw error;
  }
}

export async function followUpDelivery(
  deps: Pick<WorkSessionDependencies, "hasActiveRun" | "supportsSteering">,
  session: SessionRecord,
  requested: DelegatedWorkDelivery = "auto",
): Promise<AgentInputDelivery> {
  if (!deps.hasActiveRun(session.id)) return "start-new-run";
  if (requested === "queue") return "queue-after-run";
  return (await deps.supportsSteering(session))
    ? "steer-active-run"
    : "queue-after-run";
}

export function workDelivered(
  deps: Pick<WorkSessionDependencies, "queuedBy">,
  sessionId: string,
  delivery: AgentInputDelivery,
): DelegatedWorkDelivered {
  if (delivery === "steer-active-run") return "steered";
  if (delivery === "queue-after-run" || deps.queuedBy(sessionId)) {
    return "queued";
  }
  return "started";
}
