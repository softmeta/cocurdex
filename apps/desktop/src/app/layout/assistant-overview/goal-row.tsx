import { previewLine } from "@cocurdex/client-runtime";
import { type AssistantGoalRecord, isOpenGoalPhase } from "@cocurdex/shared";
import { ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { MarkdownRenderer } from "@/components";
import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Text,
} from "@/components/ui";
import { openEntity } from "@/lib";
import { changeGoal } from "./goal-actions";
import { GoalChecks, GoalFact, GoalWork } from "./goal-details";
import { useGoalStatusLabel } from "./use-status-labels";

/** One thing the user asked for: where it stands at a glance, its sessions once opened. */
export function GoalRow({
  goal,
  onChanged,
  onOpenSession,
}: {
  goal: AssistantGoalRecord;
  onChanged(): void;
  onOpenSession(sessionId: string): void;
}) {
  const { t } = useTranslation("personal");
  const status = useGoalStatusLabel()(goal);
  const open = isOpenGoalPhase(goal.phase);
  return (
    <Collapsible data-issue-id={goal.issueId}>
      <CollapsibleTrigger
        render={
          <Button
            className="group h-auto w-full items-start justify-start gap-2 whitespace-normal py-2 text-start font-normal"
            variant="ghost"
          />
        }
      >
        <ChevronRight className="mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform group-data-panel-open:rotate-90 motion-reduce:transition-none rtl:rotate-180" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="line-clamp-2 break-words text-body">
            {goal.title}
          </span>
          <Text className="line-clamp-2 break-words" size="meta" tone="muted">
            {status}
          </Text>
          {goal.conclusion && !open ? (
            <Text className="line-clamp-2 break-words" size="meta" tone="muted">
              {previewLine(goal.conclusion)}
            </Text>
          ) : null}
          {open && goal.nextAction ? (
            <Text className="line-clamp-2 break-words" size="meta" tone="muted">
              {t("goal.next", { action: goal.nextAction })}
            </Text>
          ) : null}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="flex flex-col gap-3 ps-8 pe-2.5 pt-1 pb-3">
          {goal.conclusion ? (
            <GoalFact label={t("goal.conclusion")}>
              <MarkdownRenderer content={goal.conclusion} />
            </GoalFact>
          ) : null}
          {goal.doneWhen ? (
            <GoalFact label={t("goal.doneWhen")}>{goal.doneWhen}</GoalFact>
          ) : null}
          <GoalChecks checks={goal.checks} />
          <GoalWork
            goal={goal}
            onChanged={onChanged}
            onOpenSession={onOpenSession}
          />
          <div className="flex flex-wrap gap-1.5">
            <Button
              onClick={() => openEntity({ kind: "issue", id: goal.issueId })}
              size="sm"
              variant="outline"
            >
              {t("goal.openIssue", { issue: goal.identifier })}
            </Button>
            {open ? (
              <Button
                onClick={() => void changeGoal(goal, { kind: "drop" })}
                size="sm"
                variant="ghost"
              >
                {t("goal.drop")}
              </Button>
            ) : null}
          </div>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
