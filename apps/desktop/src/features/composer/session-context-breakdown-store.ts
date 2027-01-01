import type { AgentContextBreakdownRecord, AgentEvent } from "@windilo/shared";
import { atom } from "jotai";

export const sessionContextBreakdownAtom = atom<
  Record<string, AgentContextBreakdownRecord>
>({});

export const applyContextBreakdownEventAtom = atom(
  null,
  (get, set, event: AgentEvent) => {
    if (event.type !== "context_breakdown.updated") {
      return;
    }

    set(sessionContextBreakdownAtom, {
      ...get(sessionContextBreakdownAtom),
      [event.sessionId]: event.breakdown,
    });
  },
);
