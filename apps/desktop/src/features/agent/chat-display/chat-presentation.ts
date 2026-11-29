import type { AgentRoleRecord, ContextItemAttachment } from "@cocurdex/shared";
import { useAtomValue } from "jotai";
import { createContext, useContext } from "react";
import { chatDisplaySettingsAtom } from "./chat-display-store";
import type { ActivityDisplayMode } from "./chat-display-types";

export type ChatPresentation = "work" | "chat" | "assistant";

export const ChatPresentationContext = createContext<ChatPresentation>("work");

export function useChatPresentation(): ChatPresentation {
  return useContext(ChatPresentationContext);
}

export const ChatAssistantRoleContext = createContext<AgentRoleRecord | null>(
  null,
);

export function useChatAssistantRole(): AgentRoleRecord | null {
  return useContext(ChatAssistantRoleContext);
}

export function useActivityDisplay(): ActivityDisplayMode {
  const presentation = useChatPresentation();
  const { activityDisplay } = useAtomValue(chatDisplaySettingsAtom);
  return presentation === "assistant" ? "hidden" : activityDisplay;
}

/** Puts a transcript message into this chat's composer as context; null when it cannot send. */
export const ChatAskAboutContext = createContext<
  ((attachment: ContextItemAttachment) => void) | null
>(null);

export function useChatAskAbout() {
  return useContext(ChatAskAboutContext);
}
