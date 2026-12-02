import type {
  TurnChangeSet,
  TurnFileChange,
  UndoFileResult,
} from "@cocurdex/shared";

export function preflightTurnUndo(
  files: TurnFileChange[],
  currentHashes: Map<string, string | null>,
): UndoFileResult[] {
  return files.map((file) => {
    if (file.restorable === false) {
      return {
        path: file.path,
        status: "failed",
        reason: "Checkpoint bytes are unavailable",
      };
    }
    const currentHash = currentHashes.get(file.path) ?? null;
    const expectedAfterHash = file.afterHash ?? null;
    if (file.operation === "delete") {
      if (currentHash != null) {
        return {
          path: file.path,
          status: "conflict",
          reason: "File exists after a turn that deleted it",
        };
      }
      return { path: file.path, status: "restored" };
    }

    if (currentHash !== expectedAfterHash) {
      return {
        path: file.path,
        status: "conflict",
        reason: "File changed after this turn",
      };
    }
    return { path: file.path, status: "restored" };
  });
}

export function undoHasConflicts(results: UndoFileResult[]) {
  return results.some((result) => result.status === "conflict");
}

export function undoHasBlockingFailures(results: UndoFileResult[]) {
  return results.some(
    (result) => result.status === "conflict" || result.status === "failed",
  );
}

/**
 * Validates a newest-to-oldest sequence of turn change sets before any file is mutated,
 * advancing each path's simulated hash to its pre-turn hash after each turn passes.
 */
export function preflightTurnUndoSequence(
  changeSets: readonly Pick<TurnChangeSet, "files">[],
  initialHashes: ReadonlyMap<string, string | null>,
): { status: "ok" | "conflict" | "failed"; files: UndoFileResult[] } {
  const simulated = new Map(initialHashes);
  for (const changeSet of changeSets) {
    const results = preflightTurnUndo(changeSet.files, simulated);
    if (undoHasConflicts(results)) {
      return { status: "conflict", files: results };
    }
    if (undoHasBlockingFailures(results)) {
      return { status: "failed", files: results };
    }
    for (const file of changeSet.files) {
      simulated.set(
        file.path,
        file.operation === "add" ? null : (file.beforeHash ?? null),
      );
    }
  }
  return { status: "ok", files: [] };
}
