import { previewLine } from "@cocurdex/client-runtime";
import { type AssistantGoalRecord, isOpenGoalPhase } from "@cocurdex/shared";
import { useRouter } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, StyleSheet, View } from "react-native";
import { MarkdownText } from "@/markdown";
import { space, useThemeColors } from "@/theme";
import {
  ActionButton,
  FormCell,
  FormRow,
  FormSupportingText,
  FormText,
  formMetrics,
} from "@/ui";
import { changeGoal } from "./assistant-queries";
import { AssistantWorkRow } from "./assistant-work-row";
import { GoalChecks, GoalFact } from "./goal-details";
import { useGoalStatusLabel } from "./use-status-labels";

const CLOSED = { ios: "chevron.right", android: "chevron_right" } as const;
const OPEN = { ios: "chevron.down", android: "keyboard_arrow_down" } as const;

/** One thing the user asked for: where it stands at a glance, its sessions once opened. */
export function GoalRow({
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
  const router = useRouter();
  const colors = useThemeColors();
  const [expanded, setExpanded] = useState(false);
  const status = useGoalStatusLabel()(goal);
  const open = isOpenGoalPhase(goal.phase);
  const drop = () =>
    void changeGoal(hostId, goal, { kind: "drop" }).catch(() =>
      Alert.alert(t("actions.failed")),
    );
  return (
    <>
      <FormRow
        onPress={() => setExpanded((current) => !current)}
        supporting={
          <>
            <FormSupportingText>{status}</FormSupportingText>
            {goal.conclusion && !open && !expanded ? (
              <FormSupportingText numberOfLines={2}>
                {previewLine(goal.conclusion)}
              </FormSupportingText>
            ) : null}
            {open && goal.nextAction ? (
              <FormSupportingText numberOfLines={2}>
                {t("goal.next", { action: goal.nextAction })}
              </FormSupportingText>
            ) : null}
          </>
        }
        testID={`assistant-goal-${goal.issueId}`}
        trailing={
          <SymbolView
            name={expanded ? OPEN : CLOSED}
            size={14}
            tintColor={colors.mutedForeground}
          />
        }
      >
        <FormText numberOfLines={2}>{goal.title}</FormText>
      </FormRow>
      {expanded ? (
        <>
          <FormCell>
            <View style={styles.details}>
              {goal.conclusion ? (
                <GoalFact label={t("goal.conclusion")}>
                  <MarkdownText hostId={hostId} markdown={goal.conclusion} />
                </GoalFact>
              ) : null}
              {goal.doneWhen ? (
                <GoalFact label={t("goal.doneWhen")}>{goal.doneWhen}</GoalFact>
              ) : null}
              <GoalChecks goal={goal} />
              <View style={styles.actions}>
                <ActionButton
                  grow
                  label={t("goal.openIssue", { issue: goal.identifier })}
                  onPress={() =>
                    router.push({
                      pathname: "/issue/[hostId]/[issueId]",
                      params: { hostId, issueId: goal.issueId },
                    })
                  }
                />
                {open && canInteract ? (
                  <ActionButton
                    grow
                    label={t("goal.drop")}
                    onPress={drop}
                    variant="destructive"
                  />
                ) : null}
              </View>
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
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  details: {
    gap: space.md,
    paddingHorizontal: formMetrics.pagePadding,
    paddingVertical: space.md,
  },
  actions: { flexDirection: "row", gap: space.sm },
});
