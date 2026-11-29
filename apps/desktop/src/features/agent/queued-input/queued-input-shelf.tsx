import {
  isDocumentAttachment,
  isImageAttachment,
  stripPeerEnvelope,
} from "@cocurdex/shared";
import {
  ChevronDown,
  CornerDownLeft,
  FileText,
  Image as ImageIcon,
  ListEnd,
  MoreHorizontal,
  Pencil,
  Play,
  SendHorizontal,
  Trash2,
} from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
  Text,
} from "@/components/ui";
import { cn } from "@/lib";
import { messageOriginLabel } from "../view/message-origin-label";
import type { QueuedAgentInputItem } from "./queued-input-store";

interface QueuedInputShelfProps {
  isRunning: boolean;
  items: QueuedAgentInputItem[];
  canSteerQueuedInput: boolean;
  onDelete(item: QueuedAgentInputItem): Promise<void>;
  onSendNow(item: QueuedAgentInputItem): Promise<void>;
  onSteer(item: QueuedAgentInputItem): Promise<void>;
  /** The queued message the composer is editing, if any. */
  editingMessageId?: string | null;
  onEdit(item: QueuedAgentInputItem): void;
  onResume?(sessionId: string): Promise<void>;
}

interface QueuedInputRowProps
  extends Omit<QueuedInputShelfProps, "items" | "onResume"> {
  item: QueuedAgentInputItem;
}

