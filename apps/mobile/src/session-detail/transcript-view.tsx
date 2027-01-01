import type { ImageAttachment } from "@cocurdex/shared";
import { SymbolView } from "expo-symbols";
import type { TFunction } from "i18next";
import { memo, type Ref, useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import type { BubbleColors, RoleAvatarSource } from "@/agents";
import { MarkdownText } from "@/markdown";
import { scaledSize, useTextScale } from "@/preferences";
import { layout, space, type ThemeColors, useThemeColors } from "@/theme";
import type { TranscriptItem } from "./transcript";
import type { ActivityChild, CondensedItem } from "./transcript-activity";
import { type TranscriptHandle, TranscriptList } from "./transcript-list";

export type { TranscriptHandle } from "./transcript-list";

import { RemoteImage } from "@/connection";
import { type MenuAnchor, menuAnchor } from "@/ui";
import { ContextHandoffLine } from "./context-handoff-line";
import type { HandoffsByMessage } from "./context-handoffs";
import { ConversationRow } from "./conversation-rows";
import { DelegationReportLine } from "./delegation-line";
import { imageAttachmentRequest } from "./image-attachments";
import type { SessionPresentation } from "./live-run";
import {
  type PointedMessage,
  type PointedMessageKind,
  useMessageActions,
} from "./message-actions-menu";
import { PostedSourceLine } from "./posted-source-line";
import { TimeSeparator } from "./time-separator";
import { TurnActions } from "./turn-actions";
import { useActivityLabel } from "./use-activity-label";
import { useElapsedLabel } from "./use-elapsed-label";
import { useSettledLabel } from "./use-settled-label";
import { WorkingMark } from "./working-mark";

const BODY_SIZE = 16;
const BODY_LINE_HEIGHT = 24;

type ToolStatus = Extract<TranscriptItem, { kind: "tool" }>["status"];
type ActivityItem = Extract<CondensedItem, { kind: "activity" }>;
type OpenMessageActions = (
  message: PointedMessage,
  anchor: MenuAnchor,
  kind?: PointedMessageKind,
) => void;

export interface TranscriptActions {
  hostId: string;
  fileRoot: string | null | undefined;
  onOpenImage(attachment: ImageAttachment): void;
  onOpenTool(toolCallId: string): void;
  onFork: ((messageId: string) => void) | null;
  onAsk: ((message: PointedMessage) => void) | null;
  onRewind: ((messageId: string) => void) | null;
  assistantRole?: RoleAvatarSource | null;
  handoffs?: HandoffsByMessage;
}

const IMAGE_ASPECT = { min: 0.5, max: 2 } as const;

function imageAspect(attachment: ImageAttachment) {
  if (attachment.width <= 0 || attachment.height <= 0) return 1;
  const ratio = attachment.width / attachment.height;
  return Math.min(IMAGE_ASPECT.max, Math.max(IMAGE_ASPECT.min, ratio));
}

function UserImages({
  images,
  actions,
  colors,
}: {
  images: readonly ImageAttachment[];
  actions: TranscriptActions;
  colors: ThemeColors;
}) {
  return images.map((image) => (
    <Pressable
      key={image.id}
      accessibilityRole="imagebutton"
      accessibilityLabel={image.name}
      onPress={() => actions.onOpenImage(image)}
      style={[styles.image, { aspectRatio: imageAspect(image) }]}
    >
      <RemoteImage
        hostId={actions.hostId}
        request={imageAttachmentRequest(image)}
        style={[styles.imageFill, { backgroundColor: colors.muted }]}
      />
    </Pressable>
  ));
}

function ToolStatusIcon({
  status,
  colors,
}: {
  status: ToolStatus;
  colors: ThemeColors;
}) {
  if (status === "pending" || status === "in_progress") {
    return (
      <View style={styles.iconSlot}>
        <View style={[styles.ring, { borderColor: colors.brandMark }]} />
      </View>
    );
  }
  const failed = status === "failed";
  return (
    <SymbolView
      name={
        failed
          ? { ios: "xmark", android: "close" }
          : { ios: "checkmark", android: "check" }
      }
      size={14}
      tintColor={failed ? colors.destructive : colors.mutedForeground}
      style={styles.iconSlot}
    />
  );
}

function toolStatusLabel(status: ToolStatus, t: TFunction<"sessions">) {
  if (status === "completed") return t("tool.completed");
  if (status === "failed") return t("tool.failed");
  return t("tool.running");
}

function ToolRow({
  item,
  colors,
  onOpen,
}: {
  item: Extract<TranscriptItem, { kind: "tool" }>;
  colors: ThemeColors;
  onOpen(): void;
}) {
  const { t } = useTranslation("sessions");
  const label = item.detail ? `${item.title} ${item.detail}` : item.title;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityValue={{ text: toolStatusLabel(item.status, t) }}
      onPress={onOpen}
      style={styles.tool}
      testID={`transcript-tool-${item.id}`}
    >
      <ToolStatusIcon status={item.status} colors={colors} />
      <Text
        numberOfLines={1}
        style={[styles.toolText, { color: colors.mutedForeground }]}
      >
        {item.title}
        {item.detail ? (
          <Text
            style={[styles.toolDetail, { color: colors.foreground }]}
          >{` ${item.detail}`}</Text>
        ) : null}
      </Text>
      <SymbolView
        name={{ ios: "chevron.right", android: "chevron_right" }}
        size={12}
        tintColor={colors.mutedForeground}
      />
    </Pressable>
  );
}

