import type { SessionRecord } from "@cocurdex/shared";
import { atom, useAtomValue, useSetAtom } from "jotai";
import { atomWithRefresh, unwrap } from "jotai/utils";
import { Archive, ArchiveRestore, Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { AppConfirmDialog } from "@/components";
import {
  Button,
  EmptyState,
  IconButton,
  Input,
  Spinner,
  Text,
} from "@/components/ui";
import {
  AgentIconLabel,
  deleteSessionAtom,
  getAgentDisplayLabel,
  upsertSessionAtom,
} from "@/features/sessions";
import { workspacesAtom } from "@/features/workspaces";
import { desktopApi } from "@/lib";

type ArchiveResult =
  | { state: "loading" }
  | { state: "hasError" }
  | { state: "hasData"; data: SessionRecord[] };

export function ArchivedSessionsPanel() {
  const { t, i18n } = useTranslation("settings");
  const [query, setQuery] = useState("");
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [archiveAtoms] = useState(() => {
    const source = atomWithRefresh(() => desktopApi.listArchivedSessions());
    const settled = unwrap(source);
    const result = atom((get): ArchiveResult => {
      try {
        const data = get(settled);
        return data ? { state: "hasData", data } : { state: "loading" };
      } catch {
        return { state: "hasError" };
      }
    });
    return { source, result };
  });
  const result = useAtomValue(archiveAtoms.result);
  const refresh = useSetAtom(archiveAtoms.source);
  const upsertSession = useSetAtom(upsertSessionAtom);
  const dropSession = useSetAtom(deleteSessionAtom);
  const [pendingDelete, setPendingDelete] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const workspaces = useAtomValue(workspacesAtom);

  async function restore(sessionId: string) {
    if (pendingId) {
      return;
    }
    setPendingId(sessionId);
    try {
      const restored = await desktopApi.restoreSession({ sessionId });
      for (const session of restored) {
        upsertSession(session);
      }
      refresh();
      if (restored.length > 0) {
        toast.success(t("archive.restored"));
      }
    } catch {
      toast.error(t("archive.restoreFailed"));
    } finally {
      setPendingId(null);
    }
  }

  async function remove(sessionId: string) {
    if (pendingId) {
      return;
    }
    setPendingId(sessionId);
    try {
      await desktopApi.deleteSession({ sessionId });
      dropSession({ sessionId });
      refresh();
      toast.success(t("archive.deleted"));
    } catch {
      toast.error(t("archive.deleteFailed"));
    } finally {
      setPendingId(null);
    }
  }

  if (result.state === "loading") {
    return (
      <div
        className="flex min-h-0 flex-1 items-center justify-center gap-2 py-10"
        role="status"
      >
        <Spinner className="size-4" />
        <Text tone="muted">{t("archive.loading")}</Text>
      </div>
    );
  }
  if (result.state === "hasError") {
    return (
      <EmptyState
        className="min-h-0 flex-1"
        title={t("archive.loadFailed")}
        action={
          <Button variant="outline" onClick={() => refresh()}>
            {t("archive.retry")}
          </Button>
        }
      />
    );
  }

  const sessions = result.data;
  const archivedIds = new Set(sessions.map((session) => session.id));
  const search = query.trim().toLocaleLowerCase();
  const visible = sessions.filter((session) => {
    if (session.parentSessionId && archivedIds.has(session.parentSessionId)) {
      return false;
    }
    const workspace = workspaces.find(
      (item) => item.id === session.workspaceId,
    );
    return [
      session.title,
      workspace?.name,
      getAgentDisplayLabel(session.agentType),
    ].some((value) => value?.toLocaleLowerCase().includes(search));
  });
  const dateFormat = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: "medium",
    timeStyle: "short",
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <Text as="p" className="shrink-0" tone="muted">
        {t("archive.description")}
      </Text>
      {sessions.length > 0 ? (
        <Input
          aria-label={t("archive.search")}
          className="shrink-0"
          placeholder={t("archive.search")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      ) : null}
      {visible.length === 0 ? (
        <EmptyState
          className="min-h-0 flex-1"
          icon={<Archive className="size-4" />}
          title={query.trim() ? t("archive.noResults") : t("archive.empty")}
        />
      ) : (
        <ul className="flex min-h-0 flex-1 flex-col divide-y divide-border overflow-y-auto">
          {visible.map((session) => {
            const workspace = workspaces.find(
              (item) => item.id === session.workspaceId,
            );
            const isPending = pendingId === session.id;
            return (
              <li key={session.id} className="flex items-center gap-4 py-4">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <Text weight="medium" truncate title={session.title}>
                    {session.title}
                  </Text>
                  <Text
                    size="meta"
                    tone="muted"
                    className="flex min-w-0 items-center gap-1"
                  >
                    {workspace?.name ? (
                      <span className="shrink truncate">
                        {workspace.name} ·
                      </span>
                    ) : null}
                    <AgentIconLabel agentId={session.agentType}>
                      {getAgentDisplayLabel(session.agentType)}
                    </AgentIconLabel>
                  </Text>
                  <Text size="meta" tone="muted">
                    {t("archive.archivedOn", {
                      date: dateFormat.format(
                        new Date(session.archivedAt ?? session.updatedAt),
                      ),
                    })}
                  </Text>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={pendingId !== null}
                  onClick={() => void restore(session.id)}
                  aria-label={t("archive.restoreNamed", {
                    title: session.title,
                  })}
                >
                  {isPending ? (
                    <Spinner className="size-4" />
                  ) : (
                    <ArchiveRestore className="size-4" />
                  )}
                  {t("archive.restore")}
                </Button>
                <IconButton
                  variant="destructive"
                  size="sm"
                  disabled={pendingId !== null}
                  onClick={() =>
                    setPendingDelete({ id: session.id, title: session.title })
                  }
                  aria-label={t("archive.deleteNamed", {
                    title: session.title,
                  })}
                >
                  <Trash2 className="size-4" />
                </IconButton>
              </li>
            );
          })}
        </ul>
      )}
      <AppConfirmDialog
        open={pendingDelete !== null}
        variant="destructive"
        title={t("archive.deleteConfirm.title", {
          title: pendingDelete?.title ?? "",
        })}
        description={t("archive.deleteConfirm.description")}
        cancelLabel={t("archive.deleteConfirm.cancel")}
        confirmLabel={t("archive.deleteConfirm.confirm")}
        onOpenChange={(open) => {
          if (!open) {
            setPendingDelete(null);
          }
        }}
        onConfirm={() => {
          if (pendingDelete) {
            void remove(pendingDelete.id);
          }
        }}
      />
    </div>
  );
}
