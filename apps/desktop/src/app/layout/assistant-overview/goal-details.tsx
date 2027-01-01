import type { AssistantGoalRecord, GoalCheck } from "@cocurdex/shared";
import { Circle, CircleAlert, CircleCheck } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Text } from "@/components/ui";
import { AssistantWorkRow } from "./work-row";

export function GoalFact({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <Text size="meta" tone="muted">
        {label}
      </Text>
      <div className="whitespace-pre-wrap break-words text-body">
        {children}
      </div>
    </div>
  );
}

function CheckIcon({ state }: { state: GoalCheck["state"] }) {
  const { t } = useTranslation("personal");
  const label = {
    todo: t("goal.check.todo"),
    done: t("goal.check.done"),
    blocked: t("goal.check.blocked"),
  }[state];
  const shared = { role: "img", "aria-label": label } as const;
  if (state === "done") {
    return (
      <CircleCheck
        {...shared}
        className="mt-0.5 size-3.5 shrink-0 text-status-success"
      />
    );
  }
  if (state === "blocked") {
    return (
      <CircleAlert
        {...shared}
        className="mt-0.5 size-3.5 shrink-0 text-chat-status-pending-fg"
      />
    );
  }
  return (
    <Circle
      {...shared}
      className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
    />
  );
}

export function GoalChecks({ checks }: { checks: readonly GoalCheck[] }) {
  const { t } = useTranslation("personal");
  if (checks.length === 0) return null;
  return (
    <GoalFact label={t("goal.checks")}>
      <ul className="flex flex-col gap-1.5">
        {checks.map((check) => (
          <li className="flex items-start gap-2" key={check.id}>
            <CheckIcon state={check.state} />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="break-words">{check.text}</span>
              {check.result ? (
                <Text className="break-words" size="meta" tone="muted">
                  {check.state === "blocked"
                    ? t("goal.check.unverified", { reason: check.result })
                    : check.result}
                </Text>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
    </GoalFact>
  );
}

export function GoalWork({
  goal,
  onChanged,
  onOpenSession,
}: {
  goal: AssistantGoalRecord;
  onChanged(): void;
  onOpenSession(sessionId: string): void;
}) {
  if (goal.work.length === 0) return null;
  return (
    <div className="-mx-2.5">
      {goal.work.map((item) => (
        <AssistantWorkRow
          item={item}
          key={item.sessionId}
          onChanged={onChanged}
          onOpenLocal={onOpenSession}
        />
      ))}
    </div>
  );
}
