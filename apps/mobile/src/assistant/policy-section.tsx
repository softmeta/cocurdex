import {
  ASSISTANT_QUEUE_LIMIT,
  type AssistantAutonomy,
  type PersonalAgentRecord,
  type PersonalAgentToolProfile,
} from "@cocurdex/shared";
import { useTranslation } from "react-i18next";
import { useAgentRoles } from "@/agents";
import { ChoiceRow } from "@/session-runtime";
import { FormRow, FormSection, type OpenOptionSheet, SelectedMark } from "@/ui";

export type AssistantPolicy = Pick<
  PersonalAgentRecord,
  "autonomy" | "toolProfile" | "background" | "queueLimit" | "relayRoleIds"
>;

/** Null for a computer whose daemon does not know these settings yet. */
export function assistantPolicy(
  agent: PersonalAgentRecord | null,
): AssistantPolicy | null {
  if (!agent?.autonomy) return null;
  const { autonomy, toolProfile, background, queueLimit, relayRoleIds } = agent;
  return { autonomy, toolProfile, background, queueLimit, relayRoleIds };
}

/** What the assistant may do by itself. */
export function PolicySections({
  hostId,
  open,
  ownRoleId,
  policy,
  onChange,
}: {
  hostId: string;
  open: OpenOptionSheet;
  ownRoleId: string;
  policy: AssistantPolicy;
  onChange(patch: Partial<AssistantPolicy>): void;
}) {
  const { t } = useTranslation("assistant");
  const roles = (useAgentRoles(hostId).data ?? []).filter(
    (role) => role.id !== ownRoleId,
  );
  const levels: [AssistantAutonomy, string, string][] = [
    ["balanced", t("autonomy.balanced"), t("autonomy.balancedDescription")],
    ["ask", t("autonomy.ask"), t("autonomy.askDescription")],
    ["auto", t("autonomy.auto"), t("autonomy.autoDescription")],
    ["legacy", t("autonomy.legacy"), t("autonomy.legacyDescription")],
  ];
  const profiles: [PersonalAgentToolProfile, string][] = [
    ["delegated", t("autonomy.profileDelegated")],
    ["full", t("autonomy.profileFull")],
  ];
  const limits = Array.from(
    { length: ASSISTANT_QUEUE_LIMIT.max - ASSISTANT_QUEUE_LIMIT.min + 1 },
    (_, index) => ASSISTANT_QUEUE_LIMIT.min + index,
  );
  const toggleRole = (id: string) =>
    onChange({
      relayRoleIds: policy.relayRoleIds.includes(id)
        ? policy.relayRoleIds.filter((item) => item !== id)
        : [...policy.relayRoleIds, id],
    });
  return (
    <>
      <FormSection
        footer={levels.find(([level]) => level === policy.autonomy)?.[2]}
        title={t("autonomy.section")}
      >
        <ChoiceRow
          choices={levels.map(([level, label, supporting]) => ({
            key: level,
            label,
            supporting,
            selected: policy.autonomy === level,
            onPress: () => onChange({ autonomy: level }),
          }))}
          open={open}
          testIDPrefix="assistant-form-autonomy"
          title={t("autonomy.label")}
          unsetLabel=""
        />
        <ChoiceRow
          choices={profiles.map(([profile, label]) => ({
            key: profile,
            label,
            selected: policy.toolProfile === profile,
            onPress: () => onChange({ toolProfile: profile }),
          }))}
          open={open}
          testIDPrefix="assistant-form-tools"
          title={t("autonomy.profile")}
          unsetLabel=""
        />
        <ChoiceRow
          choices={limits.map((limit) => ({
            key: String(limit),
            label: String(limit),
            selected: policy.queueLimit === limit,
            onPress: () => onChange({ queueLimit: limit }),
          }))}
          open={open}
          testIDPrefix="assistant-form-queue-limit"
          title={t("autonomy.queueLimit")}
          unsetLabel=""
        />
      </FormSection>
      <FormSection>
        <FormRow
          onPress={() => onChange({ background: !policy.background })}
          selected={policy.background}
          supporting={t("autonomy.backgroundDescription")}
          testID="assistant-form-background"
          trailing={<SelectedMark selected={policy.background} />}
        >
          {t("autonomy.background")}
        </FormRow>
      </FormSection>
      {roles.length > 0 ? (
        <FormSection
          footer={t("autonomy.relayDescription")}
          title={t("autonomy.relay")}
        >
          {roles.map((role) => {
            const selected = policy.relayRoleIds.includes(role.id);
            return (
              <FormRow
                key={role.id}
                onPress={() => toggleRole(role.id)}
                selected={selected}
                testID={`assistant-form-relay-${role.id}`}
                trailing={<SelectedMark selected={selected} />}
              >
                {role.name}
              </FormRow>
            );
          })}
        </FormSection>
      ) : null}
    </>
  );
}
