import type { AgentSession } from "@cocurdex/agent-core";
import type {
  HostCheckpointKind,
  NativeWorkspaceChangeEvidence,
  TurnChangeDiff,
  TurnChangeDiffRequest,
  TurnChangeFileContent,
  TurnChangeFileContentRequest,
  TurnChangeOutcome,
  TurnChangeSet,
  TurnFileChange,
  UndoTurnChangesInput,
  UndoTurnChangesResult,
} from "@cocurdex/shared";
import { collectTurnFilePaths, sumFileStats } from "@cocurdex/shared";
import { logDaemonDiagnostic } from "../diagnostics";
import { createCheckpointBlobStore } from "./blob-store";
import type { HostCheckpoint, HostCheckpointAdapter } from "./checkpoint";
import type { WorkspaceChangeRepository } from "./checkpoint-cleanup";
import {
  reconcileCheckpoints,
  deleteSessionCheckpoints as removeSessionCheckpoints,
} from "./checkpoint-cleanup";
import {
  type ActiveTurn,
  completeActiveTurn,
  logCaptureFailure,
  type WorkspaceTurnClaim,
} from "./complete-turn";
import {
  readTurnChangeDiff,
  readTurnChangeFileContent,
} from "./coordinator-file-content";
import { createFilesystemCheckpointAdapter } from "./filesystem-checkpoint";
import { createGitCheckpointAdapter } from "./git-checkpoint";
import { isGitWorkspace } from "./git-run";
import { sanitizeTurnFileChanges } from "./path-safety";
import { preflightTurnUndoSequence } from "./preflight-undo";
import { undoTurnChanges, withWorkspaceUndoLock } from "./undo-turn";

export interface BeginTurnInput {
  sessionId: string;
  userMessageId: string;
  workspaceRootPath: string;
}

export interface FinalizeTurnInput {
  sessionId: string;
  messageId: string;
}

export interface IngestNativeEvidenceInput {
  sessionId: string;
  userMessageId?: string | null;
  evidence: NativeWorkspaceChangeEvidence;
}

export interface WorkspaceChangeCoordinator {
  beginTurn(input: BeginTurnInput): Promise<TurnChangeSet>;
  markToolActivity(sessionId: string): void;
  ingestNativeEvidence(
    input: IngestNativeEvidenceInput,
  ): Promise<TurnChangeSet | null>;
  bindAssistantMessage(input: {
    sessionId: string;
    messageId: string;
  }): Promise<TurnChangeSet | null>;
  finalizeTurn(input: FinalizeTurnInput): Promise<TurnChangeSet | null>;
  failTurn(
    sessionId: string,
    outcome?: Exclude<TurnChangeOutcome, "completed">,
  ): Promise<TurnChangeSet | null>;
  undo(
    input: UndoTurnChangesInput & { workspaceRootPath: string },
  ): Promise<UndoTurnChangesResult>;
  preflightUndoSequence?(input: {
    changeSets: readonly TurnChangeSet[];
    workspaceRootPath: string;
  }): Promise<{
    status: "ok" | "conflict" | "failed";
    files: UndoTurnChangesResult["files"];
  }>;
  listBySession(sessionId: string): Promise<Record<string, TurnChangeSet>>;
  getByMessageId(
    sessionId: string,
    messageId: string,
  ): Promise<TurnChangeSet | null>;
  getFileContent(
    input: TurnChangeFileContentRequest & { workspaceRootPath: string },
  ): Promise<TurnChangeFileContent>;
  getDiff(
    input: TurnChangeDiffRequest & { workspaceRootPath: string },
  ): Promise<TurnChangeDiff>;
  deleteSessionCheckpoints(
    sessionId: string,
    workspaceRootPath?: string,
  ): Promise<void>;
  reconcile(workspaceRootPaths?: string[]): Promise<void>;
}

interface CoordinatorOptions {
  userDataPath: string;
  repository: WorkspaceChangeRepository;
  now?(): string;
  createId?(): string;
  getNativeSession?(sessionId: string): AgentSession | null;
  onChangeSet?(changeSet: TurnChangeSet): void;
  createAdapter?(workspaceRootPath: string): Promise<HostCheckpointAdapter>;
}

