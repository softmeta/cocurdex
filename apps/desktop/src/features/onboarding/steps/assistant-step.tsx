import {
  type AgentThinkingLevel,
  getThinkingLevelLabel,
  getThinkingLevelOptions,
  PERSONAL_AGENT_RUNTIME_ID,
  type PersonalAgentRecord,
  resolveThinkingLevel,
} from "@cocurdex/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import useSWR from "swr";
import { SettingRow, SettingsGroup } from "@/components/app";
import { Input, Text, ToggleGroup, ToggleGroupItem } from "@/components/ui";
import {
  personalApi,
  revalidatePersonalAgents,
  usePersonalAgents,
} from "@/features/personal";
import {
  getDefaultProviderModelValue,
  loadProviderModelOptions,
  ProviderModelMenu,
  parseProviderModelValue,
  providerModelCache,
} from "@/features/sessions";
import {
  OnboardingFooter,
  OnboardingStepFrame,
} from "../onboarding-step-frame";
import { rolePayloadOf, withAssistantChoices } from "./assistant-role";

function defaultAssistant(agents: PersonalAgentRecord[]) {
  return agents.find((agent) => agent.isDefault) ?? agents[0] ?? null;
}

export function AssistantStep({
  onBack,
  onNext,
}: {
  onBack(): void;
  onNext(): void;
}) {
  const { t } = useTranslation(["onboarding", "sessions"]);
  const { agents, loaded: agentsLoaded } = usePersonalAgents();
  const agentsLoading = !agentsLoaded;
  const existing = defaultAssistant(agents);
  const draft = useSWR(
    !agentsLoading && !existing ? "onboarding.assistantDraft" : null,
    () => personalApi.draft(),
    { revalidateOnFocus: false },
  );
  const models = useSWR(
    "onboarding.assistantModels",
    () =>
      loadProviderModelOptions(providerModelCache, PERSONAL_AGENT_RUNTIME_ID),
    { dedupingInterval: 0, revalidateOnFocus: false },
  );
  const baseRole = existing?.role ?? draft.data?.role ?? null;
  const items = models.data?.items ?? [];
  const [name, setName] = useState<string | null>(null);
  const [modelValue, setModelValue] = useState<string | null>(null);
  const [thinking, setThinking] = useState<AgentThinkingLevel | null>(null);
  const [saving, setSaving] = useState(false);

  const fallbackModelValue = models.data
    ? getDefaultProviderModelValue(
        PERSONAL_AGENT_RUNTIME_ID,
        items,
        models.data.defaultSelection,
        baseRole?.providerId && baseRole.modelId
          ? { providerId: baseRole.providerId, modelId: baseRole.modelId }
          : undefined,
      )
    : "";
  const currentModelValue = modelValue ?? fallbackModelValue;
  const parsedModel = parseProviderModelValue(currentModelValue);
  const selected = items.find(
    ({ provider, model }) =>
      provider.id === parsedModel?.providerId &&
      model.modelId === parsedModel.modelId,
  );
  const thinkingOptions = getThinkingLevelOptions({
    agentType: PERSONAL_AGENT_RUNTIME_ID,
    supportsReasoning: selected?.model.reasoning,
    thinkingLevelMapJson: selected?.model.thinkingLevelMapJson,
  });
  const currentThinking = resolveThinkingLevel(
    thinkingOptions,
    thinking ?? baseRole?.thinkingLevel ?? "default",
  );
  const currentName = name ?? baseRole?.name ?? "";
  const loading = agentsLoading || !models.data || (!existing && !draft.data);
  const noModel =
    !loading && (items.length === 0 || draft.data?.modelAvailable === false);

  const save = async () => {
    if (!baseRole || !selected) {
      onNext();
      return;
    }
    setSaving(true);
    try {
      const role = withAssistantChoices(rolePayloadOf(baseRole), {
        name: currentName,
        selected,
        thinkingLevel: currentThinking,
      });
      if (existing) {
        await personalApi.update({ id: existing.id, role });
      } else {
        await personalApi.create({
          role,
          userAddress: draft.data?.userAddress ?? null,
        });
      }
      await revalidatePersonalAgents();
      onNext();
    } catch (error) {
      toast.error(t("assistant.saveFailed"), {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setSaving(false);
    }
  };

  let nextLabel: string | undefined;
  if (noModel) nextLabel = t("action.later");
  else if (!existing) nextLabel = t("assistant.create");

  return (
    <OnboardingStepFrame
      description={t("assistant.description")}
      footer={
        <OnboardingFooter
          busy={saving}
          hint={noModel ? t("assistant.noModelHint") : null}
          nextDisabled={loading || (!noModel && !currentName.trim())}
          nextLabel={nextLabel}
          onBack={onBack}
          onNext={noModel ? onNext : () => void save()}
        />
      }
      title={t("assistant.title")}
    >
      {noModel ? (
        <Text size="body" tone="muted">
          {t("assistant.noModel")}
        </Text>
      ) : (
        <SettingsGroup>
          <SettingRow
            description={t("assistant.name.description")}
            title={t("assistant.name.title")}
          >
            <Input
              aria-label={t("assistant.name.title")}
              className="w-56"
              disabled={loading}
              value={currentName}
              onChange={(event) => setName(event.target.value)}
            />
          </SettingRow>
          <SettingRow
            description={t("assistant.model.description")}
            title={t("assistant.model.title")}
          >
            <ProviderModelMenu
              agentId={PERSONAL_AGENT_RUNTIME_ID}
              align="end"
              compatibleProviders={items}
              disabled={loading}
              isLoading={!models.data}
              value={currentModelValue}
              onChange={setModelValue}
            />
          </SettingRow>
          {thinkingOptions.length > 1 ? (
            <SettingRow
              description={t("assistant.thinking.description")}
              title={t("assistant.thinking.title")}
            >
              <ToggleGroup
                aria-label={t("assistant.thinking.title")}
                spacing={0.5}
                type="single"
                value={currentThinking ?? ""}
                variant="segmented"
                onValueChange={(value) => {
                  const option = thinkingOptions.find(
                    (item) => item.level === value,
                  );
                  if (option) setThinking(option.level);
                }}
              >
                {thinkingOptions.map((option) => (
                  <ToggleGroupItem key={option.level} value={option.level}>
                    {getThinkingLevelLabel(thinkingOptions, option.level) ??
                      t(`sessions:composer.thinkingLevels.${option.level}`)}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </SettingRow>
          ) : null}
        </SettingsGroup>
      )}
    </OnboardingStepFrame>
  );
}
