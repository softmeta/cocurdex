import { useAtomValue, useSetAtom } from "jotai";
import { ShieldAlert } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Text } from "@/components/ui";
import { setWorkspaceTrustAtom, workspacesAtom } from "./workspace-store";

/**
 * Says that agents in a workspace the user has not trusted ask before commands and edits, and
 * lets the user trust it. Shows nothing for trusted workspaces and the app's own ones.
 */
export function WorkspaceTrustNotice({
  workspaceId,
}: {
  workspaceId: string | null | undefined;
}) {
  const { t } = useTranslation("sessions");
  const workspace = useAtomValue(workspacesAtom).find(
    (item) => item.id === workspaceId,
  );
  const setTrust = useSetAtom(setWorkspaceTrustAtom);
  const [pending, setPending] = useState(false);
  if (!workspace || workspace.trustedAt !== null) return null;

  const trust = async () => {
    setPending(true);
    try {
      await setTrust(workspace.id, true);
    } catch (error) {
      console.error("[workspaces] setWorkspaceTrust failed", error);
    } finally {
      setPending(false);
    }
  };

  return (
    <section
      aria-label={t("workspaceTrust.label")}
      className="flex min-w-0 items-center gap-1.5 rounded-control border border-chat-border-soft bg-chat-surface-raised py-1 ps-3 pe-1 shadow-chat-soft"
      data-workspace-id={workspace.id}
    >
      <ShieldAlert
        aria-hidden="true"
        className="size-3.5 shrink-0 text-chat-fg-subtle"
      />
      <Text className="min-w-0 flex-1 text-chat-fg-muted" size="meta">
        {t("workspaceTrust.description", { name: workspace.name })}
      </Text>
      <Button
        disabled={pending}
        onClick={() => void trust()}
        size="sm"
        variant="ghost"
      >
        {t("workspaceTrust.trust")}
      </Button>
    </section>
  );
}
