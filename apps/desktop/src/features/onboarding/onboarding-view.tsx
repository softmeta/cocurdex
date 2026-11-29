import { ONBOARDING_STEPS, type OnboardingStep } from "@cocurdex/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CocurdexMark } from "@/components/cocurdex-mark";
import { Button, Text } from "@/components/ui";
import { cn } from "@/lib";
import type { OnboardingDestination } from "./onboarding-destinations";
import type { OnboardingPreferences } from "./onboarding-preferences";
import { updateOnboarding } from "./onboarding-store";
import { AssistantStep } from "./steps/assistant-step";
import { MemoryStep } from "./steps/memory-step";
import { ProvidersStep } from "./steps/providers-step";
import { StartStep } from "./steps/start-step";
import { WelcomeStep } from "./steps/welcome-step";
import { WorkspaceStep } from "./steps/workspace-step";

export interface OnboardingViewProps {
  titlebarHeight: number;
  initialStep: OnboardingStep;
  memoryChosen: boolean;
  preferences: OnboardingPreferences;
  onOpenWorkspace(): void;
  onFinish(destination: OnboardingDestination): void;
}

function OnboardingProgress({
  step,
  onSelect,
}: {
  step: OnboardingStep;
  onSelect(step: OnboardingStep): void;
}) {
  const { t } = useTranslation("onboarding");
  const current = ONBOARDING_STEPS.indexOf(step);
  return (
    <ol aria-label={t("progress.label")} className="flex items-center gap-1">
      {ONBOARDING_STEPS.map((item, index) => (
        <li key={item}>
          <button
            aria-current={index === current ? "step" : undefined}
            className="group flex items-center gap-1.5 rounded-control px-1.5 py-1 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring dark:hover:bg-muted/50"
            onClick={() => {
              if (index !== current) onSelect(item);
            }}
            type="button"
          >
            <span
              aria-hidden="true"
              className={cn(
                "flex size-4 items-center justify-center rounded-full bg-foreground/10 text-2xs leading-none font-medium text-muted-foreground tabular-nums",
                index <= current && "bg-primary text-primary-foreground",
              )}
            >
              {index + 1}
            </span>
            <Text
              className={cn(index !== current && "group-hover:text-foreground")}
              size="meta"
              tone={index === current ? "default" : "muted"}
              weight={index === current ? "medium" : "normal"}
            >
              {t(`progress.steps.${item}`)}
            </Text>
          </button>
        </li>
      ))}
    </ol>
  );
}

export function OnboardingView({
  titlebarHeight,
  initialStep,
  memoryChosen: initialMemoryChosen,
  preferences,
  onOpenWorkspace,
  onFinish,
}: OnboardingViewProps) {
  const { t } = useTranslation("onboarding");
  const [step, setStep] = useState<OnboardingStep>(initialStep);
  const [memoryChosen, setMemoryChosen] = useState(initialMemoryChosen);
  const index = ONBOARDING_STEPS.indexOf(step);

  const goTo = (next: OnboardingStep, chosen?: { memory: true }) => {
    setStep(next);
    void updateOnboarding({
      step: next,
      memoryChosen: chosen?.memory,
    }).catch(() => undefined);
  };
  const next = () => {
    const following = ONBOARDING_STEPS[index + 1];
    if (following) goTo(following);
  };
  const nextFromMemory = (chose: boolean) => {
    const following = ONBOARDING_STEPS[index + 1];
    if (!following) return;
    if (chose) setMemoryChosen(true);
    goTo(following, chose ? { memory: true } : undefined);
  };
  const back = () => {
    const previous = ONBOARDING_STEPS[index - 1];
    if (previous) goTo(previous);
  };
  const finish = (destination: OnboardingDestination) => {
    onFinish(destination);
    void updateOnboarding({ completed: true }).catch(() => undefined);
  };

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-app text-app-foreground">
      <div className="app-drag shrink-0" style={{ height: titlebarHeight }} />
      <header className="shrink-0">
        <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-4 px-8 pb-6">
          <div className="flex items-center gap-4">
            <CocurdexMark className="size-6" interactive />
            <OnboardingProgress onSelect={goTo} step={step} />
          </div>
          <Button
            onClick={() => finish("personal")}
            size="xs"
            type="button"
            variant="ghost"
          >
            {t("action.skip")}
          </Button>
        </div>
      </header>
      {step === "welcome" ? (
        <WelcomeStep onNext={next} preferences={preferences} />
      ) : null}
      {step === "providers" ? (
        <ProvidersStep onBack={back} onNext={next} />
      ) : null}
      {step === "assistant" ? (
        <AssistantStep onBack={back} onNext={next} />
      ) : null}
      {step === "memory" ? (
        <MemoryStep
          onBack={back}
          onNext={nextFromMemory}
          recommend={!memoryChosen}
        />
      ) : null}
      {step === "workspace" ? (
        <WorkspaceStep
          onBack={back}
          onNext={next}
          onOpenWorkspace={onOpenWorkspace}
        />
      ) : null}
      {step === "start" ? <StartStep onBack={back} onFinish={finish} /> : null}
    </div>
  );
}
