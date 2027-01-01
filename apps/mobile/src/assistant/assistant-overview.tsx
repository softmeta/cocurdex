import {
  assistantOverviewSections,
  type SavedHost,
} from "@cocurdex/client-runtime";
import type { PersonalAgentRecord, RoutineRecord } from "@cocurdex/shared";
import { type Href, Stack, useRouter } from "expo-router";
import { type AndroidSymbol, type SFSymbol, SymbolView } from "expo-symbols";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, Text, View } from "react-native";
import { RoleAvatar } from "@/agents";
import { useOpenAgentRequests } from "@/interactions";
import { layout, space, useThemeColors } from "@/theme";
import { Form, FormRow, FormSection, PendingIndicator, RowValue } from "@/ui";
import { ApplicationRules } from "./application-rules";
import { AssistantFollowUps } from "./assistant-follow-ups";
import {
  useInbox,
  usePersonalAgents,
  usePersonalGoals,
  usePersonalWork,
  useRoutines,
} from "./assistant-queries";
import { AssistantWorkRow } from "./assistant-work-row";
import { AutonomyNotice } from "./autonomy-notice";
import { GoalReviewCard } from "./goal-review-card";
import { GoalRow } from "./goal-row";
import { NeedsYouSection } from "./needs-you-section";
import { QueueSection } from "./queue-section";
import { useAssistantRevalidation } from "./use-assistant-revalidation";

type Symbol = { ios: SFSymbol; android: AndroidSymbol };

function RowIcon({ name }: { name: Symbol }) {
  const colors = useThemeColors();
  return (
    <SymbolView name={name} size={18} tintColor={colors.mutedForeground} />
  );
}

function useRoutineDetail() {
  const { t, i18n } = useTranslation("assistant");
  return (routine: RoutineRecord) => {
    if (routine.pausedReason === "failures") {
      return t("overview.pausedFailures");
    }
    if (routine.pausedReason) return t("overview.paused");
    if (!routine.nextRunAt) return t("overview.unscheduled");
    const next = new Intl.DateTimeFormat(i18n.language, {
      dateStyle: "short",
      timeStyle: "short",
      timeZone: routine.timeZone,
    }).format(new Date(routine.nextRunAt));
    return t("overview.nextRun", { time: next });
  };
}

export function AssistantOverview({
  host,
  agentId,
}: {
  host: SavedHost;
  agentId: string;
}) {
  const agents = usePersonalAgents(host.hostId).data;
  const persona = agents?.find((agent) => agent.id === agentId);
  if (!persona) return <PendingIndicator />;
  return <Overview host={host} persona={persona} />;
}

