import { parseOnboardingState } from "@cocurdex/shared";
import { describe, expect, it } from "vitest";

describe("parseOnboardingState", () => {
  it("resumes a guide saved at the retired workspace step at the agents step", () => {
    const state = parseOnboardingState(
      JSON.stringify({
        step: "workspace",
        completedAt: null,
        memoryChosen: true,
      }),
    );
    expect(state).toEqual({
      step: "agents",
      completedAt: null,
      memoryChosen: true,
    });
  });

  it("drops a step no release has known", () => {
    expect(
      parseOnboardingState(JSON.stringify({ step: "toString" })).step,
    ).toBe(null);
  });
});
