import {
  getActivityState,
  resolveJumpButton,
  responseStreamKey,
} from "@cocurdex/client-runtime";
import type {
  AgentQuestionRequestRecord,
  ContextItemAttachment,
  MessageAttachment,
} from "@cocurdex/shared";
import { useAtomValue } from "jotai";
import { type RefObject, useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  createRenderReadiness,
  RenderReadinessContext,
  useRenderReadiness,
} from "@/components";
import { ScrollArea } from "@/components/ui";
import type { ChatComposerHandle } from "@/features/composer";
import {
  ChatContentColumn,
  type ComposerSendOutcome,
  StageIdentity,
  sessionComposerDraftKey,
} from "@/features/composer";
import {
  ScriptRunProposals,
  sessionRunStartedAtAtom,
} from "@/features/sessions";
import {
  cn,
  isPerfEnabled,
  markSessionSwitch,
  measureSessionSwitch,
} from "@/lib";
import { useChatReadingPosition } from "@/lib/use-chat-reading-position";
import {
  ChatAskAboutContext,
  ChatAssistantRoleContext,
  ChatPresentationContext,
} from "../chat-display";
import type { ToolCallPreviewLocation } from "../tool-call";
import { isDisclosureToggle } from "./chat-scroll";
import { getCachedTranscriptModel } from "./chat-transcript-model";
import {
  type UserMessageAnchor,
  UserMessageNavigation,
} from "./chat-user-navigation";
import { ComposerDock, JumpControls } from "./chat-view-panels";
import type { ChatViewProps } from "./chat-view-types";
import { DelegationFoldContext, useDelegationFold } from "./delegation-fold";
import { useChatBottomStick } from "./use-chat-bottom-stick";
import { useChatScrollState } from "./use-chat-scroll-state";
import { useChatViewPerfMarkers } from "./use-chat-view-perf-markers";
import { useOlderTranscriptLoader } from "./use-older-transcript";
import { useResponseStall } from "./use-response-stall";
import {
  type ChatTimelineScrollHandle,
  ChatVirtualTimeline,
} from "./virtual-timeline";

const CONTENT_READY_DEADLINE_MS = 1_000;