function Overview({
  host,
  persona,
}: {
  host: SavedHost;
  persona: PersonalAgentRecord;
}) {
  const { t } = useTranslation("assistant");
  const router = useRouter();
  const colors = useThemeColors();
  useAssistantRevalidation(host.hostId);
  const [showFinished, setShowFinished] = useState(false);
  const work = usePersonalWork(host.hostId, persona.id);
  const goals = usePersonalGoals(host.hostId, persona.id);
  const requests = useOpenAgentRequests(host.hostId, null);
  const routines = useRoutines(host.hostId, persona.id);
  const inbox = useInbox(host.hostId).data ?? [];
  const routineDetail = useRoutineDetail();
  const ownRoutines = routines.data ?? [];
  const canInteract = host.scopes.includes("interact");
  const loaded = work.data !== undefined && goals.data !== undefined;
  const sections = assistantOverviewSections({
    homeSessionId: persona.homeSessionId,
    goals: goals.data ?? [],
    work: loaded ? (work.data ?? []) : [],
    requests,
    inbox,
    routines: ownRoutines,
    now: new Date(),
  });
  const nothingOpen =
    sections.active.length === 0 && sections.looseWork.length === 0;
  const finished = sections.recent.length + sections.looseResults.length;

  let workFooter: string | undefined;
  if (work.error || goals.error) workFooter = t("overview.workFailed");
  else if (loaded && nothingOpen) workFooter = t("overview.noWork");

  const openSession = (sessionId: string) =>
    router.push({
      pathname: "/session/[hostId]/[sessionId]",
      params: { hostId: host.hostId, sessionId },
    });
  const openTab = (href: Href) => {
    router.dismissAll();
    router.navigate(href);
  };

  return (
    <>
      <Stack.Screen options={{ title: t("overview.title") }} />
      <Form adjustsForKeyboard>
        <View style={styles.header}>
          <RoleAvatar role={persona.role} size={layout.avatarTile} />
          <View style={styles.headerText}>
            <Text
              numberOfLines={1}
              style={[styles.name, { color: colors.foreground }]}
            >
              {persona.role.name}
            </Text>
            <Text
              numberOfLines={2}
              style={[styles.description, { color: colors.mutedForeground }]}
            >
              {persona.role.description || t("overview.description")}
            </Text>
          </View>
        </View>
        {canInteract ? (
          <AutonomyNotice hostId={host.hostId} persona={persona} />
        ) : null}
        <NeedsYouSection
          host={host}
          needs={sections.needsYou}
          onOpenSession={openSession}
        />
        {sections.review.length > 0 ? (
          <FormSection title={t("overview.review")}>
            {sections.review.map((goal) => (
              <GoalReviewCard
                key={goal.issueId}
                canInteract={canInteract}
                goal={goal}
                hostId={host.hostId}
                onOpenSession={openSession}
              />
            ))}
          </FormSection>
        ) : null}
        <FormSection title={t("overview.work")} footer={workFooter}>
          {[
            ...sections.active.map((goal) => (
              <GoalRow
                key={goal.issueId}
                canInteract={canInteract}
                goal={goal}
                hostId={host.hostId}
                onOpenSession={openSession}
              />
            )),
            ...sections.looseWork.map((item) => (
              <AssistantWorkRow
                key={item.sessionId}
                hostId={host.hostId}
                item={item}
                onPress={() => openSession(item.sessionId)}
              />
            )),
          ]}
        </FormSection>
        <QueueSection
          canInteract={canInteract}
          goals={sections.queued}
          hostId={host.hostId}
          onOpenSession={openSession}
          persona={persona}
        />
        {sections.snoozed.length > 0 ? (
          <FormSection title={t("overview.snoozed")}>
            {sections.snoozed.map((goal) => (
              <GoalRow
                key={goal.issueId}
                canInteract={canInteract}
                goal={goal}
                hostId={host.hostId}
                onOpenSession={openSession}
              />
            ))}
          </FormSection>
        ) : null}
        {finished > 0 ? (
          <FormSection>
            <FormRow
              onPress={() => setShowFinished((current) => !current)}
              testID="assistant-overview-finished"
              trailing={<RowValue value={String(finished)} />}
            >
              {t("overview.results")}
            </FormRow>
            {showFinished
              ? [
                  ...sections.recent.map((goal) => (
                    <GoalRow
                      key={goal.issueId}
                      canInteract={canInteract}
                      goal={goal}
                      hostId={host.hostId}
                      onOpenSession={openSession}
                    />
                  )),
                  ...sections.looseResults.map((item) => (
                    <AssistantWorkRow
                      key={item.sessionId}
                      hostId={host.hostId}
                      item={item}
                      onPress={() => openSession(item.sessionId)}
                    />
                  )),
                ]
              : null}
          </FormSection>
        ) : null}
        <AssistantFollowUps hostId={host.hostId} personaId={persona.id} />
        <FormSection
          title={t("overview.routines")}
          footer={
            routines.error ? t("overview.routinesFailed") : t("overview.host")
          }
        >
          {ownRoutines.map((routine) => (
            <FormRow
              key={routine.id}
              testID={`assistant-overview-routine-${routine.id}`}
              supporting={routineDetail(routine)}
              leading={<RowIcon name={ROUTINE_ICON} />}
              onPress={
                routine.sessionId
                  ? () => openSession(routine.sessionId as string)
                  : undefined
              }
            >
              {routine.name}
            </FormRow>
          ))}
        </FormSection>
        <ApplicationRules
          canChange={host.scopes.includes("approvals")}
          hostId={host.hostId}
          personaId={persona.id}
        />
        <FormSection title={t("overview.resources")}>
          <FormRow
            leading={<RowIcon name={NOTES_ICON} />}
            onPress={() => openTab("/notes")}
          >
            {t("overview.notes")}
          </FormRow>
          <FormRow
            leading={<RowIcon name={ISSUES_ICON} />}
            onPress={() => openTab("/issues")}
          >
            {t("overview.issues")}
          </FormRow>
        </FormSection>
      </Form>
    </>
  );
}

const ROUTINE_ICON: Symbol = { ios: "alarm", android: "alarm" };
const NOTES_ICON: Symbol = { ios: "note.text", android: "description" };
const ISSUES_ICON: Symbol = { ios: "checklist", android: "checklist" };

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingHorizontal: layout.sideMargin,
    paddingVertical: space.md,
  },
  headerText: { flex: 1, gap: 2 },
  name: { fontSize: 17, fontWeight: "600" },
  description: { fontSize: 14, lineHeight: 19 },
});
