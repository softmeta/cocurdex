import type {
  AgentRequestAnswer,
  AgentRequestOption,
  AgentRequestOutcome,
  AgentRequestRecord,
} from "@cocurdex/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { MONO_FONT } from "@/markdown";
import { control, space, useThemeColors } from "@/theme";
import { ActionButton } from "@/ui";
import { resolveAgentRequest } from "./agent-request-queries";

function useApprovalLabel() {
  const { t } = useTranslation("sessions");
  const scopes: Record<string, string> = {
    once: t("request.approveOnce"),
    goal: t("request.approveGoal"),
    always: t("request.approveAlways"),
  };
  return (option: AgentRequestOption) => scopes[option.id] ?? option.label;
}

function OptionButton({
  option,
  recommended,
  disabled,
  onPress,
}: {
  option: AgentRequestOption;
  recommended: boolean;
  disabled: boolean;
  onPress(): void;
}) {
  const { t } = useTranslation("sessions");
  const colors = useThemeColors();
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.option,
        { backgroundColor: colors.muted },
        (pressed || disabled) && styles.dimmed,
      ]}
    >
      <View style={styles.optionLine}>
        <Text style={[styles.optionLabel, { color: colors.foreground }]}>
          {option.label}
        </Text>
        {recommended ? (
          <Text style={[styles.note, { color: colors.mutedForeground }]}>
            {t("request.recommended")}
          </Text>
        ) : null}
      </View>
      {option.detail ? (
        <Text style={[styles.note, { color: colors.mutedForeground }]}>
          {option.detail}
        </Text>
      ) : null}
    </Pressable>
  );
}

function OtherAnswer({
  disabled,
  onCancel,
  onSubmit,
}: {
  disabled: boolean;
  onCancel(): void;
  onSubmit(text: string): void;
}) {
  const { t } = useTranslation("sessions");
  const colors = useThemeColors();
  const [text, setText] = useState("");
  return (
    <>
      <TextInput
        accessibilityLabel={t("request.otherPlaceholder")}
        autoFocus
        multiline
        onChangeText={setText}
        placeholder={t("request.otherPlaceholder")}
        placeholderTextColor={colors.mutedForeground}
        style={[
          styles.input,
          { borderColor: colors.input, color: colors.foreground },
        ]}
        testID="agent-request-answer"
        value={text}
      />
      <View style={styles.actions}>
        <ActionButton grow label={t("request.cancel")} onPress={onCancel} />
        <ActionButton
          grow
          disabled={disabled || text.trim() === ""}
          label={t("request.send")}
          onPress={() => onSubmit(text.trim())}
          variant="primary"
        />
      </View>
    </>
  );
}

/** One request with everything needed to answer it in place. */
export function AgentRequestCard({
  hostId,
  request,
  canResolve,
  onFailed,
  onResolved,
}: {
  hostId: string;
  request: AgentRequestRecord;
  canResolve: boolean;
  onFailed(): void;
  onResolved?(): void;
}) {
  const { t, i18n } = useTranslation("sessions");
  const colors = useThemeColors();
  const approvalLabel = useApprovalLabel();
  const [busy, setBusy] = useState(false);
  const [writing, setWriting] = useState(false);
  const approval = request.kind === "approval";
  const settle = async (
    outcome: AgentRequestOutcome,
    answer?: Partial<AgentRequestAnswer>,
  ) => {
    setBusy(true);
    try {
      await resolveAgentRequest(hostId, { id: request.id, outcome, answer });
      onResolved?.();
    } catch {
      onFailed();
    } finally {
      setBusy(false);
    }
  };
  const decline = (
    <ActionButton
      grow
      disabled={busy}
      label={approval ? t("request.deny") : t("request.decline")}
      onPress={() => void settle("declined")}
    />
  );

  let actions = (
    <View style={styles.actions}>
      {decline}
      {request.options.length === 0 ? (
        <ActionButton
          grow
          disabled={busy}
          label={t("request.done")}
          onPress={() => void settle("done")}
          variant="primary"
        />
      ) : null}
      {request.kind === "decision" ? (
        <ActionButton
          grow
          disabled={busy}
          label={t("request.other")}
          onPress={() => setWriting(true)}
        />
      ) : null}
    </View>
  );
  if (writing) {
    actions = (
      <OtherAnswer
        disabled={busy}
        onCancel={() => setWriting(false)}
        onSubmit={(text) => void settle("done", { text })}
      />
    );
  } else if (approval) {
    actions = (
      <View style={styles.stack}>
        {request.options.map((option, index) => (
          <ActionButton
            key={option.id}
            disabled={busy}
            label={approvalLabel(option)}
            onPress={() => void settle("done", { option: option.id })}
            variant={index === 0 ? "primary" : "secondary"}
          />
        ))}
        {decline}
      </View>
    );
  }

  return (
    <View style={styles.request} testID={`agent-request-${request.id}`}>
      <View style={styles.titleLine}>
        <View
          style={[
            styles.dot,
            { backgroundColor: colors.chatStatusPendingText },
          ]}
        />
        <Text style={[styles.title, { color: colors.foreground }]}>
          {request.title}
        </Text>
      </View>
      {request.detail ? (
        <Text
          numberOfLines={approval ? 12 : 8}
          style={[
            styles.detail,
            { color: colors.mutedForeground },
            approval && [styles.code, { backgroundColor: colors.muted }],
          ]}
        >
          {request.detail}
        </Text>
      ) : null}
      {request.reason ? (
        <Text style={[styles.detail, { color: colors.mutedForeground }]}>
          {t("request.reason", { reason: request.reason })}
        </Text>
      ) : null}
      {request.expiresAt ? (
        <Text style={[styles.note, { color: colors.mutedForeground }]}>
          {t("request.answerBy", {
            time: new Intl.DateTimeFormat(i18n.language, {
              dateStyle: "short",
              timeStyle: "short",
            }).format(new Date(request.expiresAt)),
          })}
        </Text>
      ) : null}
      {canResolve && !approval && !writing
        ? request.options.map((option) => (
            <OptionButton
              key={option.id}
              disabled={busy}
              onPress={() => void settle("done", { option: option.id })}
              option={option}
              recommended={option.id === request.recommended}
            />
          ))
        : null}
      {canResolve ? actions : null}
    </View>
  );
}

const styles = StyleSheet.create({
  request: { gap: space.sm },
  titleLine: { flexDirection: "row", alignItems: "center", gap: space.sm },
  dot: { width: 8, height: 8, borderRadius: 4 },
  title: { flex: 1, fontSize: 15, fontWeight: "600" },
  detail: { fontSize: 14, lineHeight: 20 },
  code: {
    fontFamily: MONO_FONT,
    fontSize: 13,
    lineHeight: 18,
    borderRadius: control.standard.radius,
    overflow: "hidden",
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  note: { fontSize: 13, lineHeight: 18 },
  option: {
    minHeight: control.standard.height,
    justifyContent: "center",
    gap: 2,
    borderRadius: control.standard.radius,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  optionLine: { flexDirection: "row", alignItems: "baseline", gap: space.sm },
  optionLabel: { flex: 1, fontSize: 15, fontWeight: "500" },
  input: {
    minHeight: 72,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: control.standard.radius,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    fontSize: 16,
    textAlignVertical: "top",
  },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  stack: { gap: space.sm },
  dimmed: { opacity: 0.5 },
});
