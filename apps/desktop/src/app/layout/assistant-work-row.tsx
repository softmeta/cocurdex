import { canHandBackWork, delegatedWorkStatus } from "@cocurdex/client-runtime";
import type { DelegatedWorkRecord } from "@cocurdex/shared";
import { Briefcase, Laptop } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import { desktopApi, requestDaemon } from "@/lib";
import { OverviewRow } from "./assistant-overview-sections";

function useWorkStatus(item: DelegatedWorkRecord) {
  const { t, i18n } = useTranslation("personal");
  const host = item.host?.name ?? "";
  switch (delegatedWorkStatus(item)) {
    case "hostOffline":
      return t("overview.hostOffline", { host });
    case "waitingOnHost":
      return t("overview.waitingOnHost", { host });
    case "waitingForYou":
      return t("overview.waitingForYou");
    case "queued":
      return t("overview.queued", { defaultValue: "Waiting for a free slot" });
    case "stalled":
      return t("overview.stalled", {
        defaultValue: "No activity since {{time}}",
        time: new Intl.DateTimeFormat(i18n.language, {
          timeStyle: "short",
        }).format(new Date(item.stalledSince ?? item.updatedAt)),
      });
    case "running":
      return t("overview.running", { defaultValue: "Running" });
    case "idle":
      return t("overview.idle", { defaultValue: "Idle" });
    case "completed":
      return t("overview.completed", { defaultValue: "Turn completed" });
    case "failed":
      return t("overview.failed", { defaultValue: "Failed" });
    case "cancelled":
      return t("overview.cancelled", { defaultValue: "Cancelled" });
    case "interrupted":
      return t("overview.interrupted", { defaultValue: "Interrupted" });
    case "archived":
      return t("overview.archived", { defaultValue: "Archived" });
  }
}

export function AssistantWorkRow({
  item,
  onOpenLocal,
  onChanged,
}: {
  item: DelegatedWorkRecord;
  onOpenLocal(sessionId: string): void;
  onChanged(): void;
}) {
  const { t } = useTranslation("personal");
  const status = useWorkStatus(item);
  const host = item.host;
  const place = host
    ? `${host.name} · ${item.workspaceName}`
    : item.workspaceName;
  const open = () => {
    if (!host) {
      onOpenLocal(item.sessionId);
      return;
    }
    if (!desktopApi.capabilities.remoteHostWindows) {
      toast.error(t("overview.remoteWindowUnavailable", { host: host.name }));
      return;
    }
    void desktopApi
      .openRemoteHostWindow({ hostId: host.id, sessionId: item.sessionId })
      .catch((error: unknown) =>
        toast.error(error instanceof Error ? error.message : String(error)),
      );
  };
  const handBack = async () => {
    try {
      await requestDaemon("personalAgent.work.handBack", {
        personaId: item.personaId,
        sessionId: item.sessionId,
      });
    } catch (error) {
      toast.error(
        t("overview.handBackFailed", {
          defaultValue: "The session could not be handed back",
        }),
        { description: error instanceof Error ? error.message : undefined },
      );
    }
    onChanged();
  };
  const details = [
    place,
    status,
    ...(item.userTookOver
      ? [t("overview.tookOver", { defaultValue: "You took over" })]
      : []),
  ];
  const row = (
    <OverviewRow
      sessionId={item.sessionId}
      title={item.title}
      detail={details.join(" · ")}
      icon={
        host ? (
          <Laptop className="size-3.5 shrink-0" />
        ) : (
          <Briefcase className="size-3.5 shrink-0" />
        )
      }
      onClick={open}
    />
  );
  if (!canHandBackWork(item)) return row;
  return (
    <div className="flex items-center gap-1">
      <div className="min-w-0 flex-1">{row}</div>
      <Button size="xs" variant="secondary" onClick={() => void handBack()}>
        {t("overview.handBack", { defaultValue: "Hand back" })}
      </Button>
    </div>
  );
}
