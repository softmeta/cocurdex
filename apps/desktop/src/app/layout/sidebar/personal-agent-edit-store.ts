import type { PersonalAgentDraft } from "@windilo/shared";
import { atom } from "jotai";

export const personalAgentEditIdAtom = atom<string | null>(null);

export const personalAgentDraftAtom = atom<PersonalAgentDraft | null>(null);
