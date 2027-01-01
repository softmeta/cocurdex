import { useTranslation } from "react-i18next";
import { Text } from "@/components/ui";
import { useAssistantMetrics } from "@/features/personal";

export function AssistantMetrics({ personaId }: { personaId: string }) {
  const { t, i18n } = useTranslation("personal");
  const { data: report } = useAssistantMetrics(personaId);
  if (!report) return null;
  const number = new Intl.NumberFormat(i18n.language, {
    maximumFractionDigits: 1,
  });
  const percent = new Intl.NumberFormat(i18n.language, { style: "percent" });
  const perGoal = (value: number | null) =>
    value === null ? "–" : number.format(value);
  const facts = [
    [t("metrics.goalsDone"), number.format(report.totals.goalsDone)],
    [
      t("metrics.unaided"),
      report.unaidedShare === null ? "–" : percent.format(report.unaidedShare),
    ],
    [t("metrics.questions"), perGoal(report.questionsPerGoal)],
    [t("metrics.notifications"), perGoal(report.notificationsPerGoal)],
    [t("metrics.turns"), perGoal(report.assistantTurnsPerGoal)],
    [t("metrics.reopened"), number.format(report.totals.goalsReopened)],
  ];
  return (
    <>
      <dl className="flex flex-col px-2.5 py-1">
        {facts.map(([label, value]) => (
          <div className="flex justify-between gap-3 py-1" key={label}>
            <dt className="text-body">{label}</dt>
            <dd className="text-body tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <Text className="px-2.5 pb-2" size="meta" tone="muted">
        {t("metrics.local")}
      </Text>
    </>
  );
}
