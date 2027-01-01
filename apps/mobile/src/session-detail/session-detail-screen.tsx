import { responseStreamKey, type SavedHost } from "@cocurdex/client-runtime";
import {
  type AgentPlanApprovalOutcome,
  buildMessageContextAttachment,
  type ContextItemAttachment,
  type ImageAttachment,
  isChatSession,
  type MessageAttachment,
  type SessionObservationSnapshot,
  supportsRewind,
  type WorkspaceRecord,
} from "@cocurdex/shared";
import { randomUUID } from "expo-crypto";
import { Stack, useRouter } from "expo-router";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { KeyboardAvoidingView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { usePersonaBubble } from "@/agents";
import {
  PersonaGreetingLine,
  PersonaIntro,
  usePersonaGreeting,
  usePersonaOfSession,
} from "@/assistant";
import { hostConnection } from "@/connection";
import {
  AgentRequestStrip,
  type InteractionActions,
  InteractionDock,
  pendingInteraction,
} from "@/interactions";
import { usePreferences } from "@/preferences";
import {
  ChatSessionRuntime,
  SessionConfigChips,
  useNeedsExecuteToDrive,
} from "@/session-config";
import { useViewedSession } from "@/sessions";
import { layout, space, useThemeColors } from "@/theme";
import {
  type HeaderButtonItem,
  useConfirm,
  useHeaderOverlap,
  useTransitionSettled,
} from "@/ui";
import { Composer } from "./composer";
import { useContextHandoffs } from "./context-handoffs";
import { conversationTranscript } from "./conversation-transcript";
import { pickImages, uploadImage } from "./image-attachments";
import {
  observedMessages,
  observedPhase,
  type SessionPresentation,
  withTurnEnds,
} from "./live-run";
import type { PointedMessage } from "./message-actions-menu";
import {
  type PendingSend,
  pendingSendItem,
  unconfirmedSends,
} from "./pending-send";
import { PromptOutline } from "./prompt-outline";
import {
  loadOlderSessionDetail,
  useSessionDetail,
} from "./session-detail-stores";
import { SessionTitle } from "./session-title";
import { sessionWorkspace, sessionWorkspacePath } from "./session-workspace";
import { StatusLine } from "./status-line";
import { buildTranscript } from "./transcript";
import { condenseTranscript } from "./transcript-activity";
import { type TranscriptHandle, TranscriptView } from "./transcript-view";
import { useResponseStall } from "./use-response-stall";
import { useTeamStopAction } from "./use-team-stop-action";
import { WorkspaceTrustStrip } from "./workspace-trust-strip";

function sessionSubtitle(
  observation: SessionObservationSnapshot | null,
  workspace: WorkspaceRecord | null,
) {
  const model = observation?.session.providerSnapshot?.modelName;
  const parts = [workspace?.name, model].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}

function sessionPresentation(
  personal: boolean,
  chat: boolean,
): SessionPresentation {
  if (personal) return "assistant";
  return chat ? "chat" : "work";
}

function messageTimes(observation: SessionObservationSnapshot | null) {
  return new Map(
    observation
      ? [...observation.messages, ...observation.activeMessages].map(
          (message) => [message.id, message.createdAt],
        )
      : [],
  );
}

function runStartTime(observation: SessionObservationSnapshot | null) {
  const run = observation?.activeRun;
  if (run?.status !== "running") return undefined;
  const time = Date.parse(run.startedAt);
  return Number.isNaN(time) ? undefined : time;
}

export function SessionDetailScreen({
  host,
  sessionId,
  entered = false,
  pendingSend,
}: {
  host: SavedHost;
  sessionId: string;
  entered?: boolean;
  pendingSend?: PendingSend;
}) {
  const router = useRouter();
  const { t } = useTranslation(["sessions", "assistant"]);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const colors = useThemeColors();
  const frame = useHeaderOverlap();
  const bottomInset = Math.max(useSafeAreaInsets().bottom - space.sm, 0);
  const detail = useSessionDetail(host.hostId, sessionId);
  const transcript = useRef<TranscriptHandle>(null);
  const [actionFailed, setActionFailed] = useState(false);
  const transitionSettled = useTransitionSettled();
  const settled = entered || transitionSettled;
  const observation = detail.observation;
  const viewed = useViewedSession(host.hostId, sessionId);
  const workspaces = viewed.workspaces;
  const listed = viewed.sessions.find((entry) => entry.id === sessionId);
  const session = observation?.session ?? listed;
  const chat = session !== undefined && isChatSession(session);
  const persona = usePersonaOfSession(host.hostId, sessionId);
  const personaBubble = usePersonaBubble(persona?.role ?? null);
  const greeting = usePersonaGreeting(host.hostId, persona?.id ?? null);
  const workspace = sessionWorkspace(observation, workspaces);
  const workspacePath = sessionWorkspacePath(observation, workspace);
  const running =
    observation?.session.status === "running" ||
    observation?.activeRun?.status === "running";
  const runStartedAt = runStartTime(observation);
  const responseStalled = useResponseStall(
    running ? responseStreamKey(observedMessages(observation)) : null,
  );
  const [sends, setSends] = useState<readonly PendingSend[]>(() =>
    pendingSend ? [pendingSend] : [],
  );
  const unconfirmed = useMemo(
    () =>
      observation
        ? unconfirmedSends(
            sends,
            observation.messages,
            observation.activeMessages,
          )
        : sends,
    [sends, observation],
  );
  const conversation = persona !== null || chat;
  const presentation = sessionPresentation(persona !== null, chat);
  const handoffs = useContextHandoffs(
    host.hostId,
    sessionId,
    presentation === "work",
  );
  const { activityDisplay } = usePreferences();
  const items = useMemo(() => {
    const transcriptItems = [
      ...(observation
        ? buildTranscript({
            ...observation,
            workspacePath,
            personal: persona !== null,
          })
        : []),
      ...unconfirmed.map(pendingSendItem),
    ];
    const busy = running || unconfirmed.length > 0;
    const live = {
      running: busy,
      phase: observedPhase(presentation, observation, running, responseStalled),
      startedAt: runStartedAt,
    };
    const condensed =
      presentation === "assistant"
        ? conversationTranscript(transcriptItems, {
            live,
            times: messageTimes(observation),
          })
        : condenseTranscript(
            transcriptItems,
            observation?.toolCalls ?? [],
            live,
            activityDisplay,
          );
    return withTurnEnds(
      condensed,
      observation?.turnStats ?? {},
      presentation !== "assistant",
    );
  }, [
    observation,
    workspacePath,
    running,
    unconfirmed,
    runStartedAt,
    presentation,
    persona,
    responseStalled,
    activityDisplay,
  ]);
  const pending = observation
    ? pendingInteraction(observation.interactions)
    : null;
  const connection = hostConnection(host.hostId);
  const canInteract = host.scopes.includes("interact");
  const unattended = useNeedsExecuteToDrive(host, sessionId);
  const needsExecute = !chat && unattended;
  const canApprove = host.scopes.includes("approvals");
  const canConfigure = host.scopes.includes("execute");
  const canFork = !chat && canConfigure;
  const canReadFiles = !chat && host.scopes.includes("files.read");
  const canRewind =
    session !== undefined &&
    supportsRewind(session.agentType) &&
    host.scopes.includes("files.write");
  const failed = observation?.session.status === "error";

  const attempt = async (run: () => Promise<unknown>) => {
    setActionFailed(false);
    try {
      await run();
      return true;
    } catch {
      setActionFailed(true);
      return false;
    }
  };

  const actions: InteractionActions = {
    resolvePermission: async (requestId, optionId) => {
      await attempt(() =>
        connection.request("permission.resolve", { requestId, optionId }),
      );
    },
    answerQuestion: async (questionId, answer) => {
      await attempt(() =>
        connection.request("question.resolve", { questionId, answer }),
      );
    },
    resolvePlan: (approvalId, outcome: AgentPlanApprovalOutcome) => {
      void attempt(() =>
        connection.request("planApproval.resolve", {
          approvalId,
          decision: { outcome },
        }),
      );
    },
  };

  const [pointed, setPointed] = useState<ContextItemAttachment | null>(null);
  const ask = (message: PointedMessage) =>
    setPointed(
      buildMessageContextAttachment({
        sessionId,
        id: message.id,
        role: "assistant",
        text: message.text,
      }),
    );

  const send = async (content: string, images: ImageAttachment[]) => {
    const messageId = randomUUID();
    const quoted = pointed;
    const attachments: MessageAttachment[] = quoted
      ? [quoted, ...images]
      : images;
    setPointed(null);
    const pending: PendingSend = {
      id: messageId,
      text: content,
      images,
      quotes: quoted ? [quoted.title] : undefined,
    };
    setSends((current) => [...current, pending]);
    const sent = await attempt(() =>
      connection.command(
        "session.send",
        {
          sessionId,
          messageId,
          content,
          attachments,
          thinkingLevel:
            observation?.session.providerSnapshot?.thinkingLevel ?? undefined,
        },
        { idempotencyKey: messageId },
      ),
    );
    if (!sent) {
      setSends((current) => current.filter((entry) => entry.id !== messageId));
      setPointed((current) => current ?? quoted);
    } else {
      setRewound((current) =>
        current.text ? { ...current, text: "" } : current,
      );
    }
    return sent;
  };

  const fork = (throughMessageId: string) => {
    void attempt(async () => {
      const forked = await connection.request("session.fork", {
        sessionId,
        throughMessageId,
        title: t("message.forkTitle", { title }),
      });
      router.push({
        pathname: "/session/[hostId]/[sessionId]",
        params: { hostId: host.hostId, sessionId: forked.id },
      });
    });
  };

  const [rewound, setRewound] = useState({ revision: 0, text: "" });
  const rewind = (messageId: string) =>
    confirm({
      title: t("message.rewindTitle"),
      message: t("message.rewindMessage"),
      cancelLabel: t("actions.cancel"),
      confirmLabel: t("message.rewindConfirm"),
      destructive: true,
      onConfirm: () =>
        void attempt(async () => {
          const result = await connection.request("session.rewind", {
            sessionId,
            messageId,
          });
          if (result.status !== "rewound") throw new Error(result.status);
          setSends([]);
          setRewound((current) => ({
            revision: current.revision + 1,
            text: result.prompt,
          }));
        }),
    });

  const stop = () => {
    void attempt(() => connection.request("session.stop", { sessionId }));
  };

  const title =
    persona?.role.name ?? observation?.session.title ?? listed?.title ?? "";
  const showIntro =
    persona !== null &&
    detail.loaded &&
    !running &&
    items.length === 0 &&
    canInteract;
  const status = failed ? t("detail.failed") : null;
  const personaPlaceholder = persona
    ? t("assistant:thread.placeholder", { name: persona.role.name })
    : undefined;

  const teamStop = useTeamStopAction(
    host.hostId,
    sessionId,
    presentation === "work" && canInteract,
    () => setActionFailed(true),
  );
  const personaActions: HeaderButtonItem[] = persona
    ? [
        {
          key: "overview",
          icon: { ios: "square.grid.2x2", android: "dashboard" },
          label: t("assistant:overview.title"),
          onPress: () =>
            router.push({
              pathname: "/assistant-overview/[hostId]/[agentId]",
              params: { hostId: host.hostId, agentId: persona.id },
            }),
        },
      ]
    : [];
  const headerActions = teamStop.action
    ? [...personaActions, teamStop.action]
    : personaActions;

  let composerAccessory: ReactNode;
  if (presentation === "work") {
    composerAccessory = (
      <SessionConfigChips host={host} sessionId={sessionId} />
    );
  } else if (presentation === "chat" && session && canConfigure) {
    composerAccessory = (
      <ChatSessionRuntime
        host={host}
        session={session}
        onFailed={() => setActionFailed(true)}
      />
    );
  }

  const [dockHeight, setDockHeight] = useState<number | null>(null);
  let body: ReactNode;
  const dockInset = { paddingBottom: dockHeight ?? 0 };
  if (detail.loaded && detail.missing) {
    body = (
      <View style={[styles.center, dockInset]}>
        <Text style={{ color: colors.mutedForeground }}>
          {t("detail.missing")}
        </Text>
      </View>
    );
  } else if (!settled) {
    body = <View style={styles.fill} />;
  } else if (showIntro) {
    body = (
      <View style={[styles.fill, dockInset]}>
        {greeting && persona ? (
          <PersonaGreetingLine role={persona.role} />
        ) : (
          <PersonaIntro onPick={(text) => void send(text, [])} />
        )}
      </View>
    );
  } else {
    body = (
      <TranscriptView
        ref={transcript}
        sentMessageId={sends.at(-1)?.id}
        items={items}
        presentation={presentation}
        userBubble={personaBubble ?? undefined}
        bottomInset={dockHeight ?? 0}
        onReachOldest={
          observation?.olderBeforeSeq == null
            ? undefined
            : () => void loadOlderSessionDetail(host.hostId, sessionId)
        }
        actions={{
          hostId: host.hostId,
          fileRoot: canReadFiles ? workspacePath : undefined,
          onOpenImage: (attachment) =>
            router.push({
              pathname: "/image/[hostId]",
              params: {
                hostId: host.hostId,
                filePath: attachment.filePath,
                name: attachment.name,
              },
            }),
          onFork: canFork ? fork : null,
          onAsk: canInteract ? ask : null,
          onRewind: canRewind && !running ? rewind : null,
          assistantRole: persona?.role ?? null,
          handoffs,
          onOpenTool: (toolCallId) =>
            router.push({
              pathname: "/tool-call/[hostId]/[sessionId]/[toolCallId]",
              params: { hostId: host.hostId, sessionId, toolCallId },
            }),
        }}
        footer={
          status ? <StatusLine text={status} failed={failed} /> : undefined
        }
      />
    );
  }

  return (
    <>
      <Stack.Screen
        options={{
          title,
          headerLargeTitle: false,
          headerTitle: () => (
            <SessionTitle
              title={title}
              avatar={persona?.role ?? null}
              subtitle={
                persona
                  ? null
                  : sessionSubtitle(observation, chat ? null : workspace)
              }
            />
          ),
        }}
      />
      <PromptOutline
        items={conversation ? [] : items}
        actions={headerActions}
        onJump={(id) => transcript.current?.jumpToItem(id)}
      />
      <View ref={frame.ref} style={styles.fill} onLayout={frame.onLayout}>
        <KeyboardAvoidingView
          style={[styles.fill, { backgroundColor: colors.background }]}
          behavior="padding"
          keyboardVerticalOffset={frame.windowTop - bottomInset}
        >
          <View style={styles.fill}>
            {dockHeight === null ? null : body}
            <View
              pointerEvents="box-none"
              style={[styles.dock, { paddingBottom: bottomInset }]}
              onLayout={(event) =>
                setDockHeight(event.nativeEvent.layout.height)
              }
            >
              {canInteract && needsExecute ? (
                <Text
                  testID="session-needs-execute"
                  style={[styles.error, { color: colors.mutedForeground }]}
                >
                  {t("detail.needsExecute")}
                </Text>
              ) : null}
              {actionFailed ? (
                <Text
                  accessibilityRole="alert"
                  style={[styles.error, { color: colors.destructive }]}
                >
                  {t("detail.actionFailed")}
                </Text>
              ) : null}
              {pending ? null : (
                <WorkspaceTrustStrip
                  hostId={host.hostId}
                  workspace={workspace}
                  canTrust={canConfigure}
                  onFailed={() => setActionFailed(true)}
                />
              )}
              {pending ? null : (
                <AgentRequestStrip
                  hostId={host.hostId}
                  sessionId={sessionId}
                  canResolve={canApprove}
                  onFailed={() => setActionFailed(true)}
                />
              )}
              {pending ? (
                <InteractionDock
                  pending={pending}
                  canApprove={canApprove}
                  actions={actions}
                />
              ) : (
                <Composer
                  key={rewound.revision}
                  initialText={rewound.text}
                  running={running}
                  canSend={
                    canInteract &&
                    !needsExecute &&
                    detail.loaded &&
                    !detail.missing
                  }
                  placeholder={chat ? t("chat.prompt") : personaPlaceholder}
                  onSend={send}
                  onStop={stop}
                  onPickImages={pickImages}
                  onUploadImage={(image) => uploadImage(host.hostId, image)}
                  accessory={composerAccessory}
                  quote={
                    pointed
                      ? { text: pointed.title, onClear: () => setPointed(null) }
                      : null
                  }
                />
              )}
            </View>
          </View>
        </KeyboardAvoidingView>
      </View>
      {teamStop.dialog}
      {confirmDialog}
    </>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  dock: { position: "absolute", left: 0, right: 0, bottom: 0 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  error: {
    fontSize: 13,
    paddingHorizontal: layout.sideMargin,
    paddingBottom: space.xs,
  },
});
