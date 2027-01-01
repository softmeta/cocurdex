import {
  ASSISTANT_QUEUE_LIMIT,
  type AssistantAutonomy,
  type PersonalAgentRecord,
  type PersonalAgentToolProfile,
} from "@cocurdex/shared";
import { ChevronRight } from "lucide-react";
import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { AppSelect } from "@/components";
import {
  Checkbox,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Field,
  FieldDescription,
  FieldLabel,
  Switch,
} from "@/components/ui";
import {
  getAgentRoles,
  subscribeAgentRoles,
} from "@/features/sessions/agent-role";

export type PersonaPolicy = Pick<
  PersonalAgentRecord,
  "autonomy" | "toolProfile" | "background" | "queueLimit" | "relayRoleIds"
>;

function useAutonomyLabels() {
  const { t } = useTranslation("personal");
  const labels: Record<AssistantAutonomy, [string, string]> = {
    ask: [t("autonomy.ask"), t("autonomy.askDescription")],
    balanced: [t("autonomy.balanced"), t("autonomy.balancedDescription")],
    auto: [t("autonomy.auto"), t("autonomy.autoDescription")],
    legacy: [t("autonomy.legacy"), t("autonomy.legacyDescription")],
  };
  return labels;
}

/** What the assistant may do by itself: only for one that exists, new ones start balanced. */
export function PersonaPolicyFields({
  ownRoleId,
  policy,
  onChange,
}: {
  ownRoleId: string;
  policy: PersonaPolicy;
  onChange(patch: Partial<PersonaPolicy>): void;
}) {
  const { t } = useTranslation("personal");
  const autonomy = useAutonomyLabels();
  const roles = useSyncExternalStore(subscribeAgentRoles, getAgentRoles).filter(
    (role) => role.id !== ownRoleId,
  );
  const levels: AssistantAutonomy[] = ["balanced", "ask", "auto", "legacy"];
  const profiles: Record<PersonalAgentToolProfile, string> = {
    delegated: t("autonomy.profileDelegated"),
    full: t("autonomy.profileFull"),
  };
  const limits = Array.from(
    { length: ASSISTANT_QUEUE_LIMIT.max - ASSISTANT_QUEUE_LIMIT.min + 1 },
    (_, index) => String(ASSISTANT_QUEUE_LIMIT.min + index),
  );
  const toggleRole = (id: string, on: boolean) =>
    onChange({
      relayRoleIds: on
        ? [...policy.relayRoleIds, id]
        : policy.relayRoleIds.filter((item) => item !== id),
    });
  return (
    <Collapsible className="flex flex-col gap-4">
      <CollapsibleTrigger className="group flex w-fit items-center gap-1 rounded-control font-medium text-body outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {t("autonomy.section")}
        <ChevronRight className="size-3.5 text-muted-foreground transition-transform group-data-panel-open:rotate-90 motion-reduce:transition-none rtl:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-4">
        <Field>
          <FieldLabel>{t("autonomy.label")}</FieldLabel>
          <AppSelect
            onValueChange={(value) =>
              onChange({ autonomy: value as AssistantAutonomy })
            }
            options={levels.map((level) => ({
              value: level,
              label: autonomy[level][0],
              description: autonomy[level][1],
            }))}
            triggerAriaLabel={t("autonomy.label")}
            triggerLabel={autonomy[policy.autonomy][0]}
            value={policy.autonomy}
          />
          <FieldDescription>{autonomy[policy.autonomy][1]}</FieldDescription>
        </Field>
        <Field>
          <FieldLabel>{t("autonomy.profile")}</FieldLabel>
          <AppSelect
            onValueChange={(value) =>
              onChange({ toolProfile: value as PersonalAgentToolProfile })
            }
            options={(["delegated", "full"] as const).map((profile) => ({
              value: profile,
              label: profiles[profile],
            }))}
            triggerAriaLabel={t("autonomy.profile")}
            value={policy.toolProfile}
          />
        </Field>
        <Field orientation="horizontal">
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <FieldLabel htmlFor="persona-background">
              {t("autonomy.background")}
            </FieldLabel>
            <FieldDescription>
              {t("autonomy.backgroundDescription")}
            </FieldDescription>
          </span>
          <Switch
            checked={policy.background}
            id="persona-background"
            onCheckedChange={(background) => onChange({ background })}
          />
        </Field>
        <Field>
          <FieldLabel>{t("autonomy.queueLimit")}</FieldLabel>
          <AppSelect
            onValueChange={(value) => onChange({ queueLimit: Number(value) })}
            options={limits.map((value) => ({ value, label: value }))}
            triggerAriaLabel={t("autonomy.queueLimit")}
            value={String(policy.queueLimit)}
          />
        </Field>
        {roles.length > 0 ? (
          <Field>
            <FieldLabel>{t("autonomy.relay")}</FieldLabel>
            <FieldDescription>
              {t("autonomy.relayDescription")}
            </FieldDescription>
            <div className="flex flex-col gap-2">
              {roles.map((role) => (
                // biome-ignore lint/a11y/noLabelWithoutControl: the checkbox inside is the control
                <label
                  className="flex items-center gap-2 text-body"
                  key={role.id}
                >
                  <Checkbox
                    checked={policy.relayRoleIds.includes(role.id)}
                    onCheckedChange={(on) => toggleRole(role.id, on === true)}
                  />
                  <span className="min-w-0 truncate">{role.name}</span>
                </label>
              ))}
            </div>
          </Field>
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  );
}
