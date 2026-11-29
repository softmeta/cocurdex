import type { MemoryStatus } from "@cocurdex/shared";
import { useTranslation } from "react-i18next";

export const MEMORY_PROVIDER_NONE = "none";

/** External library choices, the recommended one first. */
export function useMemoryProviderOptions(status: MemoryStatus | undefined) {
  const { t } = useTranslation("memory");
  const rsrsUnsupported = status?.supported === false;
  return [
    {
      value: "ai-memory",
      label: "ai-memory",
      description: t("settings.provider.aiMemory"),
    },
    {
      value: "rsrs",
      label: "rsrs",
      description: rsrsUnsupported
        ? t("settings.rsrs.unsupported")
        : t("settings.provider.rsrs"),
      disabled: rsrsUnsupported,
    },
    { value: MEMORY_PROVIDER_NONE, label: t("settings.provider.none") },
  ];
}
