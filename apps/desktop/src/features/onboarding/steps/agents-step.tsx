import { useTranslation } from "react-i18next";
import { AdapterSettingsPanel } from "@/features/settings/adapters";
import {
  OnboardingFooter,
  OnboardingStepFrame,
} from "../onboarding-step-frame";

export function AgentsStep({
  onBack,
  onNext,
}: {
  onBack(): void;
  onNext(): void;
}) {
  const { t } = useTranslation("onboarding");
  return (
    <OnboardingStepFrame
      description={t("agents.description")}
      footer={<OnboardingFooter onBack={onBack} onNext={onNext} />}
      title={t("agents.title")}
    >
      <AdapterSettingsPanel showDescription={false} />
    </OnboardingStepFrame>
  );
}
