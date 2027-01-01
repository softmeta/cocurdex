import type { WorkCleanupBlocker } from "@cocurdex/shared";
import { FolderGit2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button, Text } from "@/components/ui";
import { useWorkCleanup } from "@/features/personal";
import { openSettings } from "@/features/settings";

function useBlockerLabel() {
  const { t } = useTranslation("personal");
  const labels: Record<WorkCleanupBlocker, string> = {
    "in-use": t("cleanup.blocker.inUse"),
    "taken-over": t("cleanup.blocker.takenOver"),
    shared: t("cleanup.blocker.shared"),
    uncommitted: t("cleanup.blocker.uncommitted"),
    unpushed: t("cleanup.blocker.unpushed"),
    unmerged: t("cleanup.blocker.unmerged"),
    unknown: t("cleanup.blocker.unknown"),
  };
  return (blocker: WorkCleanupBlocker) => labels[blocker];
}

/** Worktrees that finished work left behind. Removing one stays the user's own step. */
export function WorkCleanup() {
  const { t, i18n } = useTranslation("personal");
  const { data: items } = useWorkCleanup();
  const blocker = useBlockerLabel();
  if (!items) return null;
  if (items.length === 0) {
    return (
      <Text className="px-2.5 py-2" size="meta" tone="muted">
        {t("cleanup.empty")}
      </Text>
    );
  }
  const list = new Intl.ListFormat(i18n.language, { type: "conjunction" });
  return (
    <>
      {items.map((item) => (
        <div
          className="flex items-start gap-2 px-2.5 py-2"
          data-item-path={item.path}
          key={item.path}
        >
          <FolderGit2 className="mt-0.5 size-3.5 shrink-0" />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate text-body">
              {item.branch ?? item.path}
            </span>
            <Text className="break-words" size="meta" tone="muted">
              {item.removable
                ? t("cleanup.removable")
                : t("cleanup.keep", {
                    reasons: list.format(item.blockers.map(blocker)),
                  })}
            </Text>
          </span>
        </div>
      ))}
      <div className="px-2.5 py-1.5">
        <Button
          onClick={() => openSettings("worktrees")}
          size="sm"
          variant="outline"
        >
          {t("cleanup.manage")}
        </Button>
      </div>
    </>
  );
}
