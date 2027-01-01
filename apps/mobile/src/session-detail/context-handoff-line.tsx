import type { AgentId, ContextTransferRecord } from "@cocurdex/shared";
import { useTranslation } from "react-i18next";
import { StyleSheet, Text, View } from "react-native";
import { useAgents } from "@/agents";
import { space, useThemeColors } from "@/theme";

function useHandoffLabel(hostId: string, transfer: ContextTransferRecord) {
  const { t } = useTranslation("sessions");
  const agents = useAgents(hostId).data ?? [];
  const labelOf = (id: AgentId) =>
    agents.find((agent) => agent.id === id)?.label ?? id;
  const count = transfer.coveredMessageCount;
  const target = transfer.targetAgentType
    ? labelOf(transfer.targetAgentType)
    : "";
  if (transfer.strategy === "native") {
    return t("handoff.native", { count, target });
  }
  if (transfer.kind === "fork") return t("handoff.fork", { count, target });
  const sources = transfer.sourceAgentTypes.map(labelOf).join(", ");
  return transfer.strategy === "delta"
    ? t("handoff.delta", { count, sources, target })
    : t("handoff.full", { count, sources, target });
}

export function ContextHandoffLine({
  hostId,
  transfer,
}: {
  hostId: string;
  transfer: ContextTransferRecord;
}) {
  const colors = useThemeColors();
  const label = useHandoffLabel(hostId, transfer);
  const rule = [styles.rule, { backgroundColor: colors.border }];
  return (
    <View style={styles.row} testID="transcript-context-handoff">
      <View style={rule} />
      <Text style={[styles.text, { color: colors.mutedForeground }]}>
        {label}
      </Text>
      <View style={rule} />
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    alignSelf: "stretch",
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingBottom: space.md,
  },
  rule: { flex: 1, minWidth: space.md, height: StyleSheet.hairlineWidth },
  text: { flexShrink: 1, fontSize: 12, textAlign: "center" },
});
