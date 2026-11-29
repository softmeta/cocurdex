import {
  type ActivityDisplayMode,
  activityDisplayModes,
  DEFAULT_ACTIVITY_DISPLAY,
  normalizeActivityDisplay,
} from "@cocurdex/client-runtime";

export { type ActivityDisplayMode, activityDisplayModes };

export interface ChatDisplaySettings {
  activityDisplay: ActivityDisplayMode;
}

export const defaultChatDisplaySettings: ChatDisplaySettings = {
  activityDisplay: DEFAULT_ACTIVITY_DISPLAY,
};

export function normalizeChatDisplaySettings(
  value: Partial<ChatDisplaySettings> | null | undefined,
): ChatDisplaySettings {
  return {
    activityDisplay: normalizeActivityDisplay(value?.activityDisplay),
  };
}
