import type { PersonalAgentRecord } from "@cocurdex/shared";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button, Text } from "@/components/ui";
import { personalApi, revalidatePersonalAgents } from "@/features/personal";

/** Shown once to assistants from before approval levels existed; they stay as they are until asked. */
export function AutonomyNotice({ persona }: { persona: PersonalAgentRecord }) {
  const { t } = useTranslation("personal");
  if (persona.autonomy !== "legacy" || persona.autonomyNoticeAt) return null;
  const choose = async (
    change: { autonomy: "balanced" } | { autonomyNoticeSeen: true },
  ) => {
    try {
      await personalApi.update({ id: persona.id, ...change });
      await revalidatePersonalAgents();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };
  return (
    <section
      aria-label={t("autonomy.noticeTitle")}
      className="flex flex-col gap-2 rounded-card bg-settings-surface px-4 py-3"
    >
      <Text weight="medium">{t("autonomy.noticeTitle")}</Text>
      <Text size="meta" tone="muted">
        {t("autonomy.noticeText")}
      </Text>
      <div className="flex flex-wrap justify-end gap-1.5">
        <Button
          onClick={() => void choose({ autonomyNoticeSeen: true })}
          size="sm"
          variant="ghost"
        >
          {t("autonomy.noticeKeep")}
        </Button>
        <Button onClick={() => void choose({ autonomy: "balanced" })} size="sm">
          {t("autonomy.noticeTurnOn")}
        </Button>
      </div>
    </section>
  );
}
