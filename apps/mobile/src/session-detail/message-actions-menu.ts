import * as Clipboard from "expo-clipboard";
import { useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { type AnchoredMenuItem, type MenuAnchor, useAnchoredMenu } from "@/ui";

export interface PointedMessage {
  id: string;
  text: string;
}

export function useMessageActions(
  onAsk: ((message: PointedMessage) => void) | null,
) {
  const { t } = useTranslation("sessions");
  const menu = useAnchoredMenu("message-actions");
  const openMenu = useRef(menu.open);
  openMenu.current = menu.open;
  const ask = useRef(onAsk);
  ask.current = onAsk;
  const open = useCallback(
    (message: PointedMessage, anchor: MenuAnchor) =>
      openMenu.current(anchor, {
        items: [
          {
            key: "copy",
            testID: "message-action-copy",
            label: t("message.copy"),
            icon: { ios: "doc.on.doc", android: "content_copy" },
            onPress: () => void Clipboard.setStringAsync(message.text),
          },
          ...(ask.current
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
