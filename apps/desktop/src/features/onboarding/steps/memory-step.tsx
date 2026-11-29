import {
  isMemoryProviderId,
  type MemoryProviderId,
  withMemoryProvider,
} from "@cocurdex/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { AppSelect, SettingRow, SettingsGroup } from "@/components/app";
import { Switch } from "@/components/ui";
import {
  MEMORY_PROVIDER_NONE,
  revalidateMemory,
  useMemoryProviderOptions,
  useMemorySettings,
  useMemoryStatus,
} from "@/features/memory";
import { desktopApi } from "@/lib";
import {
  OnboardingFooter,
  OnboardingStepFrame,
} from "../onboarding-step-frame";

const RECOMMENDED_PROVIDER: MemoryProviderId = "ai-memory";

export function MemoryStep({
  recommend,
  onBack,
  onNext,
}: {
  /** Suggest a library only until the user has picked one in setup. */
  recommend: boolean;
  onBack(): void;
  /** `chose` is true when the library picker was in effect. */
  onNext(chose: boolean): void;
}) {
  const { t } = useTranslation(["onboarding", "memory"]);
  const { data: settings } = useMemorySettings();
  const { data: status } = useMemoryStatus();
  const options = useMemoryProviderOptions(status);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [choice, setChoice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const currentEnabled = enabled ?? settings.enabled;
  const currentChoice =
    choice ??
    settings.provider ??
    (recommend ? RECOMMENDED_PROVIDER : MEMORY_PROVIDER_NONE);
  const selected = options.find((option) => option.value === currentChoice);

  const save = async () => {
    const provider = isMemoryProviderId(currentChoice) ? currentChoice : null;
    const next = withMemoryProvider(
      { ...settings, enabled: currentEnabled },
      currentEnabled ? provider : settings.provider,
    );
    if (
      next.enabled === settings.enabled &&
      next.provider === settings.provider
    ) {
      onNext(currentEnabled);
      return;
    }
    setSaving(true);
    try {
      await desktopApi.setMemorySettings(next);
      void revalidateMemory().catch(() => undefined);
      onNext(currentEnabled);
    } catch (error) {
      toast.error(t("memory.saveFailed"), {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <OnboardingStepFrame
      description={t("memory.description")}
      footer={
        <OnboardingFooter
          busy={saving}
          hint={
            currentEnabled && currentChoice !== MEMORY_PROVIDER_NONE
              ? t("memory.preparesInBackground")
              : null
          }
          onBack={onBack}
          onNext={() => void save()}
        />
      }
      title={t("memory.title")}
    >
      <SettingsGroup>
        <SettingRow
          description={t("memory.enable.description")}
          title={t("memory.enable.title")}
        >
          <Switch
            aria-label={t("memory.enable.title")}
            checked={currentEnabled}
            onCheckedChange={setEnabled}
          />
        </SettingRow>
        <SettingRow
          description={t("memory.library.description")}
          title={t("memory:settings.provider.title")}
        >
          <AppSelect
            align="end"
            appearance="outline"
            disabled={!currentEnabled}
            options={options}
            triggerAriaLabel={t("memory:settings.provider.title")}
            triggerLabel={selected?.label}
            value={currentChoice}
            onValueChange={setChoice}
          />
        </SettingRow>
      </SettingsGroup>
    </OnboardingStepFrame>
  );
}
