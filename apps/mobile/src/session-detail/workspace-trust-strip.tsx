import type { WorkspaceRecord } from "@cocurdex/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, Text, View } from "react-native";
import { hostConnection } from "@/connection";
import { layout, space, useThemeColors } from "@/theme";
import { ActionButton } from "@/ui";

/**
 * Says that agents in a workspace the user has not trusted ask before commands and edits, and
 * lets a device allowed to run agents trust it. The sessions store picks up the change.
 */
export function WorkspaceTrustStrip({
  hostId,
  workspace,
  canTrust,
  onFailed,
}: {
  hostId: string;
  workspace: WorkspaceRecord | null;
  canTrust: boolean;
  onFailed(): void;
}) {
  const { t } = useTranslation("sessions");
  const colors = useThemeColors();
  const [busy, setBusy] = useState(false);
  if (!workspace || workspace.trustedAt !== null) return null;
  const trust = () => {
    setBusy(true);
    hostConnection(hostId)
      .request("workspace.setTrust", {
        workspaceId: workspace.id,
        trusted: true,
      })
      .catch(onFailed)
      .finally(() => setBusy(false));
  };
  return (
    <View testID="workspace-trust" style={styles.strip}>
      <View style={styles.titleLine}>
        <View
          style={[
            styles.dot,
            { backgroundColor: colors.chatStatusPendingText },
          ]}
        />
        <Text style={[styles.detail, { color: colors.mutedForeground }]}>
          {canTrust
            ? t("workspaceTrust.description", { name: workspace.name })
            : t("workspaceTrust.needsExecute", { name: workspace.name })}
        </Text>
      </View>
      {canTrust ? (
        <View style={styles.actions}>
          <ActionButton
            grow
            disabled={busy}
            label={t("workspaceTrust.trust")}
            onPress={trust}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  strip: {
    gap: space.xs,
    paddingHorizontal: layout.sideMargin,
    paddingBottom: space.sm,
  },
  titleLine: { flexDirection: "row", alignItems: "center", gap: space.sm },
  dot: { width: 8, height: 8, borderRadius: 4 },
  detail: { flex: 1, fontSize: 14, lineHeight: 20 },
  actions: { flexDirection: "row", marginTop: space.xs },
});
