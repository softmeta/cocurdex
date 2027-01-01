import { reviewLaterAt } from "@cocurdex/client-runtime";
import type { AssistantGoalRecord } from "@cocurdex/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, StyleSheet, TextInput, View } from "react-native";
import { MarkdownText } from "@/markdown";
import { control, space, useThemeColors } from "@/theme";
import {
  ActionButton,
  FormCell,
  FormSupportingText,
  FormText,
  formMetrics,
} from "@/ui";
import { changeGoal, type GoalChange } from "./assistant-queries";
import { AssistantWorkRow } from "./assistant-work-row";
import { GoalChecks, GoalFact } from "./goal-details";

function ChangeRequest({
  busy,
  onCancel,
  onSubmit,
}: {
  busy: boolean;
  onCancel(): void;
  onSubmit(feedback: string): void;
}) {
  const { t } = useTranslation("assistant");
  const colors = useThemeColors();
  const [feedback, setFeedback] = useState("");
  return (
    <>
      <TextInput
        accessibilityLabel={t("goal.feedbackPlaceholder")}
        autoFocus
        multiline
        onChangeText={setFeedback}
        placeholder={t("goal.feedbackPlaceholder")}
        placeholderTextColor={colors.mutedForeground}
        style={[
          styles.input,
          { borderColor: colors.input, color: colors.foreground },
        ]}
        testID="assistant-goal-feedback"
        value={feedback}
      />
      <View style={styles.actions}>
        <ActionButton grow label={t("goal.cancel")} onPress={onCancel} />
        <ActionButton
          grow
          disabled={busy || feedback.trim() === ""}
          label={t("goal.sendFeedback")}
          onPress={() => onSubmit(feedback.trim())}
          variant="primary"
        />
      </View>
    </>
  );
}

/** A finished goal the user looks at before it counts as done. */
export function GoalReviewCard({
  hostId,
  goal,
  canInteract,
  onOpenSession,
}: {
  hostId: string;
  goal: AssistantGoalRecord;
  canInteract: boolean;
  onOpenSession(sessionId: string): void;
}) {
  const { t } = useTranslation("assistant");
  const [busy, setBusy] = useState(false);
  const [writing, setWriting] = useState(false);
  const change = async (next: GoalChange) => {
    setBusy(true);
    try {
      await changeGoal(hostId, goal, next);
    } catch {
      Alert.alert(t("actions.failed"));
    } finally {
      setBusy(false);
    }
  };
  const actions = writing ? (
    <ChangeRequest
      busy={busy}
      onCancel={() => setWriting(false)}
      onSubmit={(feedback) => void change({ kind: "reopen", feedback })}
    />
  ) : (
    <View style={styles.stack}>
      <ActionButton
        disabled={busy}
        label={t("goal.accept")}
        onPress={() => void change({ kind: "accept" })}
        variant="primary"
      />
      <View style={styles.actions}>
        <ActionButton
          grow
          disabled={busy}
          label={t("goal.later")}
          onPress={() =>
            void change({ kind: "snooze", until: reviewLaterAt(new Date()) })
          }
        />
        <ActionButton
          grow
          disabled={busy}
          label={t("goal.requestChanges")}
          onPress={() => setWriting(true)}
        />
      </View>
    </View>
  );
  return (
    <>
      <FormCell>
        <View style={styles.card} testID={`assistant-review-${goal.issueId}`}>
          <FormText>{goal.title}</FormText>
          {goal.conclusion ? (
            <MarkdownText hostId={hostId} markdown={goal.conclusion} />
          ) : null}
          <GoalChecks goal={goal} />
          {goal.checks.length === 0 ? (
            <FormSupportingText>{t("goal.noChecks")}</FormSupportingText>
          ) : null}
          {goal.acceptanceSteps.length > 0 ? (
            <GoalFact label={t("goal.verify")}>
              {goal.acceptanceSteps
                .map((step, index) => `${index + 1}. ${step}`)
                .join("\n")}
            </GoalFact>
          ) : null}
          {canInteract ? actions : null}
        </View>
      </FormCell>
      {goal.work.map((item) => (
        <AssistantWorkRow
          hostId={hostId}
          item={item}
          key={item.sessionId}
          onPress={() => onOpenSession(item.sessionId)}
        />
      ))}
    </>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: space.md,
    paddingHorizontal: formMetrics.pagePadding,
    paddingVertical: space.md,
  },
  stack: { gap: space.sm },
  actions: { flexDirection: "row", gap: space.sm },
  input: {
    minHeight: 72,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: control.standard.radius,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    fontSize: 16,
    textAlignVertical: "top",
  },
});
