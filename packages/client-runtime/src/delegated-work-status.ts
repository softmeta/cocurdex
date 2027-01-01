import type { DelegatedWorkRecord, DelegatedWorkState } from "@cocurdex/shared";

export type DelegatedWorkStatus =
  | DelegatedWorkState
  | "hostOffline"
  | "waitingOnHost"
  | "waitingForYou"
  | "queued"
  | "stalled";

/** The one thing worth saying about delegated work, most pressing first. */
export function delegatedWorkStatus(
  work: DelegatedWorkRecord,
): DelegatedWorkStatus {
  if (work.host && !work.host.reachable) return "hostOffline";
  if (work.waitingFor) return work.host ? "waitingOnHost" : "waitingForYou";
  if (work.queuedBy) return "queued";
  if (work.stalledSince) return "stalled";
  return work.state;
}

export function isActiveDelegatedWork(work: DelegatedWorkRecord) {
  return (
    work.state === "running" || work.state === "idle" || Boolean(work.queuedBy)
  );
}

export function canHandBackWork(work: DelegatedWorkRecord) {
  return (
    work.userTookOver &&
    work.state !== "archived" &&
    (work.host === null || work.host.reachable)
  );
}
