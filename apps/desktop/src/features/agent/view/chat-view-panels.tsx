import type {
  AgentId,
  AgentPermissionMode,
  AgentPermissionRequestRecord,
  AgentPlanApprovalDecision,
  AgentPlanApprovalRecord,
  AgentProviderSnapshot,
  AgentQuestionRequestRecord,
  AgentRoleRecord,
  AgentSessionMode,
  AgentSlashCommand,
  AgentThinkingLevel,
  MessageAttachment,
  ThinkingLevelOption,
} from "@cocurdex/shared";
import { useAtomValue, useSetAtom } from "jotai";
import { Pencil } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { useTranslation } from "react-i18next";
import { JumpControls } from "@/components/chat";
import { Button, Text } from "@/components/ui";
import {
  ChatComposer,
  type ChatComposerHandle,
  ComposerDockFrame,
  type ComposerSendOutcome,
  queuedEditComposerDraftKey,
} from "@/features/composer";
import { ScriptRunPanel, sessionsAtom, TeamPanel } from "@/features/sessions";
import { WorkspaceTrustNotice } from "@/features/workspaces";
import { AgentRequestPanel } from "../agent-requests/agent-request-panel";
import { useChatPresentation } from "../chat-display";
import { PermissionCard, permissionsBySessionAtom } from "../permission";
import { PlanApprovalCard, PlanPanel, type SessionPlan } from "../plan";
import { QuestionCard, questionsBySessionAtom } from "../question";
import {
  beginQueuedInputEditAtom,
  editingQueuedInputBySessionAtom,
  endQueuedInputEditAtom,
  pausedQueueSessionIdsAtom,
  type QueuedAgentInputItem,
  QueuedInputShelf,
} from "../queued-input";
import type { ChatComposerOverride } from "./chat-view-types";

export { JumpControls };

interface ChatComposerControls {
  chatComposer?: ChatComposerOverride;
  agentLabel: string;
  sessionId?: string;
  agentType?: AgentId;
  attachment?: MessageAttachment;
  composerContextChips?: ReactNode;
  draftKey?: string;
  sessionModeId: string | null;
  permissionMode?: AgentPermissionMode | null;
  providerSnapshot?: AgentProviderSnapshot | null;
  thinkingLevel?: AgentThinkingLevel | null;
  thinkingLevelOptions?: ThinkingLevelOption[];
  isRunning: boolean;
  role?: AgentRoleRecord | null;
  placeholderOverride?: string;
  canSendWhileRunning?: boolean;
  runtimeCommands?: AgentSlashCommand[] | null;
  runtimeMode?: {
    availableModes: AgentSessionMode[];
    currentModeId: string;
  } | null;
  pendingPermissionRequest?: AgentPermissionRequestRecord | null;
  pendingPlanApproval?: AgentPlanApprovalRecord | null;
  queuedInputs?: QueuedAgentInputItem[];
  canSteerQueuedInput?: boolean;
  plan?: SessionPlan | null;
  workspaceRootPath?: string | null;
  workspaceRootPaths?: string[];
  composerRef?: Ref<ChatComposerHandle>;
  onClearAttachment?(): void;
  onSelectSessionMode?(modeId: string): void;
  onSelectPermissionMode?(mode: AgentPermissionMode): void;
  onSelectThinkingLevel?(level: AgentThinkingLevel): void;
  onSelectRuntimeMode?(modeId: string): void;
  onSelectAgent?(agentType: AgentId): void;
  onSend(
    message: string,
    attachments: MessageAttachment[],
    useOppositeFollowUpBehavior?: boolean,
  ): ComposerSendOutcome | Promise<ComposerSendOutcome>;
  onStop?(): void;
  onDeleteQueuedInput?(item: QueuedAgentInputItem): Promise<void>;
  onSendNowQueuedInput?(item: QueuedAgentInputItem): Promise<void>;
  onResumeQueuedInputs?(sessionId: string): Promise<void>;
  onSteerQueuedInput?(item: QueuedAgentInputItem): Promise<void>;
  onUpdateQueuedInput?(
    item: QueuedAgentInputItem,
    content: string,
    attachments: MessageAttachment[],
  ): Promise<void>;
  onResolvePermission?(
    requestId: string,
    optionId: string,
  ): Promise<boolean | undefined> | undefined;
  onResolvePlanApproval?(
    approvalId: string,
    decision: AgentPlanApprovalDecision,
  ): Promise<void> | void;
  onDismissPlan?(): void;
  onTogglePlanCollapsed?(): void;
  planCollapsed?: boolean;
  pendingQuestion?: AgentQuestionRequestRecord | null;
  onAnswerQuestion?(
    question: AgentQuestionRequestRecord,
    answer: string,
  ): Promise<void> | void;
  hideComposer?: boolean;
  parentSessionTitle?: string | null;
  onOpenParentSession?(): void;
}

