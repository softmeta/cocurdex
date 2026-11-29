/** What the agent cannot do itself and asks a person to do. */
export const AGENT_REQUEST_KINDS = ["sign-in", "setup", "other"] as const;
export type AgentRequestKind = (typeof AGENT_REQUEST_KINDS)[number];

export const AGENT_REQUEST_STATUSES = [
  "open",
  "done",
  "declined",
  "withdrawn",
] as const;
export type AgentRequestStatus = (typeof AGENT_REQUEST_STATUSES)[number];

export type AgentRequestOutcome = "done" | "declined";

export const AGENT_REQUEST_LIMITS = {
  key: 200,
  title: 200,
  detail: 4000,
  note: 2000,
} as const;

/**
 * A request an agent filed without waiting for it: a person completes or declines it from the
 * inbox, and the outcome arrives in the asking session once. One open request per session and key.
 */
export interface AgentRequestRecord {
  id: string;
  sessionId: string;
  kind: AgentRequestKind;
  key: string;
  title: string;
  detail: string;
  status: AgentRequestStatus;
  note: string | null;
  createdAt: string;
  resolvedAt: string | null;
  notifiedAt: string | null;
}

export interface CreateAgentRequestPayload {
  sessionId: string;
  kind: AgentRequestKind;
  key: string;
  title: string;
  detail: string;
}

export interface ResolveAgentRequestPayload {
  id: string;
  outcome: AgentRequestOutcome;
  note?: string | null;
}

export function agentRequestNoticeMessageId(requestId: string) {
  return `agent-request-${requestId}`;
}
