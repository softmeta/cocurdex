import { isUnknownDaemonMethodError } from "@cocurdex/rpc";
import {
  applyOnboardingUpdate,
  DEFAULT_ONBOARDING_STATE,
  type OnboardingState,
  type OnboardingUpdateInput,
} from "@cocurdex/shared";
import useSWR, { mutate } from "swr";
import { desktopApi } from "@/lib";

const ONBOARDING_KEY = "onboarding";
const LEGACY_DISMISSED_KEY = "cocurdex.onboarding-hidden";

export interface OnboardingAccess {
  state: OnboardingState;
  /** False when this client may not read or change the host's setup. */
  available: boolean;
}

const FALLBACK: OnboardingAccess = {
  state: DEFAULT_ONBOARDING_STATE,
  available: true,
};
const UNAVAILABLE: OnboardingAccess = { ...FALLBACK, available: false };

async function migrateLegacyDismissal(state: OnboardingState) {
  if (state.step !== null || state.completedAt !== null) return state;
  if (localStorage.getItem(LEGACY_DISMISSED_KEY) !== "true") return state;
  const saved = await desktopApi.updateOnboarding({ completed: true });
  localStorage.removeItem(LEGACY_DISMISSED_KEY);
  return saved;
}

async function loadOnboarding(): Promise<OnboardingAccess> {
  try {
    const state = await desktopApi.getOnboarding();
    return { state: await migrateLegacyDismissal(state), available: true };
  } catch (error) {
    if (isUnknownDaemonMethodError(error)) return FALLBACK;
    if (isScopeDenied(error)) return UNAVAILABLE;
    throw error;
  }
}

function isScopeDenied(error: unknown) {
  return (
    error instanceof Error && (error as { code?: unknown }).code === "FORBIDDEN"
  );
}

export function useOnboardingAccess(): OnboardingAccess | undefined {
  const { data, error } = useSWR(ONBOARDING_KEY, loadOnboarding, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  if (data) return data;
  return error ? FALLBACK : undefined;
}

export async function updateOnboarding(input: OnboardingUpdateInput) {
  await mutate<OnboardingAccess>(
    ONBOARDING_KEY,
    (current) => ({
      available: current?.available ?? true,
      state: applyOnboardingUpdate(
        current?.state ?? DEFAULT_ONBOARDING_STATE,
        input,
        new Date().toISOString(),
      ),
    }),
    { revalidate: false },
  );
  const saved = await desktopApi.updateOnboarding(input);
  await mutate<OnboardingAccess>(
    ONBOARDING_KEY,
    { state: saved, available: true },
    { revalidate: false },
  );
  return saved;
}

/** Reopens setup; an older daemon without onboarding keeps it for this session. */
export async function reopenOnboarding() {
  try {
    await updateOnboarding({ step: "welcome", completed: false });
  } catch (error) {
    if (!isUnknownDaemonMethodError(error)) throw error;
  }
}