export function createWorkspaceChangeCoordinator(
  options: CoordinatorOptions,
): WorkspaceChangeCoordinator {
  const now = options.now ?? (() => new Date().toISOString());
  const createId = options.createId ?? (() => crypto.randomUUID());
  const blobStore = createCheckpointBlobStore(options.userDataPath);
  const filesystemAdapter = createFilesystemCheckpointAdapter(
    blobStore,
    options.userDataPath,
  );
  const gitAdapter = createGitCheckpointAdapter();
  const activeTurns = new Map<string, ActiveTurn>();
  const turnClaims: WorkspaceTurnClaim[] = [];
  const pendingToolActivity = new Set<string>();
  const completingTurns = new Map<string, Promise<TurnChangeSet | null>>();
  const checkpoints = new Map<string, HostCheckpoint>();
  let checkpointMaintenanceGate = Promise.resolve();
  const activeCheckpointOperations = new Set<Promise<unknown>>();

  function withCheckpointOperation<T>(operation: () => Promise<T>) {
    const work = checkpointMaintenanceGate.then(operation, operation);
    activeCheckpointOperations.add(work);
    return work.finally(() => activeCheckpointOperations.delete(work));
  }

  function withCheckpointMaintenance<T>(operation: () => Promise<T>) {
    const previousGate = checkpointMaintenanceGate;
    let releaseGate: (() => void) | null = null;
    const nextGate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    checkpointMaintenanceGate = previousGate.then(() => nextGate);
    const pendingOperations = [...activeCheckpointOperations];
    const work = previousGate.then(async () => {
      await Promise.allSettled(pendingOperations);
      return operation();
    });
    return work.finally(() => {
      releaseGate?.();
    });
  }

  async function defaultCreateAdapter(workspaceRootPath: string) {
    return (await isGitWorkspace(workspaceRootPath))
      ? gitAdapter
      : filesystemAdapter;
  }

  const createAdapter = options.createAdapter ?? defaultCreateAdapter;

  function adapterForKind(kind: HostCheckpointKind) {
    return kind === "git-checkpoint" ? gitAdapter : filesystemAdapter;
  }

  async function persist(changeSet: TurnChangeSet) {
    await options.repository.upsert(changeSet);
    options.onChangeSet?.(changeSet);
    return changeSet;
  }

  async function discard(
    active: ActiveTurn,
    turnCheckpoints: (HostCheckpoint | null)[],
  ) {
    const refs = turnCheckpoints
      .filter((checkpoint): checkpoint is HostCheckpoint => checkpoint != null)
      .map((checkpoint) => {
        checkpoints.delete(checkpoint.ref);
        checkpoints.delete(checkpoint.id);
        return checkpoint.ref;
      });
    await options.repository.deleteById(active.changeSet.id);
    if (refs.length > 0) {
      await active.adapter
        .cleanup({
          mode: "refs",
          refs,
          workspaceRootPath: active.workspaceRootPath,
        })
        .catch((error: unknown) => {
          logDaemonDiagnostic(
            "warn",
            "workspace-changes.discardCleanupFailed",
            {
              sessionId: active.changeSet.sessionId,
              refs,
              error: error instanceof Error ? error.message : String(error),
            },
          );
        });
    }
    const emptyChangeSet: TurnChangeSet = {
      ...active.changeSet,
      files: [],
      additions: 0,
      deletions: 0,
      hostBeforeCheckpointRef: null,
      hostBeforeCheckpointKind: null,
      hostAfterCheckpointRef: null,
      hostAfterCheckpointKind: null,
      undoable: false,
      status: "ready",
      updatedAt: now(),
    };
    options.onChangeSet?.(emptyChangeSet);
    return emptyChangeSet;
  }

  function rememberCheckpoint(checkpoint: HostCheckpoint | null) {
    if (checkpoint) {
      checkpoints.set(checkpoint.ref, checkpoint);
      checkpoints.set(checkpoint.id, checkpoint);
    }
  }

  function overlappingClaims(active: ActiveTurn, endedAt: number) {
    return turnClaims.filter(
      (claim) =>
        claim !== active.claim &&
        claim.workspaceRootPath === active.workspaceRootPath &&
        claim.startedAt <= endedAt &&
        (claim.endedAt == null || claim.endedAt >= active.claim.startedAt),
    );
  }

  function siblingPathsFor(active: ActiveTurn, endedAt: number) {
    return new Set(
      overlappingClaims(active, endedAt).flatMap((claim) => [...claim.paths]),
    );
  }

  function rememberClaimedPaths(
    claim: WorkspaceTurnClaim,
    files: TurnFileChange[] | null | undefined,
  ) {
    for (const path of collectTurnFilePaths(files)) {
      claim.paths.add(path);
    }
  }

  function pruneClaims(workspaceRootPath: string) {
    const hasActive = [...activeTurns.values()].some(
      (turn) => turn.workspaceRootPath === workspaceRootPath,
    );
    if (hasActive) {
      return;
    }
    for (let index = turnClaims.length - 1; index >= 0; index -= 1) {
      if (turnClaims[index]?.workspaceRootPath === workspaceRootPath) {
        turnClaims.splice(index, 1);
      }
    }
  }

  async function completeTurn(
    sessionId: string,
    messageId: string | undefined,
    outcome: TurnChangeOutcome,
  ) {
    const inFlight = completingTurns.get(sessionId);
    if (inFlight) {
      return inFlight;
    }
    const work = withCheckpointOperation(async () => {
      const active = activeTurns.get(sessionId);
      if (!active || active.finalized) {
        return active?.changeSet ?? null;
      }
      const endedAt = Date.now();
      try {
        const changeSet = await completeActiveTurn({
          active,
          messageId,
          outcome,
          getNativeSession: options.getNativeSession,
          now,
          siblingPaths: siblingPathsFor(active, endedAt),
          persist,
          discard,
          rememberCheckpoint,
        });
        active.claim.endedAt = endedAt;
        rememberClaimedPaths(active.claim, changeSet.files);
        return changeSet;
      } finally {
        active.finalized = true;
        active.claim.endedAt = active.claim.endedAt ?? endedAt;
        activeTurns.delete(sessionId);
        pruneClaims(active.workspaceRootPath);
      }
    });
    completingTurns.set(sessionId, work);
    try {
      return await work;
    } finally {
      completingTurns.delete(sessionId);
    }
  }

  async function adapterForChangeSet(
    changeSet: TurnChangeSet,
    workspaceRootPath: string,
  ) {
    const kind =
      changeSet.hostBeforeCheckpointKind ?? changeSet.hostAfterCheckpointKind;
    const current = await createAdapter(workspaceRootPath);
    if (!kind || current.kind === kind) {
      return current;
    }
    return adapterForKind(kind);
  }

  return {
    async beginTurn(input) {
      if (activeTurns.has(input.sessionId)) {
        await completeTurn(input.sessionId, undefined, "interrupted");
      }
      return withCheckpointOperation(async () => {
        const adapter = await createAdapter(input.workspaceRootPath);
        const timestamp = now();
        let before: HostCheckpoint | null = null;
        try {
          before = await adapter.capture({
            workspaceRootPath: input.workspaceRootPath,
            sessionId: input.sessionId,
            userMessageId: input.userMessageId,
            phase: "before",
          });
          rememberCheckpoint(before);
        } catch (error) {
          before = null;
          logCaptureFailure({
            phase: "before",
            sessionId: input.sessionId,
            userMessageId: input.userMessageId,
            workspaceRootPath: input.workspaceRootPath,
            error,
          });
        }
        const changeSet: TurnChangeSet = {
          id: createId(),
          sessionId: input.sessionId,
          messageId: "",
          userMessageId: input.userMessageId,
          source: adapter.kind,
          coverage: before ? "workspace" : "tool-call",
          files: [],
          hostBeforeCheckpointRef: before?.ref ?? null,
          hostBeforeCheckpointKind: before?.kind ?? null,
          status: "collecting",
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        const claim: WorkspaceTurnClaim = {
          sessionId: input.sessionId,
          workspaceRootPath: input.workspaceRootPath,
          startedAt: Date.now(),
          endedAt: null,
          paths: new Set(),
        };
        turnClaims.push(claim);
        activeTurns.set(input.sessionId, {
          workspaceRootPath: input.workspaceRootPath,
          adapter,
          native: null,
          before,
          changeSet,
          claim,
          touchedWorkspace: pendingToolActivity.delete(input.sessionId),
        });
        return persist(changeSet);
      });
    },

    markToolActivity(sessionId) {
      const active = activeTurns.get(sessionId);
      if (active) {
        active.touchedWorkspace = true;
        return;
      }
      pendingToolActivity.add(sessionId);
    },

    async ingestNativeEvidence(input) {
      const active = activeTurns.get(input.sessionId);
      if (!active) {
        return null;
      }
      if (
        input.userMessageId &&
        active.changeSet.userMessageId !== input.userMessageId
      ) {
        return active.changeSet;
      }
      const files = sanitizeTurnFileChanges(input.evidence.files);
      active.native = { ...input.evidence, files };
      rememberClaimedPaths(active.claim, files);
      const timestamp = now();
      const stats = sumFileStats(files);
      active.changeSet = {
        ...active.changeSet,
        source: input.evidence.source,
        coverage: input.evidence.coverage,
        files,
        additions: input.evidence.additions ?? stats.additions,
        deletions: input.evidence.deletions ?? stats.deletions,
        providerTurnId:
          input.evidence.providerTurnId ?? active.changeSet.providerTurnId,
        nativeCheckpointRef:
          input.evidence.nativeCheckpointRef ??
          active.changeSet.nativeCheckpointRef,
        updatedAt: timestamp,
      };
      return persist(active.changeSet);
    },

    async bindAssistantMessage(input) {
      const active = activeTurns.get(input.sessionId);
      if (!active) {
        return null;
      }
      active.changeSet = {
        ...active.changeSet,
        messageId: input.messageId,
        updatedAt: now(),
      };
      return persist(active.changeSet);
    },

    finalizeTurn(input) {
      return completeTurn(input.sessionId, input.messageId, "completed");
    },

    failTurn(sessionId, outcome = "failed") {
      return completeTurn(sessionId, undefined, outcome);
    },

    undo(input) {
      return withCheckpointOperation(() =>
        withWorkspaceUndoLock(input.workspaceRootPath, async () => {
          const changeSet =
            (await options.repository.getByMessageId(
              input.sessionId,
              input.messageId,
            )) ??
            (await options.repository.getByUserMessageId(
              input.sessionId,
              input.messageId,
            ));
          if (!changeSet) {
            throw new Error("Turn change set was not found");
          }
          const adapter = await adapterForChangeSet(
            changeSet,
            input.workspaceRootPath,
          );
          if (
            changeSet.hostBeforeCheckpointKind &&
            adapter.kind !== changeSet.hostBeforeCheckpointKind
          ) {
            return {
              changeSetId: changeSet.id,
              status: "failed" as const,
              files: changeSet.files.map((file) => ({
                path: file.path,
                status: "failed" as const,
                reason:
                  "Host checkpoint adapter does not match the recorded kind",
              })),
              recoveryCheckpointRef:
                changeSet.hostRecoveryCheckpointRef ?? null,
            };
          }
          return undoTurnChanges({
            changeSet,
            workspaceRootPath: input.workspaceRootPath,
            adapter,
            checkpoints,
            getNativeSession: options.getNativeSession,
            createId,
            now,
            persist,
          });
        }),
      );
    },

    preflightUndoSequence(input) {
      return withCheckpointOperation(() =>
        withWorkspaceUndoLock(input.workspaceRootPath, async () => {
          if (input.changeSets.length === 0) {
            return { status: "ok" as const, files: [] };
          }
          const currentHashes = new Map<string, string | null>();
          for (const changeSet of input.changeSets) {
            const adapter = await adapterForChangeSet(
              changeSet,
              input.workspaceRootPath,
            );
            for (const file of changeSet.files) {
              if (currentHashes.has(file.path)) continue;
              currentHashes.set(
                file.path,
                await adapter.hashWorkingTreeFile(
                  input.workspaceRootPath,
                  file.path,
                ),
              );
            }
          }
          return preflightTurnUndoSequence(input.changeSets, currentHashes);
        }),
      );
    },

    listBySession(sessionId) {
      return options.repository.listBySessionId(sessionId);
    },

    getByMessageId(sessionId, messageId) {
      return options.repository.getByMessageId(sessionId, messageId);
    },

    async getFileContent(input) {
      const changeSet =
        (await options.repository.getByMessageId(
          input.sessionId,
          input.messageId,
        )) ??
        (await options.repository.getByUserMessageId(
          input.sessionId,
          input.messageId,
        ));
      if (!changeSet) {
        throw new Error("Turn change set was not found");
      }
      const adapter = await adapterForChangeSet(
        changeSet,
        input.workspaceRootPath,
      );
      return readTurnChangeFileContent(changeSet, input, adapter, checkpoints);
    },

    async getDiff(input) {
      const changeSet =
        (await options.repository.getByMessageId(
          input.sessionId,
          input.messageId,
        )) ??
        (await options.repository.getByUserMessageId(
          input.sessionId,
          input.messageId,
        ));
      if (!changeSet) {
        return { status: "missing", files: [] };
      }
      try {
        const adapter = await adapterForChangeSet(
          changeSet,
          input.workspaceRootPath,
        );
        return await readTurnChangeDiff(changeSet, input, adapter, checkpoints);
      } catch (error) {
        logDaemonDiagnostic("warn", "workspace-changes.turnDiffFailed", {
          sessionId: input.sessionId,
          messageId: input.messageId,
          changeSetId: changeSet.id,
          status: changeSet.status,
          error: error instanceof Error ? error.message : String(error),
        });
        return { status: "error", files: [] };
      }
    },

    deleteSessionCheckpoints(sessionId, workspaceRootPath) {
      return withCheckpointMaintenance(() =>
        removeSessionCheckpoints({
          sessionId,
          workspaceRootPath,
          repository: options.repository,
          filesystemAdapter,
          gitAdapter,
          blobStore,
        }),
      );
    },

    reconcile(workspaceRootPaths) {
      return withCheckpointMaintenance(() =>
        reconcileCheckpoints({
          repository: options.repository,
          filesystemAdapter,
          gitAdapter,
          blobStore,
          workspaceRootPaths,
        }),
      );
    },
  };
}
