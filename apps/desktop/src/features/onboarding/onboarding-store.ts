import {
  applyOnboardingUpdate,
  DEFAULT_ONBOARDING_STATE,
  type OnboardingState,
  type OnboardingUpdateInput,
} from "@cocurdex/shared";
import useSWR, { mutate } from "swr";
import { desktopApi } from "@/lib";

const ONBOARDING_KEY = "onboarding";

export function useOnboardingState(): OnboardingState | undefined {
  const { data, error } = useSWR(
    ONBOARDING_KEY,
    () => desktopApi.getOnboarding(),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );
  if (data) return data;
  return error ? DEFAULT_ONBOARDING_STATE : undefined;
}

export async function updateOnboarding(input: OnboardingUpdateInput) {
  await mutate<OnboardingState>(
    ONBOARDING_KEY,
    (current) =>
      applyOnboardingUpdate(
        current ?? DEFAULT_ONBOARDING_STATE,
        input,
        new Date().toISOString(),
      ),
    { revalidate: false },
  );
  const saved = await desktopApi.updateOnboarding(input);
  await mutate(ONBOARDING_KEY, saved, { revalidate: false });
  return saved;
}

export function reopenOnboarding() {
  return updateOnboarding({ step: "welcome", completed: false }).catch(
    () => undefined,
  );
}
