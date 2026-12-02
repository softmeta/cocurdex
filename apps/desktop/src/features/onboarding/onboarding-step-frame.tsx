import { ArrowLeft, ArrowRight } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button, Spinner, Text } from "@/components/ui";

export function OnboardingStepFrame({
  title,
  description,
  actions,
  children,
  footer,
}: {
  title: string;
  description: string;
  /** Section actions, at the trailing end of the title row. */
  actions?: ReactNode;
  children?: ReactNode;
  footer: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-8 px-8 pt-4 pb-10">
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-4">
              <Text as="h1" size="title" weight="medium">
                {title}
              </Text>
              {actions}
            </div>
            <Text size="body" tone="muted">
              {description}
            </Text>
          </div>
          {children}
        </div>
      </div>
      <div className="shrink-0">
        <div className="mx-auto w-full max-w-4xl px-8 pt-3 pb-8">{footer}</div>
      </div>
    </section>
  );
}

export function OnboardingFooter({
  busy = false,
  hint,
  nextDisabled = false,
  nextLabel,
  onBack,
  onNext,
}: {
  busy?: boolean;
  hint?: string | null;
  nextDisabled?: boolean;
  nextLabel?: string;
  onBack?(): void;
  onNext(): void;
}) {
  const { t } = useTranslation("onboarding");
  return (
    <div className="flex flex-col gap-2">
      {hint ? (
        <Text className="text-end" size="meta" tone="muted">
          {hint}
        </Text>
      ) : null}
      <div className="flex items-center justify-between gap-3">
        {onBack ? (
          <Button onClick={onBack} type="button" variant="ghost">
            <ArrowLeft className="size-4" />
            {t("action.back")}
          </Button>
        ) : (
          <span />
        )}
        <Button disabled={nextDisabled || busy} onClick={onNext} type="button">
          {busy ? <Spinner /> : null}
          {nextLabel ?? t("action.next")}
          {busy ? null : <ArrowRight className="size-4" />}
        </Button>
      </div>
    </div>
  );
}
