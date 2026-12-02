import * as Clipboard from "expo-clipboard";
import { useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { type AnchoredMenuItem, type MenuAnchor, useAnchoredMenu } from "@/ui";

export interface PointedMessage {
  id: string;
  text: string;
}

export type PointedMessageKind = "assistant" | "user";

export function useMessageActions(
  onAsk: ((message: PointedMessage) => void) | null,
  onRewind: ((messageId: string) => void) | null,
) {
  const { t } = useTranslation("sessions");
  const menu = useAnchoredMenu("message-actions");
  const openMenu = useRef(menu.open);
  openMenu.current = menu.open;
  const ask = useRef(onAsk);
  ask.current = onAsk;
  const rewind = useRef(onRewind);
  rewind.current = onRewind;
  const open = useCallback(
    (
      message: PointedMessage,
      anchor: MenuAnchor,
      kind: PointedMessageKind = "assistant",
    ) =>
      openMenu.current(anchor, {
        items: [
          {
            key: "copy",
            testID: "message-action-copy",
            label: t("message.copy"),
            icon: { ios: "doc.on.doc", android: "content_copy" },
            onPress: () => void Clipboard.setStringAsync(message.text),
          },
          ...(kind === "user" && rewind.current
            ? ([
                {
                  key: "rewind",
                  testID: "message-action-rewind",
                  label: t("message.rewind"),
                  icon: {
                    ios: "arrow.uturn.backward",
                    android: "undo",
                  },
                  destructive: true,
                  onPress: () => rewind.current?.(message.id),
                },
              ] satisfies AnchoredMenuItem[])
            : []),
          ...(kind === "assistant" && ask.current
            ? ([
                {
                  key: "ask",
                  testID: "message-action-ask",
                  label: t("message.askAbout"),
                  icon: { ios: "quote.bubble", android: "format_quote" },
                  onPress: () => ask.current?.(message),
                },
              ] satisfies AnchoredMenuItem[])
            : []),
        ],
      }),
    [t],
  );
  return { open, menu: menu.menu };
}
