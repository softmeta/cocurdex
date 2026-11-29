import type { MemoryUpdateInput } from "@cocurdex/shared";
import { Brain } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { AppWorkbench } from "@/app/layout/app-workbench";
import { SidebarPanelHeader } from "@/app/layout/sidebar-panel-header";
import { AppSelect } from "@/components";
import {
  EmptyState,
  Input,
  ScrollArea,
  Text,
  ToggleGroup,
  ToggleGroupItem,
} from "@/components/ui";
import { usePersonalAgents } from "@/features/personal";
import { desktopApi } from "@/lib";
import { revalidateMemory, useMemoryStatus } from "../memory-queries";
import { MemoryEntryDetail } from "./memory-entry-detail";
import { filterMemories } from "./memory-library-groups";
import {
  MemoryLibraryList,
  type MemoryLibraryMode,
} from "./memory-library-list";
import {
  type MemoryScope,
  prefetchDeletedMemoryEntry,
  prefetchMemoryEntry,
  useDeletedMemories,
  useDeletedMemoryEntry,
  useMemoryCapabilities,
  useMemoryEntry,
  useMemoryHistory,
  useMemoryLibrary,
  useMemoryRevision,
} from "./memory-library-queries";

const MIN_DETAIL_WIDTH_PX = 280;

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function isLibraryMode(value: string): value is MemoryLibraryMode {
  return value === "diary" || value === "tree" || value === "deleted";
}

