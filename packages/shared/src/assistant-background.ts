import type { MessageOrigin } from "./contracts";

/** What the background thread decided about the events it was given. */
export interface BackgroundReport {
  /** What the user reads in the home thread; null when nothing is worth telling. */
  message: string | null;
}

export interface AssistantEvent {
  id: string;
  personaId: string;
  /** Handled at once instead of being gathered with what else arrives. */
  urgent: boolean;
  content: string;
  /** What the event looks like when the home thread handles it instead. */
  origin: MessageOrigin | null;
  goalIssueId: string | null;
  createdAt: string;
}

/** Events the background thread handles in one turn; its id is that turn's message id. */
export interface AssistantBatch {
  id: string;
  personaId: string;
  sessionId: string | null;
  attempts: number;
  retryAt: string | null;
  report: BackgroundReport | null;
  createdAt: string;
}
