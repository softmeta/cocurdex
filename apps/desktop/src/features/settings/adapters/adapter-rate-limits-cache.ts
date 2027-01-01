import type { AgentId, AgentRateLimitsReadResult } from "@windilo/shared";
import { atom } from "jotai";

export const adapterRateLimitsCacheAtom = atom<
  Partial<Record<AgentId, AgentRateLimitsReadResult>>
>({});
