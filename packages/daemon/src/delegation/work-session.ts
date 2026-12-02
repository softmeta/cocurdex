import type {
  AgentInputDelivery,
  CreateSessionPayload,
  MessageRecord,
  SendSessionCommand,
  SessionRecord,
} from "@cocurdex/shared";
import { branchSlug, DelegationError } from "./work-targets";

export interface WorkSessionDependencies {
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
  supportsSteering(session: SessionRecord): Promise<boolean>;
  listMessages(sessionId: string): Promise<MessageRecord[]>;
  hasDirectUserMessage?(sessionId: string): Promise<boolean>;
  archiveSession(sessionId: string): Promise<unknown>;
  deleteSession?(sessionId: string): Promise<unknown>;
}

/** Briefings, follow-ups, and peers all carry an origin; only what the user typed has none. */
export function userTookOver(messages: readonly MessageRecord[]) {
  return messages.some((message) => message.role === "user" && !message.origin);
}

export async function sessionTakenOver(
  deps: Pick<WorkSessionDependencies, "listMessages" | "hasDirectUserMessage">,
  sessionId: string,
) {
  if (deps.hasDirectUserMessage) {
    return deps.hasDirectUserMessage(sessionId);
  }
  return userTookOver(await deps.listMessages(sessionId));
}

/**
 * Archives a delegated session once it is idle and still the assistant's. Its worktree stays:
 * unmerged work in it is the user's to keep or remove.
 */
export async function archiveWorkSession(
  deps: Pick<
    WorkSessionDependencies,
    | "hasActiveRun"
    | "teamBusy"
    | "listMessages"
    | "hasDirectUserMessage"
    | "archiveSession"
  > & { waitingFor(sessionId: string): unknown },
  session: SessionRecord,
) {
  if (session.archivedAt) return;
  if (await sessionTakenOver(deps, session.id)) {
    throw new DelegationError(
      "work_taken_over",
      "The user took this session over; leave it to them.",
    );
  }
  if (
    deps.hasActiveRun(session.id) ||
    deps.waitingFor(session.id) ||
    (await deps.teamBusy(session.id))
  ) {
    throw new DelegationError(
      "work_busy",
      "The session is still working or waiting for the user; stop it or wait for its report first.",
    );
  }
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
