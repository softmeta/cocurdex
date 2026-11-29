import { useSetAtom } from "jotai";
import { type MouseEvent, type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  APP_RAIL_WIDTH,
  TITLEBAR_HEIGHT,
  TITLEBAR_LEADING_RESERVE,
  TITLEBAR_SIDEBAR_END_INSET,
  TITLEBAR_TOOLBAR_MIN_WIDTH,
} from "@/app/layout/app-shell/app-shell-layout";
import type { SettingsSectionId } from "@/app/layout/app-shell/app-shell-types";
import type { ChatLayoutMode } from "@/app/layout/chat-layout-preference";
import {
  ResizableSidebarSlot,
  SidebarToggleButton,
} from "@/app/layout/sidebar/sidebar-frame";
import { SettingRow, SettingsGroup } from "@/components";
import { ScrollArea, Sheet, SheetContent } from "@/components/ui";
import { AppUpdateSettingsPanel } from "@/features/app-update";
import { MemorySettingsPanel } from "@/features/memory";
import { AgentRoleSettingsPanel } from "@/features/sessions/agent-role";
import { TeamSettingsPanel } from "@/features/sessions/team";
import { ShortcutsSettingsPanel } from "@/features/shortcuts";
import type { LanguageMode } from "@/i18n/language";
import { cn, hostScopes } from "@/lib";
import { AdapterSettingsPanel } from "./adapters";
import { AppearancePanel } from "./appearance-settings";
import { ArchivedSessionsPanel } from "./archived-sessions";
import { ConnectionsSettingsPanel } from "./connections-settings";
import { DevicesSettingsPanel } from "./devices";
import { DiagnosticsSettingsPanel } from "./diagnostics-settings";
import { EditorSettingsPanel } from "./editor-settings";
import { GeneralPanel } from "./general-settings";
import { GitSettingsPanel } from "./git-settings";
import { NetworkProxySettingsPanel } from "./network-proxy-settings";
import type { NotificationSettings } from "./notifications";
import { OssLicensesSettingsPanel } from "./oss-licenses";
import { ProviderSettingsPanel } from "./providers";
import {
  groupSettingsSectionsByCluster,
  isConnectionSection,
  permittedSettingsSection,
  settingsSections,
} from "./settings-sections";
import { SettingsSidebar } from "./settings-sidebar";
import type { AppearanceSettings, ThemeMode } from "./theme";
import { useObservedWidth } from "./use-observed-width";
import {
  selectedSettingsWorkspaceIdAtom,
  WorkspaceSettingsHeading,
  WorkspaceSettingsPanel,
} from "./workspaces";
import { WorktreeSettingsPanel } from "./worktrees";

const SETTINGS_HEADING_GAP = 16;
const SETTINGS_MIN_CONTENT_WIDTH = 600;

// The header floats over the scrolling content, which passes under it.
const SETTINGS_HEADER_HEIGHT = 32;

export interface SettingsScreenProps {
  activeSection: SettingsSectionId;
  appearanceSettings: AppearanceSettings;
  chatLayoutMode: ChatLayoutMode;
  hideFabWhenClosed: boolean;
  languageMode: LanguageMode;
  notificationSettings: NotificationSettings;
  isSidebarOpen: boolean;
  sidebarWidth?: number;
  historyControls: ReactNode;
  rail?(besideSidebar: boolean): ReactNode;
  onAppearanceSettingsChange(settings: AppearanceSettings): void;
  onChatLayoutModeChange(mode: ChatLayoutMode): void;
  onHideFabWhenClosedChange(hide: boolean): void;
  onLanguageModeChange(languageMode: LanguageMode): void;
  onNotificationSettingsChange(settings: NotificationSettings): void;
  onResizeSidebar?(event: MouseEvent): void;
  onSectionChange(sectionId: SettingsSectionId): void;
  onThemeModeChange(themeMode: ThemeMode): void;
  onToggleSidebar(): void;
  themeMode: ThemeMode;
}

