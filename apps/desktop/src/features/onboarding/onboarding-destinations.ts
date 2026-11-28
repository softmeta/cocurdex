import {
  AlarmClock,
  Brain,
  Briefcase,
  Contact,
  ListTodo,
  type LucideIcon,
  MessageCircle,
  NotebookPen,
  Presentation,
} from "lucide-react";

export const ONBOARDING_DESTINATIONS = [
  "personal",
  "workspaces",
  "chat",
  "notes",
  "issues",
  "decks",
  "routines",
  "memory",
] as const;

export type OnboardingDestination = (typeof ONBOARDING_DESTINATIONS)[number];

/** The same icons the app rail shows, so each place is recognizable later. */
export const ONBOARDING_DESTINATION_ICONS: Record<
  OnboardingDestination,
  LucideIcon
> = {
  personal: Contact,
  workspaces: Briefcase,
  chat: MessageCircle,
  notes: NotebookPen,
  issues: ListTodo,
  decks: Presentation,
  routines: AlarmClock,
  memory: Brain,
};
