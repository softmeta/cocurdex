export const ONBOARDING_STEPS = [
  "welcome",
  "providers",
  "assistant",
  "memory",
  "workspace",
  "start",
] as const;

export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export const ONBOARDING_SETTING_KEY = "onboarding";

/** Where first-run setup stands; shared by every client of one daemon. */
export interface OnboardingState {
  /** The step to show, or null when setup is not under way. */
  step: OnboardingStep | null;
  completedAt: string | null;
  /** The user has picked a memory library in setup, so it is not recommended again. */
  memoryChosen: boolean;
}

export interface OnboardingUpdateInput {
  step?: OnboardingStep | null;
  /** True finishes setup; false reopens it. */
  completed?: boolean;
  memoryChosen?: boolean;
}

export const DEFAULT_ONBOARDING_STATE: OnboardingState = {
  step: null,
  completedAt: null,
  memoryChosen: false,
};

export function isOnboardingStep(value: unknown): value is OnboardingStep {
  return ONBOARDING_STEPS.includes(value as OnboardingStep);
}

export function parseOnboardingState(raw: string | null): OnboardingState {
  if (!raw) return { ...DEFAULT_ONBOARDING_STATE };
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) {
      return { ...DEFAULT_ONBOARDING_STATE };
    }
    const record = value as Record<string, unknown>;
    return {
      step: isOnboardingStep(record.step) ? record.step : null,
      completedAt:
        typeof record.completedAt === "string" ? record.completedAt : null,
      memoryChosen: record.memoryChosen === true,
    };
  } catch {
    return { ...DEFAULT_ONBOARDING_STATE };
  }
}

export function applyOnboardingUpdate(
  state: OnboardingState,
  input: OnboardingUpdateInput,
  now: string,
): OnboardingState {
  const memoryChosen = input.memoryChosen ?? state.memoryChosen;
  if (input.completed === true) {
    return { step: null, completedAt: now, memoryChosen };
  }
  const step = input.step === undefined ? state.step : input.step;
  if (input.completed === false) {
    return {
      step: step ?? ONBOARDING_STEPS[0],
      completedAt: null,
      memoryChosen,
    };
  }
  return { ...state, step, memoryChosen };
}
