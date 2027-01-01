import type { AssistantGoalRecord } from "@cocurdex/shared";
import { toast } from "sonner";
import { mutate } from "swr";
import { requestDaemon } from "@/lib";

/** Runs one of the user's decisions on a goal and shows the list as it is afterwards. */
export async function changeGoal(
  goal: AssistantGoalRecord,
  change:
    | { kind: "accept" }
    | { kind: "reopen"; feedback: string }
    | { kind: "snooze"; until: string }
    | { kind: "drop" },
) {
  const target = { goal: goal.issueId };
  try {
    if (change.kind === "accept") {
      await requestDaemon("personalAgent.goal.accept", target);
    } else if (change.kind === "reopen") {
      await requestDaemon("personalAgent.goal.reopen", {
        ...target,
        feedback: change.feedback,
      });
    } else if (change.kind === "snooze") {
      await requestDaemon("personalAgent.goal.snooze", {
        ...target,
        until: change.until,
      });
    } else {
      await requestDaemon("personalAgent.goal.drop", target);
    }
    return true;
  } catch (error) {
    toast.error(error instanceof Error ? error.message : String(error));
    return false;
  } finally {
    await mutate(["personalAgent.goal.list", goal.personaId]);
  }
}