function collectPendingPrompts(
  permissionsBySession: Record<string, AgentPermissionRequestRecord[]>,
  questionsBySession: Record<string, AgentQuestionRequestRecord[]>,
) {
  const prompts: Record<string, string> = {};
  for (const [sessionId, permissions] of Object.entries(permissionsBySession)) {
    const pending = permissions.find((item) => item.status === "pending");
    if (pending) prompts[sessionId] = pending.title;
  }
  for (const [sessionId, questions] of Object.entries(questionsBySession)) {
    const pending = questions.find((item) => item.status === "pending");
    if (pending) prompts[sessionId] = pending.question;
  }
  return prompts;
}

export function ComposerDock({
  chatComposer,
  composerRef,
  isRunning,
  pendingPermissionRequest,
  pendingPlanApproval,
  queuedInputs = [],
  canSteerQueuedInput = false,
  plan = null,
  planCollapsed = false,
  onDismissPlan,
  onTogglePlanCollapsed,
  onResolvePermission,
  onResolvePlanApproval,
  pendingQuestion,
  onAnswerQuestion,
  onDeleteQueuedInput,
  onSendNowQueuedInput,
  onResumeQueuedInputs,
  onSteerQueuedInput,
  onUpdateQueuedInput,
  hideComposer = false,
  parentSessionTitle,
  onOpenParentSession,
  composerContextChips,
  ...composerProps
}: ChatComposerControls) {
  const { t } = useTranslation("agent");
  const presentation = useChatPresentation();
  const permissionsBySession = useAtomValue(permissionsBySessionAtom);
  const questionsBySession = useAtomValue(questionsBySessionAtom);
  const pausedQueueSessionIds = useAtomValue(pausedQueueSessionIdsAtom);
  const queuePaused =
    !isRunning &&
    composerProps.sessionId !== undefined &&
    pausedQueueSessionIds.has(composerProps.sessionId);
  const pendingPromptBySession = collectPendingPrompts(
    permissionsBySession,
    questionsBySession,
  );
  const editingBySession = useAtomValue(editingQueuedInputBySessionAtom);
  const beginQueuedEdit = useSetAtom(beginQueuedInputEditAtom);
  const endQueuedEdit = useSetAtom(endQueuedInputEditAtom);
  const sessionId = composerProps.sessionId;
  const workspaceId = useAtomValue(sessionsAtom).find(
    (session) => session.id === sessionId,
  )?.workspaceId;
  const editingMessageId = sessionId ? editingBySession[sessionId] : undefined;
  const editingItem = editingMessageId
    ? queuedInputs.find((item) => item.messageId === editingMessageId)
    : undefined;
  const cancelQueuedEdit = () => {
    if (sessionId) endQueuedEdit({ sessionId });
  };
  const queuedEditComposer =
    editingItem && onUpdateQueuedInput
      ? {
          attachment: undefined,
          autoFocus: true,
          canSendWhileRunning: true,
          draftKey: queuedEditComposerDraftKey(editingItem.messageId),
          onClearAttachment: undefined,
          onSend: async (message: string, attachments: MessageAttachment[]) => {
            await onUpdateQueuedInput(editingItem, message, attachments);
            cancelQueuedEdit();
            return "sent" as const;
          },
        }
      : null;

  return (
    <ComposerDockFrame className="bg-linear-to-t from-chat-fade via-chat-fade to-transparent">
      <div className="absolute inset-x-0 bottom-full z-10 -mx-1 -mt-1 mb-1 flex max-h-[75dvh] min-w-0 flex-col gap-2 overflow-y-auto overscroll-contain p-1">
        {!hideComposer ? (
          <WorkspaceTrustNotice workspaceId={workspaceId} />
        ) : null}
        {plan && !hideComposer ? (
          <PlanPanel
            collapsed={planCollapsed}
            isRunning={isRunning}
            onDismiss={onDismissPlan}
            onToggleCollapsed={onTogglePlanCollapsed}
            plan={plan}
          />
        ) : null}
        {composerProps.sessionId && !hideComposer ? (
          <ScriptRunPanel
            key={`script-runs:${composerProps.sessionId}`}
            sessionId={composerProps.sessionId}
          />
        ) : null}
        {composerProps.sessionId && !hideComposer ? (
          <TeamPanel
            key={composerProps.sessionId}
            pendingPromptBySession={pendingPromptBySession}
            sessionId={composerProps.sessionId}
          />
        ) : null}
        {composerProps.sessionId && !hideComposer ? (
          <AgentRequestPanel
            key={`agent-requests:${composerProps.sessionId}`}
            sessionId={composerProps.sessionId}
          />
        ) : null}
        {queuedInputs.length > 0 &&
        !hideComposer &&
        onDeleteQueuedInput &&
        onSendNowQueuedInput &&
        onSteerQueuedInput &&
        onUpdateQueuedInput ? (
          <QueuedInputShelf
            isRunning={isRunning}
            items={queuedInputs}
            onDelete={onDeleteQueuedInput}
            onSendNow={onSendNowQueuedInput}
            onResume={queuePaused ? onResumeQueuedInputs : undefined}
            onSteer={onSteerQueuedInput}
            editingMessageId={editingItem?.messageId ?? null}
            onEdit={beginQueuedEdit}
            canSteerQueuedInput={canSteerQueuedInput && isRunning}
          />
        ) : null}
        {pendingPlanApproval ? (
          <PlanApprovalCard
            approval={pendingPlanApproval}
            onResolve={onResolvePlanApproval}
          />
        ) : null}
        {pendingPermissionRequest ? (
          <PermissionCard
            onResolve={onResolvePermission}
            permission={pendingPermissionRequest}
            variant="dock"
          />
        ) : null}
        {pendingQuestion ? (
          <QuestionCard
            onAnswer={onAnswerQuestion}
            question={pendingQuestion}
            variant="dock"
          />
        ) : null}
        {queuedEditComposer && !hideComposer ? (
          <div
            className="flex min-w-0 items-center gap-1.5 rounded-control border border-chat-border-soft bg-chat-surface-raised py-1 ps-3 pe-1 shadow-chat-soft"
            role="status"
          >
            <Pencil
              aria-hidden="true"
              className="size-3.5 shrink-0 text-chat-fg-subtle"
            />
            <Text className="min-w-0 flex-1 text-chat-fg-muted" size="meta">
              {t("queue.editingBanner")}
            </Text>
            <Button onClick={cancelQueuedEdit} size="sm" variant="ghost">
              {t("queue.cancel")}
            </Button>
          </div>
        ) : null}
      </div>
      {hideComposer ? (
        <div className="flex min-w-0 items-center gap-2 rounded-control border border-chat-border-soft bg-chat-surface-raised px-3 py-2">
          <span className="min-w-0 flex-1 truncate text-meta text-chat-fg-muted">
            {t("toolCalls.subagentReadOnly")}
          </span>
          {onOpenParentSession ? (
            <button
              className="shrink-0 text-meta text-chat-link"
              onClick={onOpenParentSession}
              type="button"
            >
              {parentSessionTitle
                ? t("toolCalls.openParentSessionNamed", {
                    title: parentSessionTitle,
                  })
                : t("toolCalls.openParentSession")}
            </button>
          ) : null}
        </div>
      ) : (
        <ChatComposer
          {...composerProps}
          isRunning={isRunning}
          ref={composerRef}
          runtimeControls={presentation !== "assistant"}
          contextChips={queuedEditComposer ? undefined : composerContextChips}
          {...queuedEditComposer}
          {...(chatComposer
            ? {
                mode: "chat" as const,
                controls: chatComposer.controls,
                footerTrailing: chatComposer.footerTrailing,
              }
            : {})}
        />
      )}
    </ComposerDockFrame>
  );
}