function QueuedInputRow({
  isRunning,
  item,
  canSteerQueuedInput,
  onDelete,
  onSendNow,
  onSteer,
  editingMessageId,
  onEdit,
}: QueuedInputRowProps) {
  const { t } = useTranslation("agent");
  const editing = editingMessageId === item.messageId;
  const editRequested = useRef(false);
  const [pendingAction, setPendingAction] = useState<
    "delete" | "sendNow" | "steer" | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const imageCount = item.message.attachments.filter(isImageAttachment).length;
  const documentCount =
    item.message.attachments.filter(isDocumentAttachment).length;

  const runAction = async (
    action: NonNullable<typeof pendingAction>,
    callback: () => Promise<void>,
  ) => {
    setPendingAction(action);
    setError(null);
    try {
      await callback();
    } catch (actionError) {
      setError(
        actionError instanceof Error
          ? actionError.message
          : t("queue.actionFailed"),
      );
    } finally {
      setPendingAction(null);
    }
  };

  return (
    <div className={cn("group min-w-0", editing && "bg-chat-surface-subtle")}>
      <div className="flex min-w-0 items-center gap-1.5 px-2 py-1.5">
        <span className="flex shrink-0 items-center gap-1 text-chat-fg-subtle">
          {editing ? (
            <Pencil aria-hidden="true" className="size-4" />
          ) : (
            <ListEnd aria-hidden="true" className="size-4" />
          )}
          <Text size="meta">
            {editing ? t("queue.editingStatus") : t("queue.status")}
          </Text>
        </span>
        {imageCount > 0 ? (
          <span className="flex shrink-0 items-center gap-1 text-chat-fg-subtle">
            <ImageIcon aria-hidden="true" className="size-3.5" />
            <Text size="meta">{imageCount}</Text>
          </span>
        ) : null}
        {documentCount > 0 ? (
          <span className="flex shrink-0 items-center gap-1 text-chat-fg-subtle">
            <FileText aria-hidden="true" className="size-3.5" />
            <Text size="meta">{documentCount}</Text>
          </span>
        ) : null}
        {item.message.origin ? (
          <Text
            className="max-w-48 shrink-0 text-chat-fg-muted"
            size="meta"
            truncate
          >
            {messageOriginLabel(t, item.message.origin)}
          </Text>
        ) : null}
        <Text className="min-w-0 flex-1 text-chat-fg" size="body" truncate>
          {item.message.origin
            ? stripPeerEnvelope(item.message.content)
            : item.message.content}
        </Text>
        {canSteerQueuedInput ? (
          <Button
            disabled={pendingAction !== null}
            onClick={() => {
              void runAction("steer", () => onSteer(item));
            }}
            size="sm"
            variant="ghost"
          >
            <CornerDownLeft className="size-3.5" />
            {t("queue.steer")}
          </Button>
        ) : null}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton
              aria-label={t("queue.moreActions")}
              disabled={pendingAction !== null}
              size="sm"
            >
              <MoreHorizontal className="size-4" />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="w-max"
            finalFocus={() => {
              const returnFocus = !editRequested.current;
              editRequested.current = false;
              return returnFocus;
            }}
          >
            {!isRunning ? (
              <DropdownMenuItem
                onClick={() => {
                  void runAction("sendNow", () => onSendNow(item));
                }}
              >
                <SendHorizontal className="size-4" />
                {t("queue.sendNow")}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              disabled={editing}
              onClick={() => {
                setError(null);
                editRequested.current = true;
                onEdit(item);
              }}
            >
              <Pencil className="size-4" />
              {t("queue.edit")}
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                void runAction("delete", () => onDelete(item));
              }}
              variant="destructive"
            >
              <Trash2 className="size-4" />
              {t("queue.delete")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {error ? (
        <Text as="p" className="px-8 pb-1.5" size="meta" tone="destructive">
          {error}
        </Text>
      ) : null}
    </div>
  );
}

function QueuedInputResumeRow({ onResume }: { onResume(): Promise<void> }) {
  const { t } = useTranslation("agent");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const resume = async () => {
    setPending(true);
    setError(null);
    try {
      await onResume();
    } catch (resumeError) {
      setError(
        resumeError instanceof Error
          ? resumeError.message
          : t("queue.actionFailed"),
      );
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-center gap-1.5 px-2 py-1.5">
        <Text className="min-w-0 flex-1 text-chat-fg-subtle" size="meta">
          {t("queue.paused")}
        </Text>
        <Button
          disabled={pending}
          onClick={() => {
            void resume();
          }}
          size="sm"
          variant="ghost"
        >
          <Play className="size-3.5" />
          {t("queue.resume")}
        </Button>
      </div>
      {error ? (
        <Text as="p" className="px-2 pb-1.5" size="meta" tone="destructive">
          {error}
        </Text>
      ) : null}
    </div>
  );
}

export function QueuedInputShelf({
  items,
  onResume,
  ...rowProps
}: QueuedInputShelfProps) {
  const { t } = useTranslation("agent");
  const [collapsed, setCollapsed] = useState(false);
  const [firstItem] = items;
  if (!firstItem) return null;
  const showHeader = items.length > 1;
  const showRows = !showHeader || !collapsed;

  return (
    <section
      aria-label={t("queue.label")}
      className="max-h-44 overflow-y-auto rounded-card border border-chat-border-soft bg-chat-surface-raised shadow-chat-soft divide-y divide-chat-border-soft"
    >
      {onResume ? (
        <QueuedInputResumeRow onResume={() => onResume(firstItem.sessionId)} />
      ) : null}
      {showHeader ? (
        <button
          aria-expanded={!collapsed}
          className="group/header flex w-full items-center gap-1.5 px-2 py-1.5 text-start text-chat-fg-subtle"
          onClick={() => setCollapsed(!collapsed)}
          type="button"
        >
          <ListEnd aria-hidden="true" className="size-4 shrink-0" />
          <Text size="meta">{t("queue.label")}</Text>
          <Text className="tabular-nums" size="meta">
            {items.length}
          </Text>
          <ChevronDown
            className={cn(
              "size-3.5 shrink-0 transition-transform group-hover/header:text-chat-fg",
              collapsed && "-rotate-90",
            )}
          />
        </button>
      ) : null}
      {showRows
        ? items.map((item) => (
            <QueuedInputRow key={item.messageId} item={item} {...rowProps} />
          ))
        : null}
    </section>
  );
}
