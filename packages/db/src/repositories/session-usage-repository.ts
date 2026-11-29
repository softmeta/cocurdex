import type { AgentUsageRecord } from "@cocurdex/shared";

export interface SessionUsageRepository {
  list(): Promise<Record<string, AgentUsageRecord>>;
  listChangedSince(changeSeq: number): Record<string, AgentUsageRecord>;
  add(
    sessionId: string,
    usage: AgentUsageRecord,
    updatedAt: string,
  ): Promise<void>;
}
