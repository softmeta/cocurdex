import { useTranslation } from "react-i18next";
import { StyleSheet, Text, View } from "react-native";
import { layout, space, useThemeColors } from "@/theme";
import { ActionButton } from "@/ui";
import {
  resolveAgentRequest,
  useOpenAgentRequests,
} from "./agent-request-queries";

/** What the agent asked the user to do; the agent keeps working while these stay open. */
export function AgentRequestStrip({
  hostId,
  sessionId,
  canResolve,
  onFailed,
}: {
  hostId: string;
  sessionId: string;
  canResolve: boolean;
  onFailed(): void;
}) {
  const { t } = useTranslation("sessions");
  const colors = useThemeColors();
  const open = useOpenAgentRequests(hostId, sessionId);
  if (open.length === 0) return null;
  const settle = (id: string, outcome: "done" | "declined") =>
    void resolveAgentRequest(hostId, id, outcome).catch(onFailed);
  return (
    <View testID="agent-requests" style={styles.strip}>
      {open.map((request) => (
        <View key={request.id} style={styles.request}>
          <View style={styles.titleLine}>
            <View
              style={[
                styles.dot,
                { backgroundColor: colors.chatStatusPendingText },
              ]}
            />
            <Text
              numberOfLines={2}
              style={[styles.title, { color: colors.foreground }]}
            >
              {request.title}
            </Text>
          </View>
          {request.detail ? (
            <Text
              numberOfLines={3}
              style={[styles.detail, { color: colors.mutedForeground }]}
            >
              {request.detail}
            </Text>
          ) : null}
          {canResolve ? (
            <View style={styles.actions}>
              <ActionButton
                grow
                label={t("request.decline")}
                onPress={() => settle(request.id, "declined")}
              />
              <ActionButton
                grow
                variant="primary"
                label={t("request.done")}
                onPress={() => settle(request.id, "done")}
              />
            </View>
          ) : null}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  strip: {
    gap: space.md,
    paddingHorizontal: layout.sideMargin,
    paddingBottom: space.sm,
  },
  request: { gap: space.xs },
  titleLine: { flexDirection: "row", alignItems: "center", gap: space.sm },
  dot: { width: 8, height: 8, borderRadius: 4 },
  title: { flex: 1, fontSize: 15, fontWeight: "600" },
  detail: { fontSize: 14, lineHeight: 20 },
  actions: {
    flexDirection: "row",
    gap: space.sm,
    marginTop: space.xs,
  },
});