function LiveActivityLabel({
  item,
  label,
  colors,
}: {
  item: ActivityItem;
  label: string;
  colors: ThemeColors;
}) {
  const elapsed = useElapsedLabel(item.startedAt);
  const tool = item.items.findLast(
    (child) => child.kind === "tool" && child.status === "in_progress",
  );
  const wanted =
    tool?.kind === "tool"
      ? { title: tool.title, detail: tool.detail }
      : { title: label, detail: null };
  const shown = useSettledLabel(
    `${wanted.title}\u0000${wanted.detail ?? ""}`,
    wanted,
  );
  return (
    <>
      <WorkingMark />
      <Text
        style={[styles.elapsed, { color: colors.mutedForeground }]}
        testID="transcript-activity-elapsed"
      >
        {elapsed}
      </Text>
      <Text
        numberOfLines={1}
        style={[styles.activityText, { color: colors.mutedForeground }]}
      >
        {shown.title}
        {shown.detail ? (
          <Text
            style={[styles.toolDetail, { color: colors.foreground }]}
          >{` ${shown.detail}`}</Text>
        ) : null}
      </Text>
    </>
  );
}

function ActivityRow({
  item,
  colors,
  actions,
  expanded,
  onToggle,
}: {
  item: ActivityItem;
  colors: ThemeColors;
  actions: TranscriptActions;
  expanded: boolean;
  onToggle(): void;
}) {
  const label = useActivityLabel(item);
  return (
    <View style={styles.activity}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded, busy: item.running }}
        disabled={item.items.length === 0}
        onPress={onToggle}
        style={styles.tool}
        testID={`transcript-activity-${item.id}`}
      >
        {item.running ? (
          <LiveActivityLabel item={item} label={label} colors={colors} />
        ) : (
          <Text
            numberOfLines={1}
            style={[styles.activityText, { color: colors.mutedForeground }]}
          >
            {label}
          </Text>
        )}
        <SymbolView
          name={
            expanded
              ? { ios: "chevron.down", android: "keyboard_arrow_down" }
              : { ios: "chevron.right", android: "chevron_right" }
          }
          size={12}
          tintColor={colors.mutedForeground}
        />
      </Pressable>
      {expanded ? (
        <View style={styles.activityItems}>
          {item.items.map((child) => (
            <ActivityChildRow
              key={`${child.kind}:${child.id}`}
              item={child}
              colors={colors}
              actions={actions}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function ActivityChildRow({
  item,
  colors,
  actions,
}: {
  item: ActivityChild;
  colors: ThemeColors;
  actions: TranscriptActions;
}) {
  if (item.kind === "assistant") {
    return (
      <MarkdownText
        markdown={item.text}
        reading
        streaming={item.streaming}
        hostId={actions.hostId}
        fileRoot={actions.fileRoot}
        testID={`transcript-assistant-${item.id}`}
      />
    );
  }
  return (
    <ToolRow
      item={item}
      colors={colors}
      onOpen={() => actions.onOpenTool(item.id)}
    />
  );
}

function UserText({ text, color }: { text: string; color: string }) {
  const scale = useTextScale();
  return (
    <Text
      style={[
        styles.body,
        {
          color,
          fontSize: scaledSize(BODY_SIZE, scale),
          lineHeight: scaledSize(BODY_LINE_HEIGHT, scale),
        },
      ]}
    >
      {text}
    </Text>
  );
}

const TranscriptRow = memo(function TranscriptRow({
  item,
  colors,
  actions,
  expanded,
  onToggle,
  userBubble,
  onActions,
}: {
  item: CondensedItem;
  colors: ThemeColors;
  actions: TranscriptActions;
  expanded: boolean;
  onToggle(id: string): void;
  userBubble?: BubbleColors;
  onActions: OpenMessageActions;
}) {
  if (item.kind === "user" && item.report) {
    return (
      <DelegationReportLine
        report={item.report}
        hostId={actions.hostId}
        color={colors.mutedForeground}
      />
    );
  }
  if (item.kind === "user") {
    const bubble = userBubble ?? {
      background: colors.muted,
      foreground: colors.foreground,
    };
    const handoff = actions.handoffs?.get(item.id);
    return (
      <View style={styles.userTurn} testID={`transcript-user-${item.id}`}>
        {handoff ? (
          <ContextHandoffLine hostId={actions.hostId} transfer={handoff} />
        ) : null}
        {item.separatorTime === undefined ? null : (
          <TimeSeparator time={item.separatorTime} />
        )}
        {item.source ? (
          <PostedSourceLine
            source={item.source}
            color={colors.mutedForeground}
            hostId={actions.hostId}
          />
        ) : null}
        {item.quotes?.map((quote, index) => (
          <View
            // biome-ignore lint/suspicious/noArrayIndexKey: titles may repeat and never reorder
            key={index}
            style={styles.quote}
            testID="transcript-user-quote"
          >
            <SymbolView
              name={{ ios: "quote.bubble", android: "format_quote" }}
              size={12}
              tintColor={colors.mutedForeground}
            />
            <Text
              numberOfLines={1}
              style={[styles.quoteText, { color: colors.mutedForeground }]}
            >
              {quote}
            </Text>
          </View>
        ))}
        <UserImages images={item.images} actions={actions} colors={colors} />
        {item.text ? (
          <Pressable
            accessible={false}
            onLongPress={(event) =>
              onActions(
                { id: item.id, text: item.text },
                menuAnchor(event),
                "user",
              )
            }
            style={[styles.bubble, { backgroundColor: bubble.background }]}
            testID={`transcript-user-bubble-${item.id}`}
          >
            <UserText text={item.text} color={bubble.foreground} />
          </Pressable>
        ) : null}
      </View>
    );
  }
  if (item.kind === "assistant") {
    return (
      <View>
        {item.source ? (
          <PostedSourceLine
            source={item.source}
            color={colors.mutedForeground}
            hostId={actions.hostId}
          />
        ) : null}
        <MarkdownText
          markdown={item.text}
          reading
          streaming={item.streaming}
          hostId={actions.hostId}
          fileRoot={actions.fileRoot}
          testID={`transcript-assistant-${item.id}`}
        />
        {item.turnEnd ? (
          <TurnActions
            text={item.text}
            turn={item.turn}
            onFork={actions.onFork ? () => actions.onFork?.(item.id) : null}
            onAsk={
              actions.onAsk
                ? () => actions.onAsk?.({ id: item.id, text: item.text })
                : null
            }
          />
        ) : null}
      </View>
    );
  }
  if (item.kind === "activity") {
    return (
      <ActivityRow
        item={item}
        colors={colors}
        actions={actions}
        expanded={expanded}
        onToggle={() => onToggle(item.id)}
      />
    );
  }
  return (
    <ToolRow
      item={item}
      colors={colors}
      onOpen={() => actions.onOpenTool(item.id)}
    />
  );
});

function useStableActions(actions: TranscriptActions): TranscriptActions {
  const latest = useRef(actions);
  latest.current = actions;
  const { hostId, fileRoot, assistantRole, handoffs } = actions;
  const canFork = actions.onFork !== null;
  const canAsk = actions.onAsk !== null;
  const canRewind = actions.onRewind !== null;
  return useMemo(
    () => ({
      hostId,
      fileRoot,
      assistantRole,
      handoffs,
      onOpenImage: (attachment) => latest.current.onOpenImage(attachment),
      onOpenTool: (toolCallId) => latest.current.onOpenTool(toolCallId),
      onFork: canFork
        ? (messageId) => latest.current.onFork?.(messageId)
        : null,
      onAsk: canAsk
        ? (message: PointedMessage) => latest.current.onAsk?.(message)
        : null,
      onRewind: canRewind
        ? (messageId: string) => latest.current.onRewind?.(messageId)
        : null,
    }),
    [hostId, fileRoot, assistantRole, handoffs, canFork, canAsk, canRewind],
  );
}

export type TranscriptPresentation = SessionPresentation;

export function TranscriptView({
  items,
  footer,
  actions,
  presentation = "work",
  userBubble,
  sentMessageId,
  bottomInset,
  onReachOldest,
  ref,
}: {
  bottomInset?: number;
  onReachOldest?: () => void;
  items: readonly CondensedItem[];
  footer?: React.ReactElement;
  actions: TranscriptActions;
  presentation?: TranscriptPresentation;
  userBubble?: BubbleColors;
  sentMessageId?: string;
  ref?: Ref<TranscriptHandle>;
}) {
  const colors = useThemeColors();
  const rowActions = useStableActions(actions);
  const messageActions = useMessageActions(
    rowActions.onAsk,
    rowActions.onRewind,
  );
  const openMessageActions = messageActions.open;
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const toggle = useCallback((id: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const renderRow = useCallback(
    (item: CondensedItem) =>
      presentation === "assistant" &&
      (item.kind === "assistant" || item.kind === "activity") ? (
        <ConversationRow
          key={`${item.kind}:${item.id}`}
          item={item}
          colors={colors}
          hostId={rowActions.hostId}
          fileRoot={rowActions.fileRoot}
          role={rowActions.assistantRole ?? null}
          onActions={openMessageActions}
        />
      ) : (
        <TranscriptRow
          key={`${item.kind}:${item.id}`}
          item={item}
          colors={colors}
          actions={rowActions}
          expanded={expanded.has(item.id)}
          onToggle={toggle}
          userBubble={userBubble}
          onActions={openMessageActions}
        />
      ),
    [
      presentation,
      userBubble,
      colors,
      rowActions,
      expanded,
      toggle,
      openMessageActions,
    ],
  );
  return (
    <>
      <TranscriptList
        ref={ref}
        items={items}
        footer={footer}
        sentMessageId={sentMessageId}
        bottomInset={bottomInset}
        onReachOldest={onReachOldest}
        renderRow={renderRow}
      />
      {messageActions.menu}
    </>
  );
}

const styles = StyleSheet.create({
  userTurn: { alignItems: "flex-end", gap: space.xs },
  quote: {
    maxWidth: `${layout.bubbleMaxWidthRatio * 100}%`,
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs,
  },
  quoteText: { flexShrink: 1, fontSize: 13 },
  image: { width: "60%", borderRadius: 16, overflow: "hidden" },
  imageFill: { width: "100%", height: "100%" },
  bubble: {
    maxWidth: `${layout.bubbleMaxWidthRatio * 100}%`,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 20,
  },
  body: { fontSize: BODY_SIZE, lineHeight: BODY_LINE_HEIGHT },
  tool: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    minHeight: 32,
  },
  toolText: { flex: 1, fontSize: 14 },
  activity: { gap: space.xs },
  activityText: { flex: 1, fontSize: 14 },
  elapsed: { fontSize: 14, fontVariant: ["tabular-nums"] },
  activityItems: { gap: space.sm, paddingLeft: space.md },
  toolDetail: {
    fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }),
  },
  iconSlot: {
    width: 16,
    height: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  ring: { width: 12, height: 12, borderRadius: 6, borderWidth: 1.75 },
});