function SectionPanel({
  appearanceSettings,
  chatLayoutMode,
  hideFabWhenClosed,
  languageMode,
  notificationSettings,
  onAppearanceSettingsChange,
  onChatLayoutModeChange,
  onHideFabWhenClosedChange,
  onLanguageModeChange,
  onNotificationSettingsChange,
  onSectionChange,
  onThemeModeChange,
  sectionId,
  themeMode,
}: {
  appearanceSettings: AppearanceSettings;
  chatLayoutMode: ChatLayoutMode;
  hideFabWhenClosed: boolean;
  languageMode: LanguageMode;
  notificationSettings: NotificationSettings;
  onAppearanceSettingsChange(settings: AppearanceSettings): void;
  onChatLayoutModeChange(mode: ChatLayoutMode): void;
  onHideFabWhenClosedChange(hide: boolean): void;
  onLanguageModeChange(languageMode: LanguageMode): void;
  onNotificationSettingsChange(settings: NotificationSettings): void;
  onSectionChange(sectionId: SettingsSectionId): void;
  onThemeModeChange(themeMode: ThemeMode): void;
  sectionId: SettingsSectionId;
  themeMode: ThemeMode;
}) {
  const { t } = useTranslation("settings");
  const section = settingsSections.find((item) => item.id === sectionId);

  if (sectionId === "general") {
    return (
      <GeneralPanel
        chatLayoutMode={chatLayoutMode}
        hideFabWhenClosed={hideFabWhenClosed}
        languageMode={languageMode}
        notificationSettings={notificationSettings}
        onChatLayoutModeChange={onChatLayoutModeChange}
        onHideFabWhenClosedChange={onHideFabWhenClosedChange}
        onLanguageModeChange={onLanguageModeChange}
        onNotificationSettingsChange={onNotificationSettingsChange}
      />
    );
  }

  if (sectionId === "archived") {
    return (
      <div className="settings-panel-enter flex min-h-0 flex-1 flex-col">
        <ArchivedSessionsPanel />
      </div>
    );
  }

  if (sectionId === "diagnostics") {
    return (
      <div className="settings-panel-enter flex flex-col gap-8">
        <DiagnosticsSettingsPanel />
      </div>
    );
  }

  if (sectionId === "shortcuts") {
    return <ShortcutsSettingsPanel />;
  }

  if (sectionId === "appearance") {
    return (
      <AppearancePanel
        appearanceSettings={appearanceSettings}
        onAppearanceSettingsChange={onAppearanceSettingsChange}
        onThemeModeChange={onThemeModeChange}
        themeMode={themeMode}
      />
    );
  }

  if (sectionId === "editor") {
    return <EditorSettingsPanel />;
  }

  if (sectionId === "providers") {
    return (
      <div className="settings-panel-enter flex min-h-0 flex-1 flex-col">
        <ProviderSettingsPanel />
      </div>
    );
  }

  if (sectionId === "adapters") {
    return <AdapterSettingsPanel />;
  }

  if (sectionId === "agentRoles") {
    return <AgentRoleSettingsPanel />;
  }

  if (sectionId === "teams") {
    return <TeamSettingsPanel />;
  }

  if (isConnectionSection(sectionId)) {
    return (
      <ConnectionsSettingsPanel
        section={sectionId}
        onSectionChange={onSectionChange}
      />
    );
  }

  if (sectionId === "memory") {
    return (
      <div className="settings-panel-enter flex flex-col gap-8">
        <MemorySettingsPanel />
      </div>
    );
  }

  if (sectionId === "environment") {
    return <NetworkProxySettingsPanel />;
  }

  if (sectionId === "devices") {
    return <DevicesSettingsPanel />;
  }

  if (sectionId === "git") {
    return <GitSettingsPanel />;
  }

  if (sectionId === "worktrees") {
    return <WorktreeSettingsPanel />;
  }

  if (sectionId === "workspaces") {
    return <WorkspaceSettingsPanel />;
  }

  if (sectionId === "about") {
    return (
      <div className="settings-panel-enter flex flex-col gap-8">
        <SettingsGroup>
          <AppUpdateSettingsPanel />
        </SettingsGroup>
      </div>
    );
  }

  if (sectionId === "licenses") {
    return (
      <div className="settings-panel-enter flex min-h-0 flex-1 flex-col">
        <OssLicensesSettingsPanel />
      </div>
    );
  }

  return (
    <div className="settings-panel-enter flex flex-col gap-8">
      <SettingsGroup>
        <SettingRow
          description={t("placeholder.description")}
          title={t("placeholder.title", {
            section: section
              ? t(`sections.${section.labelKey}`)
              : t("sections.general"),
          })}
        />
      </SettingsGroup>
    </div>
  );
}

