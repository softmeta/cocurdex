import { useAtomValue, useSetAtom } from "jotai";
import { FolderOpen } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button, Text } from "@/components/ui";
import {
  activeWorkspaceIdAtom,
  selectWorkspaceAtom,
  WorkspacePicker,
  workspacesAtom,
} from "@/features/workspaces";
import {
  OnboardingFooter,
  OnboardingStepFrame,
} from "../onboarding-step-frame";

export function WorkspaceStep({
  onBack,
  onNext,
  onOpenWorkspace,
}: {
  onBack(): void;
  onNext(): void;
  onOpenWorkspace(): void;
}) {
  const { t } = useTranslation("onboarding");
  const workspaces = useAtomValue(workspacesAtom);
  const activeWorkspaceId = useAtomValue(activeWorkspaceIdAtom);
  const selectWorkspace = useSetAtom(selectWorkspaceAtom);
  const activeWorkspace =
    workspaces.find((workspace) => workspace.id === activeWorkspaceId) ?? null;

  return (
    <OnboardingStepFrame
      description={t("workspace.description")}
      footer={
        <OnboardingFooter
          nextLabel={activeWorkspace ? undefined : t("action.later")}
          onBack={onBack}
          onNext={onNext}
        />
      }
      title={t("workspace.title")}
    >
      <div className="flex flex-col items-start gap-2">
        {activeWorkspace ? (
          <WorkspacePicker
            activeWorkspaceId={activeWorkspaceId}
            appearance="outline"
            onOpenWorkspace={onOpenWorkspace}
            onSelectWorkspace={selectWorkspace}
            workspaceName={activeWorkspace.name}
            workspaces={workspaces}
          />
        ) : (
          <Button onClick={onOpenWorkspace} type="button">
            <FolderOpen className="size-4" />
            {t("action.openFolder")}
          </Button>
        )}
        <Text size="meta" tone="muted">
          {t("action.openFolderHint")}
        </Text>
      </div>
    </OnboardingStepFrame>
  );
}
