import type { RemoteWorkSnapshot } from "@cocurdex/shared";

export interface DelegationRow {
  workSessionId: string;
  personaId: string;
  requesterSessionId: string;
  teamTemplateId: string | null;
  createdAt: string;
  remote: RemoteWorkSnapshot | null;
  nextStep?: string | null;
  goalIssueId?: string | null;
  /** The session whose agent ran out of quota and left this work to another. */
  relayOf?: string | null;
  agentPinned?: boolean;
}

export interface DelegationRepository {
  insert(row: DelegationRow): void;
  get(workSessionId: string): DelegationRow | null;
  listByPersona(personaId: string, limit: number): DelegationRow[];
  /** Newest first. */
  listByGoal(issueId: string): DelegationRow[];
  setNextStep(workSessionId: string, nextStep: string | null): void;
  list(): DelegationRow[];
  listRemote(): DelegationRow[];
  deleteByRemoteHost(hostId: string): void;
  delete(workSessionId: string): void;
  deleteByPersona(personaId: string): void;
}