export function MemoryLibraryView() {
  const { t } = useTranslation(["memory", "personal"]);
  const { data: status } = useMemoryStatus();
  const { data: revision = null } = useMemoryRevision();
  const { data: capabilities } = useMemoryCapabilities();
  const { agents } = usePersonalAgents();
  const [scope, setScope] = useState<MemoryScope>("all");
  const [mode, setMode] = useState<MemoryLibraryMode>("diary");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedDeletedId, setSelectedDeletedId] = useState<string | null>(
    null,
  );
  const canHistory = capabilities?.history ?? false;
  const canRestore = capabilities?.restore ?? false;
  const canListDeleted = canHistory && canRestore;
  const library = useMemoryLibrary(scope, revision);
  const deleted = useDeletedMemories(
    mode === "deleted" && canListDeleted,
    revision,
  );
  const showingDeleted = mode === "deleted" && canListDeleted;
  const entry = useMemoryEntry(selectedId, revision);
  const deletedEntry = useDeletedMemoryEntry(
    showingDeleted ? selectedDeletedId : null,
    revision,
  );
  const entryHistory = useMemoryHistory(
    selectedId,
    selectedId !== null && canHistory,
    revision,
  );
  const entries = filterMemories(library.data?.items ?? [], query);
  const ready = Boolean(status?.settings.enabled && status.available);
  const libraryError = ready ? library.data?.error : null;

  const scopeOptions = [
    { value: "all", label: t("library.scope.all") },
    { value: "me", label: t("library.scope.me") },
    ...agents.map((agent) => ({
      value: `agent:${agent.id}`,
      label: agent.role.name,
    })),
  ];

  const restore = async (id: string) => {
    try {
      await desktopApi.restoreMemory(id);
      setSelectedId(id);
      setSelectedDeletedId(null);
      setMode("diary");
      await revalidateMemory();
    } catch (error) {
      toast.error(t("library.restoreFailed"), {
        description: errorText(error),
      });
    }
  };

  const forget = async (id: string) => {
    try {
      await desktopApi.forgetMemory(id);
      setSelectedId(null);
      toast(t("library.forgotten"), {
        action: canRestore
          ? { label: t("library.undo"), onClick: () => void restore(id) }
          : undefined,
      });
      await revalidateMemory();
    } catch (error) {
      toast.error(t("library.forgetFailed"), { description: errorText(error) });
    }
  };

  const save = async (input: MemoryUpdateInput) => {
    await desktopApi.updateMemory(input);
    await revalidateMemory();
  };

  const listed = library.data?.items.find((item) => item.id === selectedId);
  const selected = entry.data ?? listed ?? null;
  const isFullEntry = Boolean(entry.data);
  const deletedRow = deleted.data?.find(
    (row) => row.entryId === selectedDeletedId,
  );
  let detail: ReactNode = null;
  const shownDeleted = deletedEntry.data;
  if (showingDeleted) {
    detail = shownDeleted ? (
      <MemoryEntryDetail
        canEdit={false}
        canForget={false}
        deleted={{
          at: deletedRow?.at ?? null,
          onRestore: () => void restore(shownDeleted.id),
        }}
        entry={shownDeleted}
        history={null}
        key={`deleted:${shownDeleted.id}`}
        loaded
        onForget={() => {}}
        onSave={save}
      />
    ) : null;
    if (!selectedDeletedId) {
      detail = (
        <div className="flex flex-1 items-center justify-center p-6">
          <EmptyState
            icon={<Brain />}
            title={t("library.pickDeleted")}
            description={t("library.pickDeletedDescription")}
          />
        </div>
      );
    }
  } else if (selected) {
    detail = (
      <MemoryEntryDetail
        canEdit={capabilities?.update ?? false}
        loaded={isFullEntry}
        canForget={capabilities?.forget ?? false}
        entry={selected}
        history={entryHistory.data ?? null}
        key={`${selected.id}:${selected.updatedAt ?? ""}:${isFullEntry}`}
        onForget={() => void forget(selected.id)}
        onSave={save}
      />
    );
  } else if (!selectedId) {
    detail = (
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          icon={<Brain />}
          title={t("library.pick")}
          description={t("library.pickDescription")}
        />
      </div>
    );
  }

  if (status && !ready) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          icon={<Brain />}
          title={t("library.off")}
          description={t("library.offDescription")}
        />
      </div>
    );
  }

  return (
    <AppWorkbench
      app="memory"
      ariaLabel={t("library.label")}
      contentMinWidth={MIN_DETAIL_WIDTH_PX}
      sidebarResizeLabel={t("library.resize")}
      sidebar={
        <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col gap-2 px-2 pb-2">
          <SidebarPanelHeader title={t("library.label")} />
          {capabilities?.partitions ? (
            <AppSelect
              options={scopeOptions}
              triggerAriaLabel={t("library.scope.label")}
              value={scope}
              onValueChange={(value) => {
                setScope(value as MemoryScope);
                setSelectedId(null);
              }}
            />
          ) : null}
          <Input
            aria-label={t("library.search")}
            placeholder={t("library.search")}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <ToggleGroup
            spacing={0.5}
            type="single"
            value={mode}
            variant="segmented"
            onValueChange={(value) => {
              if (isLibraryMode(value)) setMode(value);
            }}
          >
            <ToggleGroupItem value="diary">
              {t("library.mode.diary")}
            </ToggleGroupItem>
            <ToggleGroupItem value="tree">
              {t("library.mode.tree")}
            </ToggleGroupItem>
            {canListDeleted ? (
              <ToggleGroupItem value="deleted">
                {t("library.mode.deleted")}
              </ToggleGroupItem>
            ) : null}
          </ToggleGroup>
          <ScrollArea className="min-h-0 flex-1">
            {library.data ? (
              <MemoryLibraryList
                entries={entries}
                deleted={deleted.data ?? []}
                mode={mode}
                selectedId={showingDeleted ? selectedDeletedId : selectedId}
                onIntent={(id) =>
                  showingDeleted
                    ? prefetchDeletedMemoryEntry(id, revision)
                    : prefetchMemoryEntry(id, revision, canHistory)
                }
                onSelect={showingDeleted ? setSelectedDeletedId : setSelectedId}
              />
            ) : null}
          </ScrollArea>
          {libraryError ? (
            <Text className="px-2" size="meta" tone="destructive">
              {libraryError}
            </Text>
          ) : null}
        </div>
      }
    >
      {detail}
    </AppWorkbench>
  );
}
