import { canHandBackWork } from "@cocurdex/client-runtime";
import type { DelegatedWorkRecord } from "@cocurdex/shared";
import { Briefcase, Laptop } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import { desktopApi, requestDaemon } from "@/lib";
import { OverviewRow } from "./overview-section";
import { useWorkStatusLabel } from "./use-status-labels";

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
  const status = useWorkStatusLabel()(item);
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
      <Button size="xs" variant="outline" onClick={() => void handBack()}>
        {t("overview.handBack", { defaultValue: "Hand back" })}
      </Button>
    </div>
  );
}
