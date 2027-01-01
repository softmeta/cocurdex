import type {
  AgentRequestAnswer,
  AgentRequestRecord,
  AgentRequestStatus,
} from "@cocurdex/shared";

export interface AgentRequestRepository {
  getById(id: string): AgentRequestRecord | null;
  findOpen(sessionId: string, key: string): AgentRequestRecord | null;
  listOpen(): AgentRequestRecord[];
  listBySession(sessionId: string): AgentRequestRecord[];
  /** Resolved requests whose outcome has not reached their session yet. */
  listUnnotified(): AgentRequestRecord[];
  insert(request: AgentRequestRecord): void;
  /** Moves an open request to a final status; false when it was no longer open. */
  close(
    id: string,
    status: Exclude<AgentRequestStatus, "open">,
    note: string | null,
    at: string,
    outcome?: {
      answer?: AgentRequestAnswer | null;
      supersededBy?: string | null;
    },
  ): boolean;
  markReminded(id: string, at: string): void;
  markNotified(id: string, at: string): void;
}
