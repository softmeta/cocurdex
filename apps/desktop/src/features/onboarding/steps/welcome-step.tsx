import { useTranslation } from "react-i18next";
import { SettingRow, SettingsGroup } from "@/components/app";
import {
  LanguagePicker,
  ThemeModeToggle,
} from "@/features/settings/preferences";
import type { OnboardingPreferences } from "../onboarding-preferences";
import {
  OnboardingFooter,
  OnboardingStepFrame,
} from "../onboarding-step-frame";

const HIGHLIGHTS = ["assistant", "agents", "workspace"] as const;

export function WelcomeStep({
  onNext,
  preferences,
}: {
  onNext(): void;
  preferences: OnboardingPreferences;
}) {
  const { t } = useTranslation(["onboarding", "settings"]);
  return (
    <OnboardingStepFrame
      description={t("welcome.description")}
      footer={
        <OnboardingFooter nextLabel={t("welcome.start")} onNext={onNext} />
      }
      title={t("welcome.title")}
    >
      <SettingsGroup title={t("welcome.highlightsTitle")}>
        {HIGHLIGHTS.map((key) => (
          <SettingRow
            description={t(`welcome.highlights.${key}.description`)}
            key={key}
            title={t(`welcome.highlights.${key}.title`)}
          />
        ))}
      </SettingsGroup>
      <SettingsGroup title={t("welcome.preferencesTitle")}>
        <SettingRow title={t("settings:language.title")}>
          <LanguagePicker
            onChange={preferences.onLanguageModeChange}
            value={preferences.languageMode}
          />
        </SettingRow>
        <SettingRow title={t("settings:appearance.theme.title")}>
          <ThemeModeToggle
            onChange={preferences.onThemeModeChange}
            value={preferences.themeMode}
          />
        </SettingRow>
      </SettingsGroup>
    </OnboardingStepFrame>
  );
}