export function SettingsScreen({
  activeSection: requestedSection,
  appearanceSettings,
  chatLayoutMode,
  hideFabWhenClosed,
  isSidebarOpen,
  languageMode,
  notificationSettings,
  sidebarWidth,
  historyControls,
  rail,
  onAppearanceSettingsChange,
  onChatLayoutModeChange,
  onHideFabWhenClosedChange,
  onLanguageModeChange,
  onNotificationSettingsChange,
  onResizeSidebar,
  onSectionChange,
  onThemeModeChange,
  onToggleSidebar,
  themeMode,
}: SettingsScreenProps) {
  const { t } = useTranslation(["editor", "settings"]);
  const scopes = hostScopes();
  const sidebarClusters = groupSettingsSectionsByCluster(scopes);
  const setSelectedWorkspaceId = useSetAtom(selectedSettingsWorkspaceIdAtom);
  const activeSection = permittedSettingsSection(requestedSection, scopes);
  const activeSectionMeta =
    settingsSections.find((section) => section.id === activeSection) ??
    settingsSections[0];
  const isFillLayout =
    activeSection === "licenses" ||
    activeSection === "archived" ||
    activeSection === "providers" ||
    isConnectionSection(activeSection);
  const [scrolledSection, setScrolledSection] =
    useState<SettingsSectionId | null>(null);
  const isContentScrolled = scrolledSection === activeSection;
  const headingRef = useRef<HTMLDivElement>(null);
  const headingBottom = () => {
    const heading = headingRef.current;
    return heading ? heading.offsetTop + heading.offsetHeight : 0;
  };
  const sectionLabel = isConnectionSection(activeSection)
    ? t("settings:sections.connections")
    : t(`settings:sections.${activeSectionMeta.labelKey}`);
  const settingsHeading =
    activeSection === "workspaces" ? (
      <WorkspaceSettingsHeading />
    ) : (
      <h1 className="truncate text-title font-semibold text-foreground">
        {sectionLabel}
      </h1>
    );
  const [screenRef, screenWidth] = useObservedWidth<HTMLElement>();
  const [isSidebarOverlayOpen, setIsSidebarOverlayOpen] = useState(false);
  const resolvedSidebarWidth = sidebarWidth ?? 240;
  const railWidth = rail ? APP_RAIL_WIDTH : 0;
  const canDockSidebar =
    screenWidth >=
    railWidth + resolvedSidebarWidth + SETTINGS_MIN_CONTENT_WIDTH;
  const isSidebarDocked = isSidebarOpen && canDockSidebar;
  const isSidebarShown = canDockSidebar ? isSidebarOpen : isSidebarOverlayOpen;
  const toggleSidebar = () => {
    if (canDockSidebar) {
      onToggleSidebar();
      return;
    }
    setIsSidebarOverlayOpen((open) => !open);
  };
  const handleSectionChange = (sectionId: SettingsSectionId) => {
    setSelectedWorkspaceId(null);
    setIsSidebarOverlayOpen(false);
    onSectionChange(sectionId);
  };
  const titlebarControls = (
    <div
      className="absolute top-0 start-0 z-[100] flex items-center gap-1"
      style={{
        height: TITLEBAR_HEIGHT,
        width: isSidebarShown ? railWidth + resolvedSidebarWidth : undefined,
        paddingInlineStart: TITLEBAR_LEADING_RESERVE,
        paddingInlineEnd: isSidebarShown
          ? TITLEBAR_SIDEBAR_END_INSET
          : undefined,
      }}
    >
      <SidebarToggleButton
        className="app-no-drag"
        label={t("editor:actions.toggleSidebar")}
        open={isSidebarShown}
        onToggle={toggleSidebar}
      />
      <div className="app-no-drag ms-auto flex items-center gap-1">
        {historyControls}
      </div>
    </div>
  );
  const sidebar = (
    <SettingsSidebar
      activeSection={activeSection}
      clusters={sidebarClusters}
      sidebarWidth={sidebarWidth}
      onSectionChange={handleSectionChange}
    />
  );
  const settingsPanel = (
    <SectionPanel
      appearanceSettings={appearanceSettings}
      chatLayoutMode={chatLayoutMode}
      hideFabWhenClosed={hideFabWhenClosed}
      languageMode={languageMode}
      notificationSettings={notificationSettings}
      onAppearanceSettingsChange={onAppearanceSettingsChange}
      onChatLayoutModeChange={onChatLayoutModeChange}
      onHideFabWhenClosedChange={onHideFabWhenClosedChange}
      onLanguageModeChange={onLanguageModeChange}
      onNotificationSettingsChange={onNotificationSettingsChange}
      onSectionChange={handleSectionChange}
      onThemeModeChange={onThemeModeChange}
      sectionId={activeSection}
      themeMode={themeMode}
    />
  );

  return (
    <main
      className="relative flex h-screen overflow-hidden bg-shell text-foreground"
      ref={screenRef}
    >
      {rail?.(isSidebarDocked)}
      {isSidebarDocked ? (
        <ResizableSidebarSlot
          isOpen
          separatorAriaLabel={t("settings:sidebar.resize")}
          width={resolvedSidebarWidth}
          onResizeMouseDown={(event) => onResizeSidebar?.(event)}
        >
          {sidebar}
        </ResizableSidebarSlot>
      ) : null}
      {canDockSidebar ? null : (
        <Sheet
          open={isSidebarOverlayOpen}
          onOpenChange={setIsSidebarOverlayOpen}
        >
          <SheetContent
            aria-label={t("settings:sidebar.label")}
            className="gap-0 border-0 bg-sidebar p-0 data-[side=left]:w-auto data-[side=left]:sm:max-w-none"
            showCloseButton={false}
            side="left"
          >
            {sidebar}
            {titlebarControls}
          </SheetContent>
        </Sheet>
      )}

      <div
        className={cn("flex min-w-0 flex-1", isSidebarDocked && "bg-sidebar")}
        data-window-sidebar-edge={isSidebarDocked ? "" : undefined}
      >
        <section
          className={cn(
            "relative min-w-0 flex-1 overflow-hidden bg-app",
            isSidebarDocked && "rounded-s-card",
          )}
          data-window-content=""
        >
          <header
            className={cn(
              "app-drag absolute inset-x-0 top-0 z-10 flex h-8 min-w-0 items-center pe-4",
              isSidebarDocked && "ps-5",
            )}
            style={{
              paddingInlineStart: isSidebarDocked
                ? undefined
                : TITLEBAR_TOOLBAR_MIN_WIDTH + SETTINGS_HEADING_GAP - railWidth,
            }}
          >
            <div
              aria-hidden
              className={cn(
                "pointer-events-none absolute inset-x-0 top-0 h-20 bg-linear-to-b from-chat-fade via-chat-fade/85 to-transparent opacity-0 transition-opacity",
                isContentScrolled && "opacity-100",
              )}
            />
            <p
              aria-hidden
              data-testid="settings-compact-title"
              className={cn(
                "relative truncate text-body font-semibold text-foreground opacity-0 transition-opacity",
                isContentScrolled && "opacity-100",
              )}
            >
              {sectionLabel}
            </p>
          </header>
          {isFillLayout ? (
            <div className="flex h-screen min-h-0 flex-col pt-8 pb-8">
              <div
                className={cn(
                  "mx-auto flex min-h-0 w-full flex-1 flex-col px-4 pt-1 sm:px-6 lg:px-8",
                  activeSection === "licenses" && "max-w-5xl gap-6",
                  activeSection === "providers" && "max-w-6xl gap-6",
                  isConnectionSection(activeSection) && "max-w-6xl gap-6",
                  activeSection === "archived" && "max-w-3xl gap-8",
                )}
              >
                <div className="flex h-7 shrink-0 items-center">
                  {settingsHeading}
                </div>
                {settingsPanel}
              </div>
            </div>
          ) : (
            <div className="h-screen pb-8">
              <ScrollArea
                className="h-full"
                viewportProps={{
                  onScroll: (event) =>
                    setScrolledSection(
                      event.currentTarget.scrollTop >
                        headingBottom() - SETTINGS_HEADER_HEIGHT
                        ? activeSection
                        : null,
                    ),
                }}
              >
                <div className="mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-3 px-4 pt-9 pb-10 sm:px-6 lg:px-8">
                  <div className="mb-3 flex h-7 items-center" ref={headingRef}>
                    {settingsHeading}
                  </div>
                  {settingsPanel}
                </div>
              </ScrollArea>
            </div>
          )}
        </section>
      </div>

      {titlebarControls}
    </main>
  );
}
