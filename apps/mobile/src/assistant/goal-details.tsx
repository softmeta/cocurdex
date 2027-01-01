import type { AssistantGoalRecord, GoalCheck } from "@cocurdex/shared";
import { type AndroidSymbol, type SFSymbol, SymbolView } from "expo-symbols";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { space, useThemeColors } from "@/theme";
import { FormSupportingText, FormText } from "@/ui";

const CHECK_ICONS: Record<
  GoalCheck["state"],
  { ios: SFSymbol; android: AndroidSymbol }
> = {
  todo: { ios: "circle", android: "radio_button_unchecked" },
  done: { ios: "checkmark.circle", android: "check_circle" },
  blocked: { ios: "exclamationmark.circle", android: "error" },
};

export function GoalFact({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <View style={styles.fact}>
      <FormSupportingText>{label}</FormSupportingText>
      {typeof children === "string" ? (
        <FormText>{children}</FormText>
      ) : (
        children
      )}
    </View>
  );
}

function CheckRow({ check }: { check: GoalCheck }) {
  const { t } = useTranslation("assistant");
  const colors = useThemeColors();
  const label = {
    todo: t("goal.check.todo"),
    done: t("goal.check.done"),
    blocked: t("goal.check.blocked"),
  }[check.state];
  const tint = {
    todo: colors.mutedForeground,
    done: colors.statusSuccess,
    blocked: colors.chatStatusPendingText,
  }[check.state];
  return (
    <View style={styles.check}>
      <SymbolView
        accessibilityLabel={label}
        name={CHECK_ICONS[check.state]}
        size={18}
        tintColor={tint}
      />
      <View style={styles.checkText}>
        <FormText>{check.text}</FormText>
        {check.result ? (
          <FormSupportingText>
            {check.state === "blocked"
              ? t("goal.check.unverified", { reason: check.result })
              : check.result}
          </FormSupportingText>
        ) : null}
      </View>
    </View>
  );
}

export function GoalChecks({ goal }: { goal: AssistantGoalRecord }) {
  const { t } = useTranslation("assistant");
  if (goal.checks.length === 0) return null;
  return (
    <GoalFact label={t("goal.checks")}>
      <View style={styles.checks}>
        {goal.checks.map((check) => (
          <CheckRow check={check} key={check.id} />
        ))}
      </View>
    </GoalFact>
  );
}

const styles = StyleSheet.create({
  fact: { gap: 2 },
  checks: { gap: space.sm, paddingTop: 2 },
  check: { flexDirection: "row", alignItems: "flex-start", gap: space.sm },
  checkText: { flex: 1, gap: 2 },
});
