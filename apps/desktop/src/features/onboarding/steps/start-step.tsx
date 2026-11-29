import { useTranslation } from "react-i18next";
import { SettingRow, SettingsGroup } from "@/components/app";
import { Button } from "@/components/ui";
import {
  ONBOARDING_DESTINATION_ICONS,
  ONBOARDING_DESTINATIONS,
  type OnboardingDestination,
} from "../onboarding-destinations";
import {
  OnboardingFooter,
  OnboardingStepFrame,
} from "../onboarding-step-frame";

export function StartStep({
  onBack,
  onFinish,
}: {
  onBack(): void;
  onFinish(destination: OnboardingDestination): void;
}) {
  const { t } = useTranslation("onboarding");
  return (
    <OnboardingStepFrame
      description={t("start.description")}
      footer={
        <OnboardingFooter
          nextLabel={t("start.enter")}
          onBack={onBack}
          onNext={() => onFinish("personal")}
        />
      }
      title={t("start.title")}
    >
      <SettingsGroup title={t("start.featuresTitle")}>
        {ONBOARDING_DESTINATIONS.map((destination) => {
          const Icon = ONBOARDING_DESTINATION_ICONS[destination];
          const title = t(`start.destinations.${destination}.title`);
          return (
            <SettingRow
              description={t(`start.destinations.${destination}.description`)}
              key={destination}
              title={title}
            >
              <Button
                aria-label={t("start.open", { name: title })}
                onClick={() => onFinish(destination)}
                size="sm"
                type="button"
                variant="outline"
              >
                <Icon className="size-3.5" />
                {t("start.go")}
              </Button>
            </SettingRow>
          );
        })}
      </SettingsGroup>
    </OnboardingStepFrame>
  );
}