export function ChatView({
  chatComposer,
  composerRole,
  composerPlaceholder,
  emptyState,
  emptyStateAlign = "center",
  messages,
  permissionRequests = [],
  pendingPlanApproval = null,
  questions = [],
  toolCalls = [],
  plan = null,
  attachment,
  composerContextChips,
  agentLabel = "Claude Agent",
  agentType,
  sessionModeId = null,
  permissionMode,
  providerSnapshot,
  thinkingLevel,
  thinkingLevelOptions,
  workspaceRootPath,
  workspaceRootPaths,
  composerRef,
  sessionId,
  status,
  isRunning = false,
  canSendWhileRunning = false,
  canSteerQueuedInput = false,
  runtime,
  queuedInputs = [],
  onClearAttachment,
  onAnswerQuestion,
  onSelectSessionMode,
  onSelectPermissionMode,
  onSelectThinkingLevel,
  onSelectRuntimeMode,
  onSelectAgent,
  onSend,
  onStop,
  onDeleteQueuedInput,
  onSendNowQueuedInput,
  onResumeQueuedInputs,
  onSteerQueuedInput,
  onUpdateQueuedInput,
  onOpenToolLocation,
  onResolvePermission,
  onResolvePlanApproval,
  onDismissPlan,
  onTogglePlanCollapsed,
  planCollapsed,
  readOnly = false,
  parentSessionTitle = null,
  onOpenParentSession,
  presentation = "work",
  floatingHeader = false,
}: ChatViewProps) {
  const { t } = useTranslation("agent");
  const [isInitialBottomSettled, setIsInitialBottomSettled] = useState(false);
  const [renderReadiness] = useState(createRenderReadiness);
  const isContentReady = useRenderReadiness(
    renderReadiness,
    CONTENT_READY_DEADLINE_MS,
  );
  const perfSessionId = sessionId ?? messages[0]?.sessionId ?? null;
  const runStartedAtBySession = useAtomValue(sessionRunStartedAtAtom);
  const runStartedAt = perfSessionId
    ? runStartedAtBySession[perfSessionId]
    : undefined;
  const renderStartedAt = isPerfEnabled() ? performance.now() : 0;
  const pendingPermissionRequest =
    [...permissionRequests]
      .reverse()
      .find((request) => request.status === "pending") ?? null;
  const pendingQuestion =
    [...questions]
      .reverse()
      .find((question) => question.status === "pending") ?? null;
  const delegation = useDelegationFold(messages, presentation === "assistant");
  const transcriptMessages = delegation.visibleMessages;
  const { conversationGroups, timelineGroups } = useMemo(() => {
    const startLabel = "transcript-model-start";
    const endLabel = "transcript-model-end";

    if (perfSessionId) {
      markSessionSwitch(perfSessionId, startLabel, {
        messageCount: messages.length,
        questionCount: questions.length,
        toolCallCount: toolCalls.length,
      });
    }

    const model = getCachedTranscriptModel(
      perfSessionId,
      transcriptMessages,
      toolCalls,
      questions,
    );

    if (perfSessionId) {
      markSessionSwitch(perfSessionId, endLabel, {
        conversationCount: model.conversationGroups.length,
        timelineGroupCount: model.timelineGroups.length,
      });
      measureSessionSwitch(
        perfSessionId,
        "transcript-model",
        startLabel,
        endLabel,
        {
          conversationCount: model.conversationGroups.length,
          messageCount: messages.length,
          timelineGroupCount: model.timelineGroups.length,
          toolCallCount: toolCalls.length,
        },
      );
    }

    return model;
  }, [messages, perfSessionId, questions, toolCalls, transcriptMessages]);
  const responseStalled = useResponseStall(
    isRunning ? responseStreamKey(messages) : null,
  );
  const activity = useMemo(
    () =>
      getActivityState({
        isRunning,
        messages,
        responseStalled,
        status,
        toolCalls,
      }),
    [isRunning, messages, responseStalled, status, toolCalls],
  );
  const callbacksRef = useRef({
    onAnswerQuestion,
    onResolvePermission,
    onOpenToolLocation,
    onSend,
  });
  callbacksRef.current = {
    onAnswerQuestion,
    onResolvePermission,
    onOpenToolLocation,
    onSend,
  };
  const stableOnAnswerQuestion = useCallback(
    (question: AgentQuestionRequestRecord, answer: string) =>
      callbacksRef.current.onAnswerQuestion?.(question, answer),
    [],
  );
  const stableOnResolvePermission = useCallback(
    (requestId: string, optionId: string) =>
      callbacksRef.current.onResolvePermission?.(requestId, optionId),
    [],
  );
  const stableOnOpenToolLocation = useCallback(
    (location: ToolCallPreviewLocation) =>
      callbacksRef.current.onOpenToolLocation?.(location),
    [],
  );
  const ownComposer = useRef<ChatComposerHandle | null>(null);
  const attachComposer = useCallback(
    (handle: ChatComposerHandle | null) => {
      ownComposer.current = handle;
      if (typeof composerRef === "function") composerRef(handle);
      else if (composerRef)
        (composerRef as RefObject<ChatComposerHandle | null>).current = handle;
    },
    [composerRef],
  );
  const askAbout = useCallback((attachment: ContextItemAttachment) => {
    ownComposer.current?.insertContextMention(attachment);
  }, []);
  const chatContentRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewportElement, setViewportElement] = useState<HTMLDivElement | null>(
    null,
  );
  const attachViewport = useCallback((element: HTMLDivElement | null) => {
    viewportRef.current = element;
    setViewportElement(element);
  }, []);
  const timelineScrollRef = useRef<ChatTimelineScrollHandle | null>(null);
  const userMessageRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const latestMessage = messages.at(-1);
  const stickyUserMessages = useMemo(
    () =>
      conversationGroups.flatMap((group) =>
        group.prompt
          ? [
              {
                attachments: group.prompt.attachments,
                content: group.prompt.content,
                id: group.prompt.id,
              } satisfies UserMessageAnchor,
            ]
          : [],
      ),
    [conversationGroups],
  );
  const setUserMessageRef = useCallback(
    (messageId: string, element: HTMLDivElement | null) => {
      if (element) userMessageRefs.current[messageId] = element;
      else delete userMessageRefs.current[messageId];
    },
    [],
  );
  const {
    activeUserMessageId,
    finishInitialPositioning,
    isNearBottom,
    isNearTop,
    scrollDirection,
    markUserScrollIntent,
    markUserScrollStart,
    holdForDisclosure,
    syncViewportLayout,
    scrollToLatest,
    scrollToTop,
    scrollToUserMessage,
    syncScrollState,
  } = useChatScrollState({
    timelineScrollRef,
    userMessageRefs,
    viewportRef,
  });
  const olderTranscript = useOlderTranscriptLoader(
    sessionId,
    timelineScrollRef,
  );
  useChatReadingPosition(
    `session:${sessionId ?? ""}`,
    () => timelineScrollRef.current?.readPosition() ?? null,
    (position) => {
      if (!timelineScrollRef.current || !isInitialBottomSettled) return false;
      markUserScrollStart(-1);
      return timelineScrollRef.current.restorePosition(position);
    },
  );
  const stableOnSend = useCallback(
    (
      message: string,
      attachments: MessageAttachment[],
      useOppositeFollowUpBehavior?: boolean,
    ): ComposerSendOutcome => {
      callbacksRef.current.onSend(
        message,
        attachments,
        useOppositeFollowUpBehavior,
      );
      scrollToLatest();
      return "sent";
    },
    [scrollToLatest],
  );
  const activeUserNavigationMessageId =
    activeUserMessageId ?? stickyUserMessages.at(-1)?.id ?? null;
  const jumpButton = resolveJumpButton({
    streaming: isRunning,
    isReady: isInitialBottomSettled && timelineGroups.length > 0,
    isNearTop,
    isNearBottom,
    scrollDirection,
  });
  const shouldShowJumpToLatest = jumpButton === "latest";
  const shouldShowJumpToTop = jumpButton === "top";
  const perfScrollSnapshotRef = useRef({
    perfSessionId,
    conversationCount: conversationGroups.length,
  });
  perfScrollSnapshotRef.current = {
    perfSessionId,
    conversationCount: conversationGroups.length,
  };
  const handleUserScrollIntent = useCallback(
    (deltaY?: number) => {
      if (isPerfEnabled()) {
        const snapshot = perfScrollSnapshotRef.current;
        if (snapshot.perfSessionId) {
          const viewport = viewportRef.current;
          markSessionSwitch(snapshot.perfSessionId, "user-scroll-intent", {
            scrollHeight: viewport?.scrollHeight ?? null,
            scrollTop: viewport?.scrollTop ?? null,
            totalConversationCount: snapshot.conversationCount,
          });
        }
      }
      markUserScrollStart(deltaY);
    },
    [markUserScrollStart],
  );
  if (timelineGroups.length === 0 && !isInitialBottomSettled) {
    setIsInitialBottomSettled(true);
  }
  useChatBottomStick({
    chatContentRef,
    isContentReady,
    isContentReadyNow: renderReadiness.isReady,
    isRunning,
    finishInitialPositioning,
    setInitialBottomSettled: setIsInitialBottomSettled,
    status,
    syncViewportLayout,
    stickyUserMessages,
    syncScrollState,
    timelineGroupCount: timelineGroups.length,
    timelineScrollRef,
    viewportRef,
  });

  useChatViewPerfMarkers({
    perfSessionId,
    renderStartedAt,
    messageCount: messages.length,
    conversationCount: conversationGroups.length,
    toolCallCount: toolCalls.length,
    viewportRef,
    isNearBottom,
    navigationMessageCount: stickyUserMessages.length,
    isInitialBottomSettled,
    shouldShowJumpToLatest,
  });

  const showsEmptyState = timelineGroups.length === 0 && !readOnly;

  return (
    <ChatPresentationContext value={presentation}>
      <ChatAskAboutContext value={sessionId ? askAbout : null}>
        <DelegationFoldContext value={delegation.fold}>
          <ChatAssistantRoleContext value={composerRole ?? null}>
            <section className="@container/chat flex h-full flex-col bg-chat-canvas">
              <div className="relative flex-1 overflow-hidden">
                {presentation === "assistant" ? null : (
                  <UserMessageNavigation
                    activeMessageId={activeUserNavigationMessageId}
                    messages={stickyUserMessages}
                    onSelect={scrollToUserMessage}
                  />
                )}
                <RenderReadinessContext value={renderReadiness}>
                  <ScrollArea
                    className={cn(
                      "h-full px-2 @lg/chat:px-3 @3xl/chat:px-6",
                      !isInitialBottomSettled && "opacity-0",
                    )}
                    scrollbarProps={{
                      onPointerDownCapture: markUserScrollIntent,
                    }}
                    viewportProps={{
                      className: "[overflow-anchor:none]",
                      onClickCapture: (event) => {
                        if (isDisclosureToggle(event.target)) {
                          holdForDisclosure();
                        }
                      },
                      onKeyDownCapture: () => handleUserScrollIntent(),
                      onPointerDown: markUserScrollIntent,
                      onPointerDownCapture: markUserScrollIntent,
                      onScroll: (event) => {
                        syncScrollState(stickyUserMessages);
                        if (isInitialBottomSettled) {
                          olderTranscript.loadNearTop(event.currentTarget);
                        }
                      },
                      onTouchMoveCapture: () => handleUserScrollIntent(),
                      onWheelCapture: (event) => {
                        handleUserScrollIntent(event.deltaY);
                        if (event.deltaY < 0 && isInitialBottomSettled) {
                          olderTranscript.loadNearTop(viewportRef.current);
                        }
                      },
                      tabIndex: 0,
                    }}
                    viewportRef={attachViewport}
                  >
                    <ChatContentColumn
                      className={cn(
                        !floatingHeader && "pt-6",
                        floatingHeader && "pt-20",
                        timelineGroups.length === 0 && "pb-6",
                      )}
                      ref={chatContentRef}
                    >
                      {showsEmptyState ? null : timelineGroups.length === 0 ? (
                        <div className="text-chat-fg-muted text-meta">
                          {t("toolCalls.subagentEmpty")}
                        </div>
                      ) : (
                        <>
                          <ChatVirtualTimeline
                            activity={activity}
                            groups={conversationGroups}
                            isRunning={isRunning}
                            latestMessageId={latestMessage?.id ?? null}
                            onAnswerQuestion={stableOnAnswerQuestion}
                            onOpenToolLocation={stableOnOpenToolLocation}
                            onResolvePermission={stableOnResolvePermission}
                            runStartedAt={runStartedAt}
                            scrollRef={timelineScrollRef}
                            setUserMessageRef={setUserMessageRef}
                            showMessageActions={!readOnly}
                            userMessageRefs={userMessageRefs}
                            viewportElement={viewportElement}
                          />
                          {sessionId && !readOnly ? (
                            <ScriptRunProposals
                              key={sessionId}
                              sessionId={sessionId}
                            />
                          ) : null}
                        </>
                      )}
                    </ChatContentColumn>
                  </ScrollArea>
                </RenderReadinessContext>
                {showsEmptyState ? (
                  <div className="absolute inset-0 flex flex-col overflow-y-auto px-2 @lg/chat:px-3 @3xl/chat:px-6">
                    <ChatContentColumn
                      className={cn(
                        emptyStateAlign === "center" && "my-auto py-10",
                        emptyStateAlign === "start" &&
                          !floatingHeader &&
                          "pt-6",
                        emptyStateAlign === "start" &&
                          floatingHeader &&
                          "pt-20",
                      )}
                    >
                      {emptyState ?? <StageIdentity />}
                    </ChatContentColumn>
                  </div>
                ) : null}
                <JumpControls
                  streaming={isRunning && shouldShowJumpToLatest}
                  onJumpToLatest={() => scrollToLatest(true)}
                  onJumpToTop={() => olderTranscript.loadAllThen(scrollToTop)}
                  showJumpToLatest={shouldShowJumpToLatest}
                  showJumpToTop={shouldShowJumpToTop}
                />
              </div>
              <ComposerDock
                chatComposer={chatComposer}
                role={composerRole}
                placeholderOverride={composerPlaceholder}
                sessionId={sessionId}
                agentLabel={agentLabel}
                agentType={agentType}
                attachment={attachment}
                composerContextChips={composerContextChips}
                draftKey={
                  sessionId ? sessionComposerDraftKey(sessionId) : undefined
                }
                sessionModeId={sessionModeId}
                composerRef={attachComposer}
                permissionMode={permissionMode}
                providerSnapshot={providerSnapshot}
                thinkingLevel={thinkingLevel}
                thinkingLevelOptions={thinkingLevelOptions}
                isRunning={isRunning}
                canSendWhileRunning={canSendWhileRunning}
                runtimeCommands={runtime?.commands}
                runtimeMode={runtime?.mode}
                queuedInputs={queuedInputs}
                canSteerQueuedInput={canSteerQueuedInput}
                onClearAttachment={onClearAttachment}
                onSelectSessionMode={onSelectSessionMode}
                onSelectPermissionMode={onSelectPermissionMode}
                onSelectThinkingLevel={onSelectThinkingLevel}
                onSelectRuntimeMode={onSelectRuntimeMode}
                onSelectAgent={onSelectAgent}
                onSend={stableOnSend}
                onStop={onStop}
                onDeleteQueuedInput={onDeleteQueuedInput}
                onSendNowQueuedInput={onSendNowQueuedInput}
                onResumeQueuedInputs={onResumeQueuedInputs}
                onSteerQueuedInput={onSteerQueuedInput}
                onUpdateQueuedInput={onUpdateQueuedInput}
                onResolvePermission={onResolvePermission}
                onResolvePlanApproval={onResolvePlanApproval}
                onDismissPlan={onDismissPlan}
                onTogglePlanCollapsed={onTogglePlanCollapsed}
                pendingPermissionRequest={pendingPermissionRequest}
                pendingPlanApproval={pendingPlanApproval}
                pendingQuestion={pendingQuestion}
                onAnswerQuestion={stableOnAnswerQuestion}
                plan={plan}
                planCollapsed={planCollapsed}
                workspaceRootPath={workspaceRootPath}
                workspaceRootPaths={workspaceRootPaths}
                hideComposer={readOnly}
                parentSessionTitle={parentSessionTitle}
                onOpenParentSession={onOpenParentSession}
              />
            </section>
          </ChatAssistantRoleContext>
        </DelegationFoldContext>
      </ChatAskAboutContext>
    </ChatPresentationContext>
  );
}
