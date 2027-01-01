import { useTranslation } from "react-i18next";
import { Alert, StyleSheet, View } from "react-native";
import {
  CircleButton,
  FormCell,
  FormSection,
  FormSupportingText,
  FormText,
  formMetrics,
} from "@/ui";
import { clearApplicationRule, useApplicationRules } from "./assistant-queries";

const CLOSE = { ios: "xmark", android: "close" } as const;

/** What the user settled for single tools; clearing one goes back to the assistant's level. */
export function ApplicationRules({
  hostId,
  personaId,
  canChange,
}: {
  hostId: string;
  personaId: string;
  canChange: boolean;
}) {
  const { t } = useTranslation("assistant");
  const rules = useApplicationRules(hostId, personaId).data;
  if (!rules || rules.length === 0) return null;
  return (
    <FormSection title={t("overview.rule.title")}>
      {rules.map((rule) => (
        <FormCell key={`${rule.connectionId}:${rule.tool}`}>
          <View style={styles.row}>
            <View style={styles.content}>
              <FormText>
                {[rule.applicationName, rule.tool].join(" · ")}
              </FormText>
              <FormSupportingText>
                {rule.rule === "allow"
                  ? t("overview.rule.allow")
                  : t("overview.rule.ask")}
              </FormSupportingText>
            </View>
            {canChange ? (
              <CircleButton
                icon={CLOSE}
                label={t("overview.rule.reset")}
                onPress={() =>
                  void clearApplicationRule(hostId, rule).catch(() =>
                    Alert.alert(t("actions.failed")),
                  )
                }
                testID={`assistant-rule-${rule.tool}`}
              />
            ) : null}
          </View>
        </FormCell>
      ))}
    </FormSection>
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
  content: { flex: 1, minWidth: 0 },
});
