/** How much of an agent's work a transcript shows: final answers only, work folded into summaries, or every step. */
export const activityDisplayModes = [
  "hidden",
  "condensed",
  "expanded",
] as const;
export type ActivityDisplayMode = (typeof activityDisplayModes)[number];

export const DEFAULT_ACTIVITY_DISPLAY: ActivityDisplayMode = "condensed";

export function normalizeActivityDisplay(value: unknown): ActivityDisplayMode {
  return (
    activityDisplayModes.find((mode) => mode === value) ??
    DEFAULT_ACTIVITY_DISPLAY
  );
}
