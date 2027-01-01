import type {
  AssistantGoalRecord,
  PersonalAgentRecord,
} from "@cocurdex/shared";
import { useTranslation } from "react-i18next";
import { Alert } from "react-native";
import { FormRow, FormSection, FormText, useOptionSheet } from "@/ui";
import {
  pauseAllQueues,
  updateAssistant,
  useAssistantQueue,
} from "./assistant-queries";
import { GoalRow } from "./goal-row";

/** What starts by itself once there is room. Pausing stops new starts; running work goes on. */
export function QueueSection({
  hostId,
  goals,
  persona,
  canInteract,
  onOpenSession,
}: {
  hostId: string;
  goals: readonly AssistantGoalRecord[];
  persona: PersonalAgentRecord;
  canInteract: boolean;
  onOpenSession(sessionId: string): void;
}) {
  const { t } = useTranslation("assistant");
  const open = useOptionSheet();
  const allPaused = useAssistantQueue(hostId).data?.paused ?? false;
  const ownPaused = Boolean(persona.queuePausedAt);
  if (goals.length === 0 && !ownPaused && !allPaused) return null;
  const run = (work: Promise<unknown>) =>
    void work.catch(() => Alert.alert(t("actions.failed")));
  const pauseOwn = (queuePaused: boolean) =>
    run(updateAssistant(hostId, { id: persona.id, queuePaused }));
  const pauseAll = (paused: boolean) => run(pauseAllQueues(hostId, paused));
  const choosePause = () =>
    open({
      title: t("goal.queue.pause"),
      items: [
        {
          key: "own",
          testID: "assistant-queue-pause-own",
          label: t("goal.queue.pauseOwn"),
          onPress: () => pauseOwn(true),
        },
        {
          key: "all",
          testID: "assistant-queue-pause-all",
          label: t("goal.queue.pauseAll"),
          onPress: () => pauseAll(true),
        },
      ],
    });
  return (
    <FormSection title={t("goal.queue.title")}>
      {goals.map((goal) => (
        <GoalRow
          canInteract={canInteract}
          goal={goal}
          hostId={hostId}
          key={goal.issueId}
          onOpenSession={onOpenSession}
        />
      ))}
      {allPaused ? (
        <FormRow
          onPress={canInteract ? () => pauseAll(false) : undefined}
          supporting={t("goal.queue.pausedAll")}
          testID="assistant-queue-resume-all"
        >
          <FormText tone="tint">{t("goal.queue.resume")}</FormText>
        </FormRow>
      ) : null}
      {ownPaused ? (
        <FormRow
          onPress={canInteract ? () => pauseOwn(false) : undefined}
          supporting={t("goal.queue.pausedOwn")}
          testID="assistant-queue-resume-own"
        >
          <FormText tone="tint">{t("goal.queue.resume")}</FormText>
        </FormRow>
      ) : null}
      {canInteract && !allPaused && !ownPaused ? (
        <FormRow onPress={choosePause} testID="assistant-queue-pause">
          <FormText tone="tint">{t("goal.queue.pause")}</FormText>
        </FormRow>
      ) : null}
    </FormSection>
  );
}
