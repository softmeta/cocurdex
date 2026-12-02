import { isChatCapableModel, isChatSupportedApi } from "@cocurdex/shared";
import { useAtomValue } from "jotai";
import { useTranslation } from "react-i18next";
import { providerModelsAtom } from "@/features/sessions";
import { ProviderSettingsPanel } from "@/features/settings/providers";
import {
  OnboardingFooter,
  OnboardingStepFrame,
} from "../onboarding-step-frame";

export function useHasChatModel() {
  return useAtomValue(providerModelsAtom).some(
    (model) =>
      model.enabled &&
      isChatSupportedApi(model.api) &&
      isChatCapableModel(model.capabilities),
  );
}

export function ProvidersStep({
  onBack,
  onNext,
}: {
  onBack(): void;
  onNext(): void;
}) {
  const { t } = useTranslation("onboarding");
  const hasChatModel = useHasChatModel();
  return (
    <OnboardingStepFrame
      description={t("providers.description")}
      footer={
        <OnboardingFooter
          hint={hasChatModel ? null : t("providers.noModelHint")}
          nextLabel={hasChatModel ? undefined : t("action.later")}
          onBack={onBack}
          onNext={onNext}
        />
      }
      title={t("providers.title")}
    >
      <ProviderSettingsPanel />
    </OnboardingStepFrame>
  );
}
