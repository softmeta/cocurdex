import type { MemoryEntry, MemoryHistoryEntry } from "@cocurdex/shared";
import { Brain } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  EmptyState,
  SidebarListRow,
  SidebarListRowLabel,
  Text,
} from "@/components/ui";
import { useScrollIntoViewWhenActive } from "@/lib/react-hooks";
import { buildMemoryTree, groupMemoriesByDay } from "./memory-library-groups";

export type MemoryLibraryMode = "diary" | "tree" | "deleted";

function formatDay(day: string | null, locale: string, undated: string) {
  if (!day) return undated;
  const [year, month, date] = day.split("-").map(Number);
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(
    new Date(year, month - 1, date),
  );
}

function formatDeletedAt(value: string | null, locale: string) {
  const time = value ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(time)) return "";
  return new Intl.DateTimeFormat(locale, {
    month: "numeric",
    day: "numeric",
  }).format(new Date(time));
}

function MemoryRow({
  id,
  title,
  meta,
  depth,
  active,
  onSelect,
  onIntent,
}: {
  id: string;
  title: string;
  meta?: string;
  depth: number;
  active: boolean;
  onSelect: () => void;
  onIntent: () => void;
}) {
  const scrollRef = useScrollIntoViewWhenActive<HTMLDivElement>(active);
  return (
    <SidebarListRow
      ref={scrollRef}
      isActive={active}
      data-memory-id={id}
      style={{ paddingInlineStart: `${0.5 + depth}rem` }}
      render={
        <button
          aria-current={active ? "true" : undefined}
          type="button"
          onClick={onSelect}
          onFocus={onIntent}
          onPointerEnter={onIntent}
        />
      }
    >
      <SidebarListRowLabel className="text-start">{title}</SidebarListRowLabel>
      {meta ? (
        <Text className="shrink-0" size="meta" tone="muted">
          {meta}
        </Text>
      ) : null}
    </SidebarListRow>
  );
}

function DayHeading({ children }: { children: string }) {
  return (
    <Text
      className="sticky top-0 z-10 bg-editor-shell px-2 pt-2 pb-1"
      data-window-sticky=""
      size="meta"
      tone="muted"
    >
      {children}
    </Text>
  );
}

export function MemoryLibraryList({
  mode,
  entries,
  deleted,
  selectedId,
  onSelect,
  onIntent,
}: {
  mode: MemoryLibraryMode;
  entries: MemoryEntry[];
  deleted: MemoryHistoryEntry[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onIntent: (id: string) => void;
}) {
  const { t, i18n } = useTranslation("memory");
  if (mode === "deleted") {
    if (deleted.length === 0) {
      return (
        <EmptyState
          icon={<Brain />}
          title={t("library.deletedEmpty")}
          description={t("library.deletedEmptyDescription")}
        />
      );
    }
    return (
      <ul aria-label={t("library.deleted")} className="flex flex-col">
        {deleted.map((row) => (
          <li key={row.entryId}>
            <MemoryRow
              active={row.entryId === selectedId}
              depth={0}
              id={row.entryId}
              meta={formatDeletedAt(row.at, i18n.language)}
              title={row.title ?? row.entryId}
              onIntent={() => onIntent(row.entryId)}
              onSelect={() => onSelect(row.entryId)}
            />
          </li>
        ))}
      </ul>
    );
  }

  if (entries.length === 0) {
    return (
      <EmptyState
        icon={<Brain />}
        title={t("library.empty")}
        description={t("library.emptyDescription")}
      />
    );
  }

  if (mode === "tree") {
    return (
      <ul aria-label={t("library.list")} className="flex flex-col">
        {buildMemoryTree(entries).map(({ entry, depth }) => (
          <li key={entry.id}>
            <MemoryRow
              active={entry.id === selectedId}
              depth={depth}
              id={entry.id}
              title={entry.title}
              onIntent={() => onIntent(entry.id)}
              onSelect={() => onSelect(entry.id)}
            />
          </li>
        ))}
      </ul>
    );
  }

  return (
    <ul aria-label={t("library.list")} className="flex flex-col">
      {groupMemoriesByDay(entries).map((group) => (
        <li className="flex flex-col" key={group.day ?? "undated"}>
          <DayHeading>
            {formatDay(group.day, i18n.language, t("library.undated"))}
          </DayHeading>
          {group.entries.map((entry) => (
            <MemoryRow
              active={entry.id === selectedId}
              depth={0}
              id={entry.id}
              title={entry.title}
              key={entry.id}
              onIntent={() => onIntent(entry.id)}
              onSelect={() => onSelect(entry.id)}
            />
          ))}
        </li>
      ))}
    </ul>
  );
}
