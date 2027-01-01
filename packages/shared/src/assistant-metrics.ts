/** Counted on this computer only, to see whether an assistant takes work off the user. */
export const ASSISTANT_METRICS = [
  "goalsDone",
  /** Done without the user taking over one of its sessions. */
  "goalsUnaided",
  "goalsReopened",
  "workSessions",
  "notifications",
  "questions",
  "waitsExpired",
  "homeTurns",
  "backgroundTurns",
  "relays",
  "firstOutputMs",
  "firstOutputs",
  "compactionMs",
  "compactions",
  /** The largest seen that day, not a sum. */
  "contextTokensPeak",
] as const;

export type AssistantMetric = (typeof ASSISTANT_METRICS)[number];

export interface AssistantMetricsReport {
  personaId: string;
  since: string;
  totals: Record<AssistantMetric, number>;
  /** Null without the goals, turns, or compactions it is a share of. */
  unaidedShare: number | null;
  questionsPerGoal: number | null;
  notificationsPerGoal: number | null;
  assistantTurnsPerGoal: number | null;
  averageFirstOutputMs: number | null;
  averageCompactionMs: number | null;
}

function share(part: number, whole: number) {
  return whole > 0 ? part / whole : null;
}

export function assistantMetricsReport(
  personaId: string,
  since: string,
  counts: Partial<Record<AssistantMetric, number>>,
): AssistantMetricsReport {
  const totals = Object.fromEntries(
    ASSISTANT_METRICS.map((metric) => [metric, counts[metric] ?? 0]),
  ) as Record<AssistantMetric, number>;
  return {
    personaId,
    since,
    totals,
    unaidedShare: share(totals.goalsUnaided, totals.goalsDone),
    questionsPerGoal: share(totals.questions, totals.goalsDone),
    notificationsPerGoal: share(totals.notifications, totals.goalsDone),
    assistantTurnsPerGoal: share(
      totals.homeTurns + totals.backgroundTurns,
      totals.goalsDone,
    ),
    averageFirstOutputMs: share(totals.firstOutputMs, totals.firstOutputs),
    averageCompactionMs: share(totals.compactionMs, totals.compactions),
  };
}
