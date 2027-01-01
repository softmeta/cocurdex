import {
  assistantGoalStatus,
  delegatedWorkStatus,
} from "@cocurdex/client-runtime";
import type {
  AssistantGoalRecord,
  DelegatedWorkRecord,
  RunFailureKind,
} from "@cocurdex/shared";
import { useTranslation } from "react-i18next";

function useFailureLabel() {
  const { t } = useTranslation("personal");
  return (kind: RunFailureKind | null | undefined) => {
    switch (kind) {
      case "quota":
        return t("overview.failure.quota");
      case "credential":
        return t("overview.failure.credential");
      case "transient":
        return t("overview.failure.transient");
      case "permission":
        return t("overview.failure.permission");
      default:
        return t("overview.failed");
    }
  };
}

export function useWorkStatusLabel() {
  const { t, i18n } = useTranslation("personal");
  const failure = useFailureLabel();
  return (item: DelegatedWorkRecord) => {
    const host = item.host?.name ?? "";
    switch (delegatedWorkStatus(item)) {
      case "hostOffline":
        return t("overview.hostOffline", { host });
      case "waitingOnHost":
        return t("overview.waitingOnHost", { host });
      case "waitingForYou":
        return t("overview.waitingForYou");
      case "queued":
        return t("overview.queued");
      case "stalled":
        return t("overview.stalled", {
          time: new Intl.DateTimeFormat(i18n.language, {
            timeStyle: "short",
          }).format(new Date(item.stalledSince ?? item.updatedAt)),
        });
      case "running":
        return t("overview.running");
      case "idle":
        return t("overview.idle");
      case "completed":
        return t("overview.completed");
      case "failed":
        return failure(item.failure);
      case "cancelled":
        return t("overview.cancelled");
      case "interrupted":
        return t("overview.interrupted");
      case "archived":
        return t("overview.archived");
    }
  };
}

export function useGoalStatusLabel() {
  const { t } = useTranslation("personal");
  const workLabel = useWorkStatusLabel();
  const holdLabel = (goal: AssistantGoalRecord) => {
    const detail = goal.hold?.detail ?? "";
    switch (goal.hold?.reason) {
      case "paused":
        return t("goal.hold.paused");
      case "blocked":
        return t("goal.hold.blocked", { issue: detail });
      case "no-workspace":
        return t("goal.hold.noWorkspace");
      case "host-offline":
        return t("goal.hold.hostOffline");
      case "start-failed":
        return t("goal.hold.startFailed", { reason: detail });
      default:
        return t("goal.hold.noSlot");
    }
  };
  return (goal: AssistantGoalRecord) => {
    switch (goal.phase) {
      case "queued":
        return holdLabel(goal);
      case "review":
        return t("goal.inReview");
      case "done":
        return t("goal.done");
      case "dropped":
        return t("goal.dropped");
    }
    const status = assistantGoalStatus(goal);
    switch (status.kind) {
      case "work":
        return workLabel(status.work);
      case "waitingForYou":
        return t("overview.waitingForYou");
      case "waitingForEvent":
        return goal.waitingFor
          ? t("goal.waitingFor", { what: goal.waitingFor })
          : t("goal.waiting");
      case "inProgress":
        return t("goal.inProgress");
    }
  };
}
