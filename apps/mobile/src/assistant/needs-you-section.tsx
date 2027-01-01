import type { AssistantNeed, SavedHost } from "@cocurdex/client-runtime";
import type { InboxItem } from "@cocurdex/shared";
import { useTranslation } from "react-i18next";
import { Alert, StyleSheet, View } from "react-native";
import { hostConnection } from "@/connection";
import {
  AgentRequestCard,
  InteractionBody,
  pendingInteraction,
} from "@/interactions";
import { space, useThemeColors } from "@/theme";
import { FormCell, FormRow, FormSection, formMetrics } from "@/ui";
import {
  revalidateAssistant,
  useSessionInteractions,
} from "./assistant-queries";
import { inboxKindLabel } from "./inbox-kind";

const ANSWERABLE: readonly InboxItem["kind"][] = [
  "approval",
  "question",
  "plan",
];

function InboxNeed({
  host,
  item,
  onOpenSession,
}: {
  host: SavedHost;
  item: InboxItem;
  onOpenSession(sessionId: string): void;
}) {
  const { t } = useTranslation("assistant");
  const colors = useThemeColors();
  const answerable =
    ANSWERABLE.includes(item.kind) && host.scopes.includes("approvals");
  const interactions = useSessionInteractions(
    host.hostId,
    answerable ? item.sessionId : null,
  ).data;
  const pending = interactions ? pendingInteraction(interactions) : null;
  const { sessionId } = item;
  const connection = hostConnection(host.hostId);
  const answer = async (run: () => Promise<unknown>) => {
    try {
      await run();
    } catch {
      Alert.alert(t("actions.failed"));
    } finally {
      await revalidateAssistant(host.hostId);
    }
  };
  return (
    <>
      <FormRow
        leading={
          <View
            style={[
              styles.dot,
              { backgroundColor: colors.chatStatusPendingText },
            ]}
          />
        }
        onPress={sessionId ? () => onOpenSession(sessionId) : undefined}
        supporting={inboxKindLabel(t, item.kind)}
        testID={`assistant-overview-inbox-${item.id}`}
      >
        {item.title}
      </FormRow>
      {pending ? (
        <FormCell>
          <View style={styles.card}>
            <InteractionBody
              actions={{
                resolvePermission: (requestId, optionId) =>
                  answer(() =>
                    connection.request("permission.resolve", {
                      requestId,
                      optionId,
                    }),
                  ),
                answerQuestion: (questionId, text) =>
                  answer(() =>
                    connection.request("question.resolve", {
                      questionId,
                      answer: text,
                    }),
                  ),
                resolvePlan: (approvalId, outcome) =>
                  void answer(() =>
                    connection.request("planApproval.resolve", {
                      approvalId,
                      decision: { outcome },
                    }),
                  ),
              }}
              key={pending.record.id}
              pending={pending}
            />
          </View>
        </FormCell>
      ) : null}
    </>
  );
}

export function NeedsYouSection({
  host,
  needs,
  onOpenSession,
}: {
  host: SavedHost;
  needs: readonly AssistantNeed[];
  onOpenSession(sessionId: string): void;
}) {
  const { t } = useTranslation("assistant");
  if (needs.length === 0) return null;
  return (
    <FormSection title={t("overview.needsYou")}>
      {needs.map((need) =>
        need.kind === "request" ? (
          <FormCell key={need.id}>
            <View style={styles.card}>
              <AgentRequestCard
                canResolve={host.scopes.includes("approvals")}
                hostId={host.hostId}
                onFailed={() => Alert.alert(t("actions.failed"))}
                onResolved={() => void revalidateAssistant(host.hostId)}
                request={need.request}
              />
            </View>
          </FormCell>
        ) : (
          <InboxNeed
            host={host}
            item={need.item}
            key={need.id}
            onOpenSession={onOpenSession}
          />
        ),
      )}
    </FormSection>
  );
}

const styles = StyleSheet.create({
  dot: { width: 8, height: 8, borderRadius: 4 },
  card: {
    gap: space.md,
    paddingHorizontal: formMetrics.pagePadding,
    paddingVertical: space.md,
  },
});
