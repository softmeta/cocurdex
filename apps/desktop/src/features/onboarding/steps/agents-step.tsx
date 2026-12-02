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
    <AdapterSettingsPanel
      frame={({ actions, content }) => (
        <OnboardingStepFrame
          actions={actions}
          description={t("agents.description")}
          footer={<OnboardingFooter onBack={onBack} onNext={onNext} />}
          title={t("agents.title")}
        >
          <div className="flex flex-col gap-4">{content}</div>
        </OnboardingStepFrame>
      )}
    />
  );
}
