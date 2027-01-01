import type { PersonalAgentRecord } from "@cocurdex/shared";
import { useTranslation } from "react-i18next";
import { Alert, StyleSheet, View } from "react-native";
import { space } from "@/theme";
import {
  ActionButton,
  FormCell,
  FormSection,
  FormSupportingText,
  FormText,
  formMetrics,
} from "@/ui";
import { updateAssistant } from "./assistant-queries";

/** Shown once to assistants from before approval levels existed; they stay as they are until asked. */
export function AutonomyNotice({
  hostId,
  persona,
}: {
  hostId: string;
  persona: PersonalAgentRecord;
}) {
  const { t } = useTranslation("assistant");
  if (persona.autonomy !== "legacy" || persona.autonomyNoticeAt) return null;
  const choose = (
    change: { autonomy: "balanced" } | { autonomyNoticeSeen: true },
  ) =>
    void updateAssistant(hostId, { id: persona.id, ...change }).catch(() =>
      Alert.alert(t("actions.failed")),
    );
  return (
    <FormSection>
      <FormCell>
        <View style={styles.card}>
          <FormText>{t("autonomy.noticeTitle")}</FormText>
          <FormSupportingText>{t("autonomy.noticeText")}</FormSupportingText>
          <View style={styles.actions}>
            <ActionButton
              grow
              label={t("autonomy.noticeKeep")}
              onPress={() => choose({ autonomyNoticeSeen: true })}
            />
            <ActionButton
              grow
              label={t("autonomy.noticeTurnOn")}
              onPress={() => choose({ autonomy: "balanced" })}
              variant="primary"
            />
          </View>
        </View>
      </FormCell>
    </FormSection>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: space.sm,
    paddingHorizontal: formMetrics.pagePadding,
    paddingVertical: space.md,
  },
  actions: { flexDirection: "row", gap: space.sm, marginTop: space.xs },
});
