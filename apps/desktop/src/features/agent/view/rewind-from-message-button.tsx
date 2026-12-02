import type { MessageRecord, RewindSessionResult } from "@cocurdex/shared";
import { supportsRewind } from "@cocurdex/shared";
import { useAtomValue, useSetAtom } from "jotai";
import { selectAtom } from "jotai/utils";
import { Undo2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { AppConfirmDialog } from "@/components";
import { Button } from "@/components/ui";
import {
  replaceComposerDraftAtom,
  sessionComposerDraftKey,
} from "@/features/composer";
import { sessionsAtom } from "@/features/sessions";
import { desktopApi } from "@/lib";

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function blockedFiles(
  result: Exclude<RewindSessionResult, { status: "rewound" }>,
) {
  return result.files
    .filter((file) => file.status !== "restored")
    .map((file) => file.path)
    .join(", ");
}

export function RewindFromMessageButton({
  message,
}: {
  message: MessageRecord;
}) {
  const { t } = useTranslation("agent");
  const [confirming, setConfirming] = useState(false);
  const replaceDraft = useSetAtom(replaceComposerDraftAtom);
  const rewindableAtom = useMemo(
    () =>
      selectAtom(sessionsAtom, (sessions) => {
        const session = sessions.find((item) => item.id === message.sessionId);
        return Boolean(
          session &&
            !session.archivedAt &&
            session.status !== "running" &&
            supportsRewind(session.agentType),
        );
      }),
    [message.sessionId],
  );
  const rewindable = useAtomValue(rewindableAtom);
  if (!rewindable) return null;

  const rewind = async () => {
    try {
      const result = await desktopApi.rewindSession({
        sessionId: message.sessionId,
        messageId: message.id,
      });
      if (result.status !== "rewound") {
        toast.error(t("rewind.blocked"), {
          description: blockedFiles(result),
        });
        return;
      }
      replaceDraft({
        key: sessionComposerDraftKey(message.sessionId),
        draft: {
          attachments: result.attachments,
          mentions: [],
          nodes: result.prompt ? [{ type: "text", value: result.prompt }] : [],
          text: result.prompt,
        },
      });
    } catch (error) {
      toast.error(t("rewind.failed"), { description: errorMessage(error) });
    }
  };

  const label = t("rewind.action");
  return (
    <>
      <Button
        aria-label={label}
        className="size-6 text-chat-fg-muted hover:bg-transparent hover:text-chat-fg"
        onClick={() => setConfirming(true)}
        size="icon-xs"
        title={label}
        type="button"
        variant="ghost"
      >
        <Undo2 className="size-3.5" />
      </Button>
      <AppConfirmDialog
        cancelLabel={t("rewind.cancel")}
        confirmLabel={t("rewind.confirm")}
        description={t("rewind.description")}
        onConfirm={() => void rewind()}
        onOpenChange={setConfirming}
        open={confirming}
        title={t("rewind.title")}
        variant="destructive"
      />
    </>
  );
}
