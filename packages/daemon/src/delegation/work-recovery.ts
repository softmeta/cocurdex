import type { DelegationRow } from "@cocurdex/db";
import {
  type AgentRoleRecord,
  type RunRecord,
  runFailureKind,
  type SessionRecord,
} from "@cocurdex/shared";

export const WORK_RETRY_DELAYS_MS = [5_000, 20_000] as const;
export const WORK_RELAY_LIMIT = 2;

export interface WorkRecoveryDeps {
  /** Whether the turn called any tool, so repeating it could do something twice. */
  acted(sessionId: string, runId: string): Promise<boolean>;
  listRoles(): Promise<AgentRoleRecord[]>;
  /** The agents the user lets this assistant switch to when one runs out. */
  relayRoles(personaId: string): readonly string[];
  rows(personaId: string): DelegationRow[];
  getSession(sessionId: string): Promise<SessionRecord | null>;
  retryDelaysMs?: readonly number[];
}

export type Recovery =
  | { kind: "retry"; delayMs: number }
  | { kind: "relay"; role: AgentRoleRecord };

function sameSupply(
  role: Pick<AgentRoleRecord, "agentId" | "providerId">,
  session: Pick<SessionRecord, "agentType" | "providerSnapshot">,
) {
  return (
    role.agentId === session.agentType &&
    (role.providerId ?? null) === (session.providerSnapshot?.providerId ?? null)
  );
}

/** Decides what the daemon can do about a failed turn before it bothers the assistant. */
export class WorkRecovery {
  private readonly retries = new Map<string, number>();

  constructor(private readonly deps: WorkRecoveryDeps) {}

  async plan(
    row: DelegationRow,
    session: SessionRecord,
    run: RunRecord,
  ): Promise<Recovery | null> {
    if (run.status === "completed") this.retries.delete(session.id);
    if (run.status !== "failed" || row.remote || row.teamTemplateId) {
      return null;
    }
    const kind = runFailureKind(run.error);
    if (kind === "transient") {
      const delays = this.deps.retryDelaysMs ?? WORK_RETRY_DELAYS_MS;
      const made = this.retries.get(session.id) ?? 0;
      const delayMs = delays[made];
      if (delayMs === undefined) return null;
      if (await this.deps.acted(session.id, run.id)) return null;
      this.retries.set(session.id, made + 1);
      return { kind: "retry", delayMs };
    }
    if (kind !== "quota" || row.agentPinned) return null;
    const role = await this.nextRole(row, session);
    return role ? { kind: "relay", role } : null;
  }

  /** Another session already goes on with this one's work. */
  relayed(row: DelegationRow) {
    return this.deps
      .rows(row.personaId)
      .some((other) => other.relayOf === row.workSessionId);
  }

  private async nextRole(row: DelegationRow, session: SessionRecord) {
    const allowed = this.deps.relayRoles(row.personaId);
    if (allowed.length === 0) return null;
    const rows = new Map(
      this.deps.rows(row.personaId).map((item) => [item.workSessionId, item]),
    );
    const exhausted = [session];
    let previous = row.relayOf ?? null;
    while (previous) {
      if (exhausted.length > WORK_RELAY_LIMIT) return null;
      const earlier = await this.deps.getSession(previous);
      exhausted.push(earlier ?? session);
      previous = rows.get(previous)?.relayOf ?? null;
    }
    if (exhausted.length > WORK_RELAY_LIMIT) return null;
    const roles = await this.deps.listRoles();
    // The order is the user's preference.
    const candidates = allowed
      .map((id) => roles.find((role) => role.id === id))
      .filter((role) => role !== undefined);
    return (
      candidates.find(
        (role) =>
          !exhausted.some(
            (used) => role.id === used.agentRoleId || sameSupply(role, used),
          ),
      ) ?? null
    );
  }
}
