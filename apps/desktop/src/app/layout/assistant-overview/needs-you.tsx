import type { AssistantNeed } from "@cocurdex/client-runtime";
import type { InboxItem } from "@cocurdex/shared";
import { useAtomValue } from "jotai";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui";
import { AgentRequestItem } from "@/features/agent/agent-requests";
import {
  PermissionCard,
  permissionsBySessionAtom,
} from "@/features/agent/permission";
import {
  findPendingPlanApproval,
  PlanApprovalCard,
  planApprovalsBySessionAtom,
} from "@/features/agent/plan";
import {
  QuestionCard,
  questionsBySessionAtom,
} from "@/features/agent/question";
import { inboxKindLabel } from "@/features/inbox";
import { taskApi } from "@/lib";
import { OverviewRow, OverviewSection } from "./overview-section";

/** What a session waits on, answered here the same way as in the session. */
function usePendingCard(sessionId: string | null): ReactNode {
  const permissions = useAtomValue(permissionsBySessionAtom);
  const questions = useAtomValue(questionsBySessionAtom);
  const plans = useAtomValue(planApprovalsBySessionAtom);
  if (!sessionId) return null;
  const permission = permissions[sessionId]?.find(
    (entry) => entry.status === "pending",
  );
  if (permission) {
    return (
      <PermissionCard
        key={permission.id}
        onResolve={taskApi.resolvePermission}
        permission={permission}
        variant="dock"
      />
    );
  }
  const question = questions[sessionId]?.find(
    (entry) => entry.status === "pending",
  );
  if (question) {
    return (
      <QuestionCard
        key={question.id}
        onAnswer={async (record, answer) => {
          await taskApi.resolveQuestion(record.id, answer);
        }}
        question={question}
        variant="dock"
      />
    );
  }
  const plan = findPendingPlanApproval(plans[sessionId]);
  if (plan) {
    return (
      <PlanApprovalCard
        approval={plan}
        key={plan.id}
        onResolve={async (id, decision) => {
          await taskApi.resolvePlanApproval(id, decision);
        }}
      />
    );
  }
  return null;
}

function InboxNeed({
  item,
  onOpenRoutine,
  onOpenSession,
}: {
  item: InboxItem;
  onOpenRoutine(routineId: string | null): void;
  onOpenSession(sessionId: string): void;
}) {
  const { t } = useTranslation("personal");
  const card = usePendingCard(item.sessionId);
  const open = () =>
    item.sessionId
      ? onOpenSession(item.sessionId)
      : onOpenRoutine(item.routineId);
  if (!card) {
    return (
      <OverviewRow
        detail={inboxKindLabel(t, item.kind)}
        icon={
          <span className="size-1.5 shrink-0 rounded-full bg-chat-status-pending-fg" />
        }
        onClick={open}
        title={item.title}
      />
    );
  }
  return (
    <div className="flex flex-col gap-1 py-1.5">
      <div className="flex items-center justify-between gap-2 ps-2.5">
        <span className="min-w-0 truncate text-body">{item.title}</span>
        <Button onClick={open} size="sm" variant="ghost">
          {t("overview.viewDetails")}
        </Button>
      </div>
      {card}
    </div>
  );
}

export function NeedsYou({
  needs,
  onOpenRoutine,
  onOpenSession,
}: {
  needs: readonly AssistantNeed[];
  onOpenRoutine(routineId: string | null): void;
  onOpenSession(sessionId: string): void;
}) {
  const { t } = useTranslation("personal");
  if (needs.length === 0) return null;
  return (
    <OverviewSection title={t("overview.needsYou")}>
      {needs.map((need) =>
        need.kind === "request" ? (
          <div className="px-2.5 py-2.5" key={need.id}>
            <AgentRequestItem request={need.request} />
          </div>
        ) : (
          <InboxNeed
            item={need.item}
            key={need.id}
            onOpenRoutine={onOpenRoutine}
            onOpenSession={onOpenSession}
          />
        ),
      )}
    </OverviewSection>
  );
}
