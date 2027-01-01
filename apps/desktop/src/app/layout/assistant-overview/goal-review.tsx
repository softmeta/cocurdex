import { reviewLaterAt } from "@cocurdex/client-runtime";
import type { AssistantGoalRecord } from "@cocurdex/shared";
import { Check } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { MarkdownRenderer } from "@/components";
import { Button, Text, Textarea } from "@/components/ui";
import { openEntity } from "@/lib";
import { changeGoal } from "./goal-actions";
import { GoalChecks, GoalFact, GoalWork } from "./goal-details";

function ChangeRequest({
  busy,
  onCancel,
  onSubmit,
}: {
  busy: boolean;
  onCancel(): void;
  onSubmit(feedback: string): void;
}) {
  const { t } = useTranslation("personal");
  const [feedback, setFeedback] = useState("");
  const text = feedback.trim();
  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (text) onSubmit(text);
      }}
    >
      <Textarea
        aria-label={t("goal.feedbackPlaceholder")}
        autoFocus
        className="min-h-16 resize-none"
        onChange={(event) => setFeedback(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey))
            return;
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }}
        placeholder={t("goal.feedbackPlaceholder")}
        value={feedback}
      />
      <div className="flex justify-end gap-1.5">
        <Button onClick={onCancel} size="sm" variant="ghost">
          {t("goal.cancel")}
        </Button>
        <Button disabled={busy || !text} size="sm" type="submit">
          {t("goal.sendFeedback")}
        </Button>
      </div>
    </form>
  );
}

/** A finished goal the user looks at before it counts as done. */
export function GoalReview({
  goal,
  onChanged,
  onOpenSession,
}: {
  goal: AssistantGoalRecord;
  onChanged(): void;
  onOpenSession(sessionId: string): void;
}) {
  const { t } = useTranslation("personal");
  const [busy, setBusy] = useState(false);
  const [writing, setWriting] = useState(false);
  const change = async (next: Parameters<typeof changeGoal>[1]) => {
    setBusy(true);
    await changeGoal(goal, next);
    setBusy(false);
  };
  return (
    <article
      aria-label={goal.title}
      className="flex flex-col gap-3 px-2.5 py-2.5"
      data-issue-id={goal.issueId}
    >
      <button
        className="w-fit cursor-pointer break-words text-start font-medium text-body outline-none hover:underline focus-visible:underline"
        onClick={() => openEntity({ kind: "issue", id: goal.issueId })}
        type="button"
      >
        {goal.title}
      </button>
      {goal.conclusion ? (
        <div className="max-h-60 overflow-auto text-body">
          <MarkdownRenderer content={goal.conclusion} />
        </div>
      ) : null}
      <GoalChecks checks={goal.checks} />
      {goal.acceptanceSteps.length > 0 ? (
        <GoalFact label={t("goal.verify")}>
          <ol className="flex list-decimal flex-col gap-1 ps-4">
            {goal.acceptanceSteps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </GoalFact>
      ) : null}
      {goal.checks.length === 0 ? (
        <Text size="meta" tone="muted">
          {t("goal.noChecks")}
        </Text>
      ) : null}
      <GoalWork
        goal={goal}
        onChanged={onChanged}
        onOpenSession={onOpenSession}
      />
      {writing ? (
        <ChangeRequest
          busy={busy}
          onCancel={() => setWriting(false)}
          onSubmit={(feedback) => void change({ kind: "reopen", feedback })}
        />
      ) : (
        <div className="flex flex-wrap justify-end gap-1.5">
          <Button
            disabled={busy}
            onClick={() =>
              void change({ kind: "snooze", until: reviewLaterAt(new Date()) })
            }
            size="sm"
            variant="ghost"
          >
            {t("goal.later")}
          </Button>
          <Button
            disabled={busy}
            onClick={() => setWriting(true)}
            size="sm"
            variant="outline"
          >
            {t("goal.requestChanges")}
          </Button>
          <Button
            disabled={busy}
            onClick={() => void change({ kind: "accept" })}
            size="sm"
          >
            <Check />
            {t("goal.accept")}
          </Button>
        </div>
      )}
    </article>
  );
}
