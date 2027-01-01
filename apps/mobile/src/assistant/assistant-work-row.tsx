import { canHandBackWork, delegatedWorkStatus } from "@cocurdex/client-runtime";
import type { DelegatedWorkRecord } from "@cocurdex/shared";
import { SymbolView } from "expo-symbols";
import { useTranslation } from "react-i18next";
import { Alert, Pressable, StyleSheet, View } from "react-native";
import { useThemeColors } from "@/theme";
import {
  CircleButton,
  FormCell,
  FormRow,
  FormSupportingText,
  FormText,
  formMetrics,
} from "@/ui";
import { handBackWork } from "./assistant-queries";

const WORK = { ios: "briefcase", android: "work" } as const;
const HAND_BACK = { ios: "arrow.uturn.backward", android: "undo" } as const;

function useWorkDetail(item: DelegatedWorkRecord) {
  const { t, i18n } = useTranslation("assistant");
  const host = item.host?.name ?? "";
  const label = () => {
    const status = delegatedWorkStatus(item);
    switch (status) {
      case "hostOffline":
        return t("overview.state.hostOffline", { host });
      case "waitingOnHost":
        return t("overview.state.waitingOnHost", { host });
      case "waitingForYou":
        return t("overview.state.waitingForYou");
      case "queued":
        return t("overview.state.queued");
      case "stalled":
        return t("overview.state.stalled", {
          time: new Intl.DateTimeFormat(i18n.language, {
            timeStyle: "short",
          }).format(new Date(item.stalledSince ?? item.updatedAt)),
        });
      case "running":
        return t("overview.state.running");
      case "idle":
        return t("overview.state.idle");
      case "completed":
        return t("overview.state.completed");
      case "failed":
        return t("overview.state.failed");
      case "cancelled":
        return t("overview.state.cancelled");
      case "interrupted":
        return t("overview.state.interrupted");
      case "archived":
        return t("overview.state.archived");
    }
  };
  return [
    item.workspaceName,
    label(),
    ...(item.userTookOver ? [t("overview.tookOver")] : []),
  ].join(" · ");
}

export function AssistantWorkRow({
  hostId,
  item,
  onPress,
}: {
  hostId: string;
  item: DelegatedWorkRecord;
  onPress(): void;
}) {
  const { t } = useTranslation("assistant");
  const colors = useThemeColors();
  const detail = useWorkDetail(item);
  const testID = `assistant-overview-work-${item.sessionId}`;
  const icon = (
    <SymbolView name={WORK} size={18} tintColor={colors.mutedForeground} />
  );
  if (!canHandBackWork(item)) {
    return (
      <FormRow
        testID={testID}
        supporting={detail}
        leading={icon}
        onPress={onPress}
      >
        {item.title}
      </FormRow>
    );
  }
  const handBack = () =>
    void handBackWork(hostId, item).catch(() =>
      Alert.alert(t("actions.failed")),
    );
  return (
    <FormCell>
      <View style={styles.row}>
        <Pressable
          testID={testID}
          accessibilityRole="button"
          onPress={onPress}
          style={styles.main}
        >
          {icon}
          <View style={styles.content}>
            <FormText>{item.title}</FormText>
            <FormSupportingText>{detail}</FormSupportingText>
          </View>
        </Pressable>
        <CircleButton
          icon={HAND_BACK}
          label={t("overview.handBack")}
          onPress={handBack}
          testID={`assistant-overview-hand-back-${item.sessionId}`}
        />
      </View>
    </FormCell>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: formMetrics.rowMinHeight,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingStart: formMetrics.pagePadding,
    paddingEnd: formMetrics.pagePadding - 12,
    paddingVertical: 4,
  },
  main: { flex: 1, flexDirection: "row", alignItems: "center", gap: 12 },
  content: { flex: 1, minWidth: 0 },
});
