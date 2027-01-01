/**
 * What the agent cannot do itself and asks a person to do. A `decision` is theirs to make; an
 * `approval` lets one exact application call go through.
 */
export const AGENT_REQUEST_KINDS = [
  "sign-in",
  "setup",
  "other",
  "decision",
  "approval",
] as const;
export type AgentRequestKind = (typeof AGENT_REQUEST_KINDS)[number];

export const AGENT_REQUEST_STATUSES = [
  "open",
  "done",
  "declined",
  "withdrawn",
  "superseded",
] as const;
export type AgentRequestStatus = (typeof AGENT_REQUEST_STATUSES)[number];

export type AgentRequestOutcome = "done" | "declined";

export const AGENT_REQUEST_LIMITS = {
  key: 200,
  title: 200,
  detail: 4000,
  note: 2000,
  reason: 1000,
  optionLabel: 200,
  optionDetail: 1000,
  minOptions: 2,
  maxOptions: 4,
} as const;

export interface AgentRequestOption {
  id: string;
  label: string;
  detail: string | null;
}

/** The option the user picked, or what they wrote instead. */
export interface AgentRequestAnswer {
  option: string | null;
  text: string | null;
}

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
  /** Empty unless the user picks one; they may always write something else for a decision. */
  options: AgentRequestOption[];
  recommended: string | null;
  /** Why the recommended option. */
  reason: string | null;
  answer: AgentRequestAnswer | null;
  /** The goal this decides something for. */
  goalIssueId: string | null;
  /** When the user is reminded once; nothing is decided for them. */
  expiresAt: string | null;
  remindedAt: string | null;
  supersededBy: string | null;
  /** Filed from the assistant's background thread, where the outcome returns to. */
  background: boolean;
}

export interface CreateAgentRequestPayload {
  sessionId: string;
  kind: AgentRequestKind;
  key: string;
  title: string;
  detail: string;
  options?: { id?: string; label: string; detail?: string | null }[];
  /** The label of the recommended option. */
  recommended?: string | null;
  reason?: string | null;
  goalIssueId?: string | null;
  expiresAt?: string | null;
  background?: boolean;
  /** An open request this one takes the place of; it can no longer be answered. */
  replaces?: string | null;
}

export interface ResolveAgentRequestPayload {
  id: string;
  outcome: AgentRequestOutcome;
  note?: string | null;
  /** Required to complete a request with options. */
  answer?: { option?: string | null; text?: string | null } | null;
}

export function agentRequestAnswerText(
  request: Pick<AgentRequestRecord, "answer" | "options">,
) {
  const { answer } = request;
  if (!answer) return null;
  const option = request.options.find((item) => item.id === answer.option);
  return [option?.label, answer.text].filter(Boolean).join(" · ") || null;
}

export function agentRequestNoticeMessageId(requestId: string) {
  return `agent-request-${requestId}`;
}
