import type { AgentAvailability } from "@windilo/shared";
import { useTranslation } from "react-i18next";

export function useAvailabilityLabels(): Record<AgentAvailability, string> {
  const { t } = useTranslation("sessions");
  return {
    available: t("newSession.availability.available"),
    missing: t("newSession.availability.missing"),
    unsupported: t("newSession.availability.unsupported"),
    error: t("newSession.availability.error"),
  };
}
