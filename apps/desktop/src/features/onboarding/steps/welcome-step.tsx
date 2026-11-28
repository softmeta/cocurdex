import { useTranslation } from "react-i18next";
import { SettingRow, SettingsGroup } from "@/components/app";
import {
  OnboardingFooter,
  OnboardingStepFrame,
} from "../onboarding-step-frame";

const HIGHLIGHTS = ["agents", "assistant", "workspace"] as const;

export function WelcomeStep({ onNext }: { onNext(): void }) {
  const { t } = useTranslation("onboarding");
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
    </OnboardingStepFrame>
  );
}
