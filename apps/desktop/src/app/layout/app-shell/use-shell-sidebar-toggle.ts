import { useAtomValue } from "jotai";
import { activeAppAtom } from "../app-rail/app-rail-store";
import {
  useAppSidebarCollapsed,
  useToggleAppSidebar,
} from "../app-rail/app-sidebar-store";

export interface ShellSidebarToggle {
  open: boolean;
  onToggle(): void;
}

/** The sidebar the titlebar toggle controls: the open app's, else the session list. */
export function useShellSidebarToggle({
  isChatDetached,
  isLeftSidebarOpen,
  isPanelFullWidth,
  isRightPanelMaximized,
  isRightPanelOpen,
  onToggleLeftSidebar,
}: {
  isChatDetached: boolean;
  isLeftSidebarOpen: boolean;
  isPanelFullWidth: boolean;
  isRightPanelMaximized: boolean;
  isRightPanelOpen: boolean;
  onToggleLeftSidebar(): void;
}): ShellSidebarToggle | null {
  const activeApp = useAtomValue(activeAppAtom);
  const isAppSidebarCollapsed = useAppSidebarCollapsed(activeApp);
  const toggleAppSidebar = useToggleAppSidebar();
  if (activeApp) {
    return {
      open: !isAppSidebarCollapsed,
      onToggle: () => toggleAppSidebar(activeApp),
    };
  }
  const isChatSurfaceShown = !(
    isRightPanelMaximized ||
    (isChatDetached && isRightPanelOpen)
  );
  if (!isChatSurfaceShown || isPanelFullWidth) return null;
  return { open: isLeftSidebarOpen, onToggle: onToggleLeftSidebar };
}
