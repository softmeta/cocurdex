import type { ActivityState } from "@windilo/client-runtime";
import { useState } from "react";
import type { WindiloMarkMotion } from "@/components/windilo-mark";

export function useActivityMotion(activity: ActivityState) {
  const { toolActivityId } = activity;
  const isUsingTools = activity.kind === "usingTools";
  const [cycle, setCycle] = useState({
    toolActivityId,
    working: isUsingTools,
  });

  if (cycle.toolActivityId !== toolActivityId) {
    setCycle({ toolActivityId, working: toolActivityId !== undefined });
  }

  let motion: WindiloMarkMotion = "thinking";
  if (isUsingTools || cycle.working) {
    motion = "working";
  } else if (activity.kind === "responding") {
    motion = "replying";
  }

  function completeWorkingCycle() {
    if (!isUsingTools) {
      setCycle((current) => ({ ...current, working: false }));
    }
  }

  return { completeWorkingCycle, motion };
}
