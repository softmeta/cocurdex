import type { MessageRecord } from "@cocurdex/shared";
import type { TimelineSeqRange } from "./timeline-repository";

export interface MessageRepository {
  list(): Promise<MessageRecord[]>;
  listBySessionId(sessionId: string): Promise<MessageRecord[]>;
  listChangedSince(
    sessionId: string,
    changeSeq: number,
  ): Promise<MessageRecord[]>;
  listBySessionIdInSeqRange(
    sessionId: string,
    range: TimelineSeqRange,
  ): Promise<MessageRecord[]>;
  getById(messageId: string): Promise<MessageRecord | null>;
  latestReplyBySessionId(sessionId: string): Promise<MessageRecord | null>;
  latestDirectUserMessageAt(sessionId: string): Promise<string | null>;
  append(message: MessageRecord): Promise<number | null>;
  moveToEnd(messageId: string, sessionId: string): Promise<number | null>;
  assignRun(messageId: string, runId: string): Promise<void>;
  update(message: MessageRecord): Promise<void>;
  delete(messageId: string): Promise<void>;
}
