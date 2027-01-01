import { EventEmitter } from "node:events";
import os, { homedir } from "node:os";
import { closeDurableHosts } from "@windilo/agent-adapters";
import { loginPiProvider } from "@windilo/agent-adapters/provider-auth";
import type { PersonalAgentRow } from "@windilo/db";
import { DAEMON_PROTOCOL_VERSION } from "@windilo/rpc";
import type {
  AgentEvent,
  AgentId,
  AgentPlanApprovalDecision,
  AgentRoleRecord,
  AgentRuntimeProviderConfig,
  AppBootstrapData,
  ArchiveSessionsResult,
  CreateSessionPayload,
  FollowUpRecord,
  ForkSessionPayload,
  GetToolCallResultInput,
  MessageAttachment,
  MessageRecord,
  QueuedAgentInputRecord,
  RefineSessionTitlePayload,
  RewindSessionPayload,
  RoutineRunRecord,
  SaveAgentRolePayload,
  SendSessionCommand,
  SessionConfiguration,
  SessionRecord,
  SetSessionPinnedPayload,
  SyncPullInput,
  SyncPullResult,
  TurnChangeDiffRequest,
  TurnChangeFileContentRequest,
  UndoTurnChangesInput,
  UpdateSessionAttentionPayload,
  UpdateSessionRuntimePayload,
  UpdateSessionTitlePayload,
  WindiloDaemonEvent,
} from "@windilo/shared";
import {
  type AgentRequestRecord,
  ASSISTANT_QUEUE_PAUSED_SETTING_KEY,
  type AssistantGoal,
  type AssistantQueueState,
  buildPolicy,
  type HostPrincipal,
  handoffFiles,
  type IssueActor,
  isAgentEvent,
  isFeatureEnabled,
  isSessionRuntimeEvent,
  isToolCallId,
  type MessageOrigin,
  OFFICIAL_PUSH_GATEWAY_URL,
  PERSONAL_AGENT_RUNTIME_ID,
  PERSONAL_WORKSPACE_ID,
  type ReopenGoalPayload,
  toolMayMutateWorkspace,
  untrustedPermissionMode,
  validateSessionId,
} from "@windilo/shared";
import { AcpRegistryService, AgentAuthService } from "./acp-registry";
import { AgentRequestService } from "./agent-requests";
import { AgentToolBridge, registerDaemonAgentTools } from "./agent-tools";
import { AgentCatalog, AgentRoleService } from "./agents";
import { ApplicationActions } from "./application-actions";
import { ApplicationService } from "./application-service";
import { AssistantSessions } from "./assistant/assistant-sessions";
import { DaemonAttachmentStore } from "./attachment-store";
import { DaemonBackgroundService, type DaemonRuntime } from "./background";
import { DaemonCommitMessageService } from "./commit-message";
import { DaemonSettingsService } from "./daemon-settings";
import { DaemonDataService } from "./data-service";
import { DaemonDeckService, DeckAssetStore } from "./decks";
import {
  DelegationModule,
  type OwnershipDependencies,
  pendingInteractionKind,
  RemoteWorkHost,
  sessionTakenOver,
  WorkReports,
  WorkStallMonitor,
} from "./delegation";
import { isWorkWorkspace } from "./delegation/work-targets";
import { logDaemonDiagnostic } from "./diagnostics";
import { loadExecutionTree } from "./execution-tree";
import {
  createGoalIssues,
  GoalQueue,
  GoalService,
  reopenGoal,
  WorkGoals,
} from "./goals";
import {
  createTrafficMeter,
  HostAccessService,
  LOCAL_REQUEST_CONTEXT,
  listHostAddresses,
  type TrafficMeter,
} from "./host-access";
import {
  createHostKeyStore,
  daemonNoiseCrypto,
  type HostKeyStore,
} from "./host-access/host-key-store";
import { InboxService } from "./inbox/inbox-service";
import { DaemonMcpService } from "./mcp-service";
import { cleanUpToldLedgers, MemoryService } from "./memory";
import { OutboxService } from "./outbox";
import { getDefaultUserDataPath } from "./paths";
import { DaemonPdfAnnotationsService } from "./pdf-annotations";
import { PeerMessagingService } from "./peer-messaging";
import {
  AssistantBackground,
  AssistantMetrics,
  FollowUpService,
  listWorkCleanup,
  PersonaDeliveryBridge,
  PersonalAgentService,
  personaGreetingPrompt,
  renderAssistantTurnState,
  unansweredInputsBefore,
} from "./personal";
import { DaemonProviderService } from "./provider";
import { generateSessionText } from "./provider/session-title";
import {
  createCredentialVault,
  headlessCredentialStore,
  ProviderCredentials,
  ProviderLoginSessions,
} from "./provider-credentials";
import { PushService, type PushTrigger, pushTriggerForEvent } from "./push";
import {
  createRemoteHostStore,
  RemoteHosts,
  remoteWorkGateway,
} from "./remote-hosts";
import { createRoutineSessions, RoutineService } from "./routines";
import { AgentRuntimeManager, type RuntimePersistence } from "./runtime";
import { ScriptRunModule } from "./script-run";
import { DaemonSearchService } from "./search-service";
import {
  DurableTurnRecovery,
  RunCapacity,
  SessionCommandQueue,
  SessionConfigService,
  SessionFollowUpQueue,
  SessionLifecycleService,
  SessionQueueDispatcher,
  SessionRewindService,
  SessionRunCoordinator,
  type SessionRuntimeMessage,
  SessionTitles,
  type SessionTurnOutcome,
  SessionTurnService,
  TurnStartContext,
} from "./session-control";
import { SessionRuntimeStates } from "./session-control/runtime-states";
import { DaemonSkillLibraryService } from "./skills";
import { DaemonSkillsService } from "./skills-service";
import { DaemonState } from "./state";
import { pullSync } from "./sync/sync-pull";
import { createKeepAwake } from "./system";
import { TeamModule, type TeammateReportCommand } from "./team";
import { TerminalService } from "./terminal";
import {
  createWaitService,
  isWaitSignIn,
  type WaitService,
  waitLabel,
} from "./waits";
import {
  createWorkspaceChangeCoordinator,
  type WorkspaceChangeCoordinator,
} from "./workspace-changes";
import { WorkspaceHost, withMissingRootPaths } from "./workspace-host";
import { WorktreeLifecycle } from "./worktree-lifecycle";

export interface WindiloDaemonServiceOptions {
  runtimeFingerprint: string;
  socketPath?: string;
  startedAt?: string;
  userDataPath: string;
  agentToolsUrl?: string;
  localToken?: string;
  autoStartMemory?: boolean;
  runtime?: DaemonRuntime;
}

export interface WindiloDaemonStatus {
  hostId: string;
  pid: number;
  protocolVersion: number;
  runtimeFingerprint: string;
  socketPath: string;
  startedAt: string;
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

/** Past this the provider has dropped its cache, so a new thread costs less than the old history. */
/** Changes that can make room for, unblock, or add queued work. */
const QUEUE_AREAS = new Set<string>(["personal", "issues", "workspaces"]);

const BACKGROUND_THREAD_IDLE_MS = 60 * 60 * 1000;
const CHECKPOINT_RECONCILE_INTERVAL_MS = 6 * 60 * 60 * 1000;

export class WindiloDaemonService {
  readonly events = new EventEmitter();
  readonly agents: AgentCatalog;
  readonly agentRoles: AgentRoleService;
  readonly agentTools: AgentToolBridge;
  readonly peerMessaging: PeerMessagingService;
  readonly team: TeamModule;
  readonly delegations: DelegationModule;
  private readonly workOwnership: OwnershipDependencies;
  private readonly workStalls: WorkStallMonitor;
  readonly remoteHosts: RemoteHosts;
  readonly remoteWork: RemoteWorkHost;
  readonly scriptRuns: ScriptRunModule;
  readonly dataService: DaemonDataService;
  readonly decks: DaemonDeckService;
  readonly personalAgents: PersonalAgentService;
  readonly routines: RoutineService;
  readonly followUps: FollowUpService;
  readonly agentRequests: AgentRequestService;
  readonly inbox: InboxService;
  readonly assistant: AssistantSessions;
  private readonly outbox: OutboxService;
  readonly providerService: DaemonProviderService;
  readonly acpRegistry: AcpRegistryService;
  readonly agentAuth: AgentAuthService;
  readonly providerCredentials: ProviderCredentials;
  readonly providerLogins: ProviderLoginSessions;
  /** Sessions whose running turn already asked the user; its end is not announced on top. */
  private readonly askedThisTurn = new Set<string>();
  private startupRecovery: Promise<void> | null = null;
  private stopping = false;
  readonly commitMessageService: DaemonCommitMessageService;
  readonly memory: MemoryService;
  private readonly turnStart: TurnStartContext;
  private readonly titles: SessionTitles;
  private readonly sessionConfig: SessionConfigService;
  private readonly sessionTurns: SessionTurnService;
  private readonly sessionLifecycle: SessionLifecycleService;
  private readonly sessionRewind: SessionRewindService;
  private readonly durableRecovery: DurableTurnRecovery;
  private readonly queueDispatcher: SessionQueueDispatcher;
  private readonly personaDelivery: PersonaDeliveryBridge;
  readonly mcp: DaemonMcpService;
  readonly applications: ApplicationService;
  readonly goals: GoalService;
  readonly applicationActions: ApplicationActions;
  readonly waits: WaitService;
  readonly assistantMetrics: AssistantMetrics;
  private readonly goalQueue: GoalQueue;
  readonly assistantBackground: AssistantBackground;
  readonly pdfAnnotationsService: DaemonPdfAnnotationsService;
  readonly attachments: DaemonAttachmentStore;
  readonly workspaces: WorkspaceHost;
  readonly settings: DaemonSettingsService;
  readonly runtime: AgentRuntimeManager;
  readonly searchService: DaemonSearchService;
  readonly terminals: TerminalService;
  readonly skillsService: DaemonSkillsService;
  readonly skillLibrary: DaemonSkillLibraryService;
  readonly state: DaemonState;
  readonly hostAccess: HostAccessService;
  readonly push: PushService;
  readonly background: DaemonBackgroundService;
  private readonly keepAwake = createKeepAwake({
    platform: process.platform,
    pid: process.pid,
    onError: (error) =>
      logDaemonDiagnostic("warn", "daemon.keepAwakeFailed", { error }),
  });
  private keepAwakeSync: Promise<void> = Promise.resolve();
  readonly remoteTraffic: TrafficMeter = createTrafficMeter();
  readonly hostAccessReady: Promise<void>;
  readonly workspaceChanges: WorkspaceChangeCoordinator;
  private readonly runtimeFingerprint: string;
  private readonly socketPath: string;
  private readonly startedAt: string;
  private readonly userDataPath: string;
  readonly hostKeys: HostKeyStore;
  private readonly sessionCommands = new SessionCommandQueue();
  readonly runs: SessionRunCoordinator;
  readonly worktrees: WorktreeLifecycle;
  private readonly queuedFollowUps: SessionFollowUpQueue;
  private readonly sessionRuntimeStates = new SessionRuntimeStates();
  private readonly runCapacity: RunCapacity;
  private shutdownPromise: Promise<void> | null = null;
  private readonly checkpointReconcileTimer: NodeJS.Timeout;

  constructor(options: WindiloDaemonServiceOptions) {
    this.runtimeFingerprint = options.runtimeFingerprint;
    this.socketPath = options.socketPath ?? "";
    this.startedAt = options.startedAt ?? new Date().toISOString();
    this.userDataPath = options.userDataPath;
    this.state = new DaemonState(options.userDataPath);
    this.inbox = new InboxService({
      state: this.state,
      runtime: {
        getPendingInteractions: () => this.runtime.getPendingInteractions(),
      },
      routines: () => this.routines,
      announceSessionsChanged: () => this.announceSessionsChanged(),
    });
    this.assistant = new AssistantSessions({
      state: this.state,
      agents: {
        readDisabledAgentIds: () => this.agents.readDisabledAgentIds(),
        detectAgents: () => this.agents.detectAgents(),
      },
      saveSessionConfiguration: (configuration) =>
        this.saveSessionConfiguration(configuration),
      announceSessionsChanged: () => this.announceSessionsChanged(),
    });
    this.queuedFollowUps = new SessionFollowUpQueue(this.state);
    this.hostKeys = createHostKeyStore(options.userDataPath);
    this.hostAccess = new HostAccessService({
      localToken: options.localToken ?? crypto.randomUUID(),
      hostKey: () => this.hostKeys.keys().noisePublicKey,
      repository: this.state.hostAccessStore.repository,
      settings: this.state.hostAccessStore.settings,
      hostName: () => os.hostname(),
      listAddresses: (port) => listHostAddresses(os.networkInterfaces(), port),
      remoteAccessAllowed: isFeatureEnabled(buildPolicy, "remote-access"),
      onRemoteAccessChanged: () => {
        this.settings.announceChanged();
        this.syncKeepAwake();
      },
    });
    this.hostAccessReady = this.hostAccess.initialize();
    this.remoteHosts = new RemoteHosts({
      store: createRemoteHostStore(options.userDataPath),
      crypto: daemonNoiseCrypto,
      deviceLabel: () => os.hostname(),
    });
    this.remoteHosts.onChanged(() => this.settings.announceChanged());
    this.push = new PushService({
      repository: this.state.hostAccessStore.repository,
      settings: this.state.hostAccessStore.settings,
      signingKey: () => this.hostKeys.keys().signingPrivateKey,
      identity: () => this.hostAccess.identity(),
      crypto: daemonNoiseCrypto,
      defaultGatewayUrl: OFFICIAL_PUSH_GATEWAY_URL,
    });
    const runtime = options.runtime ?? { kind: "source" };
    this.background = new DaemonBackgroundService({
      settings: this.state.hostAccessStore.settings,
      target:
        runtime.kind !== "source"
          ? {
              platform: process.platform,
              runtime: runtime.kind,
              launchCommand: runtime.launchCommand,
              userDataPath: options.userDataPath,
              defaultUserDataPath: getDefaultUserDataPath(),
              homeDir: homedir(),
              xdgConfigHome: process.env.XDG_CONFIG_HOME,
            }
          : null,
    });
    this.dataService = new DaemonDataService(this.state, this.events);
    this.decks = new DaemonDeckService(
      this.state.data.decks,
      this.events,
      DeckAssetStore.open(options.userDataPath),
    );
    this.personalAgents = new PersonalAgentService({
      repository: this.state.data.personalAgents,
      getRole: (id) => this.state.getAgentRole(id),
      listRoles: () => this.state.listAgentRoles(),
      saveRole: (payload) => this.saveAgentRole(payload),
      deleteRole: (id) => this.state.deleteAgentRole(id),
      createHomeSession: (role) =>
        this.createSession({
          workspaceId: PERSONAL_WORKSPACE_ID,
          agentRoleId: role.id,
          title: role.name,
        }),
      removeSession: (sessionId) => this.removeSession(sessionId),
      listModels: () =>
        this.providerService.listCompatibleProviderModels(
          PERSONAL_AGENT_RUNTIME_ID,
        ),
      preferredModel: () =>
        this.state.getAgentProviderDefault(PERSONAL_AGENT_RUNTIME_ID),
      hasMessages: async (sessionId) =>
        (await this.state.listMessagesBySessionId(sessionId)).length > 0,
      writeGreeting: async (sessionId, input) => {
        const session = await this.state.getSession(sessionId);
        if (!session) return null;
        return generateSessionText(
          {
            state: this.state,
            readApiKey: (providerId) =>
              this.providerCredentials.readApiKey(providerId),
            resolveSessionProvider: (target) =>
              this.providerCredentials.forSession(target),
          },
          session,
          personaGreetingPrompt(input),
        );
      },
      greet: async (sessionId, content) => {
        await this.inbox.postToSession(sessionId, content, {
          kind: "greeting",
        });
      },
      removeDependents: async (agentId) => {
        await this.delegations.forgetPersona(agentId);
        this.goals.forgetPersona(agentId);
        this.applicationActions.forgetPersona(agentId);
        const threads = this.assistantBackground.sessionIds(agentId);
        this.assistantBackground.forgetPersona(agentId);
        for (const sessionId of threads) await this.removeSession(sessionId);
        await this.removeRoutinesOf(agentId);
        this.followUps.deleteForAgent(agentId);
        this.waits.forgetPersona(agentId);
        this.assistantMetrics.forgetPersona(agentId);
      },
      applyRole: (agentId, homeSessionId, role) =>
        this.applyPersonaRole(agentId, homeSessionId, role),
      announceChanged: () =>
        this.events.emit("daemon.event", {
          type: "data.changed",
          areas: ["personal", "agent"],
        }),
    });
    this.agentRoles = new AgentRoleService({
      state: this.state,
      personalAgents: this.personalAgents,
    });
    const routineSessions = createRoutineSessions({
      getPersona: (id) => this.state.data.personalAgents.getById(id),
      createSession: (input) => this.createSession(input),
      archiveSession: (sessionId) => this.archiveSession(sessionId),
      sendSessionMessage: (command) => this.sendSessionMessage(command),
      waitForSessionTurn: (sessionId) => this.waitForSessionTurn(sessionId),
      stopSessionTurn: (sessionId) => this.stopSessionWork(sessionId),
    });
    this.routines = new RoutineService({
      repository: this.state.data.routines,
      personaExists: async (id) =>
        this.state.data.personalAgents.getById(id) !== null,
      ensureSession: routineSessions.ensureSession,
      runTurn: routineSessions.runTurn,
      resumedTurn: routineSessions.awaitTurn,
      deliverResult: (routine, run, content) =>
        this.inbox
          .postToHomeThread(routine.agentId, content, {
            kind: "routine",
            routineId: routine.id,
            routineName: routine.name,
            runId: run.id,
            ...(run.sessionId ? { sessionId: run.sessionId } : {}),
          })
          .then(() => undefined),
      alertRun: (run) => this.alertRoutineRun(run),
      announceChanged: () =>
        this.events.emit("daemon.event", {
          type: "data.changed",
          areas: ["routines"],
        }),
    });
    const backgroundTurns = createRoutineSessions({
      getPersona: (id) => this.state.data.personalAgents.getById(id),
      createSession: (input) => this.createSession(input),
      archiveSession: (sessionId) => this.archiveSession(sessionId),
      sendSessionMessage: (command) => this.sendSessionMessage(command),
      waitForSessionTurn: (sessionId) => this.waitForSessionTurn(sessionId),
      stopSessionTurn: (sessionId) => this.stopSessionWork(sessionId),
    });
    this.assistantMetrics = new AssistantMetrics({
      repository: this.state.data.assistantCounters,
      personaOfHome: (sessionId) =>
        this.state.data.personalAgents.findByHomeSession(sessionId)?.id ?? null,
    });
    this.assistantBackground = new AssistantBackground({
      repository: this.state.data.assistantEvents,
      persona: (id) => this.state.data.personalAgents.getById(id),
      ensureSession: (persona) => this.backgroundSession(persona),
      getMessage: (id) => this.state.getMessageById(id),
      hasActiveRun: (sessionId) => this.runs.hasActiveRun(sessionId),
      send: (command) => this.submitSessionMessage(command),
      awaitTurn: backgroundTurns.awaitTurn,
      onTurn: (persona) =>
        this.assistantMetrics.count(persona.id, "backgroundTurns"),
      onCredential: (persona) => {
        this.agentRequests.create({
          sessionId: persona.homeSessionId,
          kind: "sign-in",
          key: "assistant-credential",
          title: "My model needs a working sign-in",
          detail:
            "I cannot reach my model, so what came back from my work is waiting. Check the provider's sign-in or key in Settings; I try again every half hour.",
          background: true,
        });
      },
      post: (persona, message) => this.postBackgroundResult(persona, message),
    });
    this.followUps = new FollowUpService({
      repository: this.state.data.followUps,
      personaExists: (id) =>
        this.state.data.personalAgents.getById(id) !== null,
      deliver: (followUp) => this.deliverFollowUp(followUp),
      announceChanged: () =>
        this.events.emit("daemon.event", {
          type: "data.changed",
          areas: ["personal"],
        }),
    });
    this.agentRequests = new AgentRequestService({
      repository: this.state.data.agentRequests,
      deliver: (request) => this.deliverAgentRequestNotice(request),
      onCreated: (request) => {
        this.assistantMetrics.count(
          this.state.data.personalAgents.findByHomeSession(request.sessionId)
            ?.id ??
            this.state.data.delegations.get(request.sessionId)?.personaId,
          "questions",
        );
        if (this.runs.hasActiveRun(request.sessionId)) {
          this.askedThisTurn.add(request.sessionId);
        }
        this.raiseAlert({
          sessionId: request.sessionId,
          kind: request.kind === "approval" ? "approval" : "question",
          detail: request.title,
          requestId: request.id,
          at: request.createdAt,
        });
      },
      onResolved: (request) => {
        this.applicationActions.resolved(request);
        if (request.status === "done" && isWaitSignIn(request)) {
          this.waits.resumeUnavailable();
        }
      },
      remind: (request) =>
        this.outbox.alert(
          {
            sessionId: request.sessionId,
            kind: "question",
            detail: request.title,
            requestId: null,
            at: new Date().toISOString(),
          },
          "turn",
        ),
      announceChanged: () =>
        this.events.emit("daemon.event", {
          type: "data.changed",
          areas: ["agent"],
        }),
    });
    this.applicationActions = new ApplicationActions({
      repository: this.state.data.applicationActions,
      autonomy: (personaId) =>
        this.state.data.personalAgents.getById(personaId)?.autonomy ?? "ask",
      request: (payload) => this.agentRequests.create(payload),
      announceChanged: () =>
        this.events.emit("daemon.event", {
          type: "data.changed",
          areas: ["personal"],
        }),
    });
    this.applicationActions.recover();
    this.waits = createWaitService({
      state: this.state,
      goals: () => this.goals,
      delegations: () => this.delegations,
      requests: () => this.agentRequests,
      background: this.assistantBackground,
      resolveIssue: (ref) => this.dataService.resolveIssue(ref),
      gitHubToken: (personaId) => this.applications.gitHubToken(personaId),
      hasActiveRun: (sessionId) => this.runs.hasActiveRun(sessionId),
      submit: (command) => this.submitSessionMessage(command),
      onExpired: (personaId) =>
        this.assistantMetrics.count(personaId, "waitsExpired"),
      announceChanged: () =>
        this.events.emit("daemon.event", {
          type: "data.changed",
          areas: ["personal"],
        }),
    });
    this.outbox = new OutboxService({
      repository: this.state.data.pushOutbox,
      push: this.push,
      getSession: (sessionId) => this.state.getSession(sessionId),
      target: (session) => this.alertTarget(session),
      emit: (event) => this.events.emit("daemon.event", event),
    });
    this.providerCredentials = new ProviderCredentials(
      this.state,
      options.userDataPath,
      createCredentialVault(options.userDataPath, {
        store:
          runtime.kind === "headless"
            ? headlessCredentialStore(process.platform)
            : "keyring",
      }),
    );
    this.providerLogins = new ProviderLoginSessions(
      (providerId, method, interaction) =>
        loginPiProvider(options.userDataPath, providerId, method, interaction),
      (providerId) => this.providerCredentials.setApiKey(providerId, null),
    );
    this.acpRegistry = new AcpRegistryService(this.state, options.userDataPath);
    this.agents = new AgentCatalog({
      state: this.state,
      acpRegistry: this.acpRegistry,
      cancelLogin: (agentId) => this.agentAuth.cancelLogin(agentId),
      liveSessionIds: (agentId) => this.runtime.liveSessionIdsForAgent(agentId),
      disposeSession: (sessionId) => this.disposeSessionRuntime(sessionId),
      emit: (event) => this.events.emit("daemon.event", event),
    });
    this.agentAuth = new AgentAuthService({
      registry: this.acpRegistry,
      liveSessionIds: (agentId) => this.runtime.liveSessionIdsForAgent(agentId),
      disposeSession: (sessionId) => this.disposeSessionRuntime(sessionId),
    });
    this.providerService = new DaemonProviderService(
      this.state,
      this.providerCredentials,
    );
    this.commitMessageService = new DaemonCommitMessageService(
      this.state,
      (snapshot) => this.providerCredentials.resolveSnapshot(snapshot),
    );
    this.memory = new MemoryService({
      userDataPath: options.userDataPath,
      state: this.state,
      broadcast: (event) => this.events.emit("daemon.event", event),
      resolveSessionProvider: (session) =>
        this.providerCredentials.forSession(session),
      startRuntime: options.autoStartMemory !== false,
    });
    this.turnStart = new TurnStartContext({
      state: this.state,
      personalAgents: this.personalAgents,
      memory: this.memory,
      routines: this.routines,
      assistantState: (personaId, sessionId) =>
        this.assistantState(personaId, sessionId),
      handlingEvents: (sessionId) =>
        this.assistantBackground.reporting(sessionId),
      announceAgentChange: () =>
        this.events.emit("daemon.event", {
          type: "data.changed",
          areas: ["agent"],
        }),
    });
    this.attachments = new DaemonAttachmentStore(options.userDataPath);
    this.workspaces = new WorkspaceHost({
      state: this.state,
      userDataPath: options.userDataPath,
      attachments: this.attachments,
      commitMessages: this.commitMessageService,
      emit: (event) => this.events.emit("daemon.event", event),
    });
    this.settings = new DaemonSettingsService({
      state: this.state,
      memory: this.memory,
      commitMessages: this.commitMessageService,
      getWorktreeEnvironment: (workspaceId) =>
        this.workspaces.getWorktreeEnvironment(workspaceId),
      setDisabledAgentIds: (agentIds) =>
        this.agents.replaceDisabledAgentIds(agentIds),
      emit: (event) => this.events.emit("daemon.event", event),
    });
    this.worktrees = new WorktreeLifecycle(
      this.state,
      this.userDataPath,
      (workspaceId) => this.workspaces.getWorktreeEnvironment(workspaceId),
      () => this.workspaces.scanPolicy.invalidate(),
    );
    this.searchService = new DaemonSearchService({
      broadcast: (event) => this.events.emit("daemon.event", event),
      canScanRoot: (rootPath) => this.workspaces.scanPolicy.canScan(rootPath),
    });
    this.terminals = new TerminalService({
      emit: (event) => this.events.emit("terminal.event", event),
      listWorkspaceRootPaths: () => this.workspaces.listWorkspaceRootPaths(),
    });
    this.mcp = new DaemonMcpService(
      options.userDataPath,
      async (workspaceId) => {
        const workspace = (await this.state.listWorkspaces()).find(
          (candidate) => candidate.id === workspaceId,
        );
        return workspace?.rootPaths[0] ?? null;
      },
      process.env,
      (workspaceId) => this.state.isWorkspaceTrusted(workspaceId),
    );
    this.skillsService = new DaemonSkillsService(undefined, (rootPath) =>
      this.workspaces.scanPolicy.canScan(rootPath),
    );
    this.skillLibrary = new DaemonSkillLibraryService({
      userDataPath: options.userDataPath,
      home: homedir(),
      settings: this.state.appSettings,
      listWorkspaces: () => this.state.listWorkspaces(),
    });
    this.pdfAnnotationsService = new DaemonPdfAnnotationsService(
      options.userDataPath,
      (filePath) => this.workspaces.resolvePdfPath(filePath),
    );
    this.agentTools = new AgentToolBridge({
      url: options.agentToolsUrl ?? null,
      getSession: (sessionId) => this.state.getSession(sessionId),
      getTeamId: (sessionId) => this.team.teamIdForSession(sessionId),
      getLeadRoster: (sessionId) => this.team.rosterForLead(sessionId),
      memoryInstructions: async (hasMemoryTools, caller) => {
        if (!hasMemoryTools) return undefined;
        if (caller.sessionKind === "personal") {
          return this.memory.agentInstructions(true, true);
        }
        const session = await this.state.getSession(caller.sessionId);
        const hostNote = session
          ? await this.memory.hostNote(session.agentType)
          : null;
        return this.memory.agentInstructions(true, false, hostNote);
      },
    });
    this.peerMessaging = new PeerMessagingService({
      getSession: (sessionId) => this.state.getSession(sessionId),
      listSessions: () => this.state.listSessions(),
      hasActiveTurn: (sessionId) => this.runs.hasActiveRun(sessionId),
      supportsSteering: (session) => this.agents.supportsSteering(session),
      sendSessionMessage: (command) => this.sendSessionMessage(command),
      broadcast: (event) => this.events.emit("daemon.event", event),
      peerScope: (sessionId) => this.team.peerScope(sessionId),
    });
    this.team = new TeamModule({
      repository: this.state.teams,
      getSession: (sessionId) => this.state.getSession(sessionId),
      saveSession: (session) => this.state.saveSession(session),
      getAgentRole: (id) => this.state.getAgentRole(id),
      listAgentRoles: () => this.state.listAgentRoles(),
      permissionModes: (agentId) => this.agentPermissionModes(agentId),
      getSetting: (key) => this.state.getAppSetting(key),
      setSetting: (key, value) => this.state.setAppSetting(key, value),
      sendSessionMessage: (command) => this.sendSessionMessage(command),
      sendPeerMessage: (payload, render) =>
        this.peerMessaging.send(payload, render),
      deliverReport: (report) => this.deliverTeammateReport(report),
      hasActiveRun: (sessionId) => this.runs.hasActiveRun(sessionId),
      supportsSteering: (session) => this.agents.supportsSteering(session),
      getRunReply: (sessionId, runId) =>
        this.state.getRunReply(sessionId, runId),
      latestRun: (sessionId) => this.state.getLatestRun(sessionId),
      stopSession: async (sessionId, options) => {
        await this.stopTeammateSession(sessionId, options);
        this.delegations.onTeammateStopped(sessionId);
      },
      track: (work) => void this.runs.track(work),
      onReportFailed: (error) =>
        logDaemonDiagnostic("warn", "team.reportFailed", {
          error: errorMessage(error, "Unknown error"),
        }),
      isSessionBusy: (sessionId) =>
        this.runs.hasActiveRun(sessionId) ||
        this.queuedFollowUps.has(sessionId),
      getMessage: (messageId) => this.state.getMessageById(messageId),
      createWorktree: (input) => this.worktrees.createWorktree(input),
      broadcast: (event) => {
        this.events.emit("daemon.event", event);
        this.events.emit("daemon.event", {
          type: "data.changed",
          areas: ["agent"],
        });
      },
    });
    this.workOwnership = {
      reports: new WorkReports(this.state.data.workReports),
      hasDirectUserMessage: (sessionId) =>
        this.state.hasDirectUserMessage(sessionId),
    };
    this.workStalls = new WorkStallMonitor({
      hasActiveRun: (sessionId) => this.runs.hasActiveRun(sessionId),
      waitingFor: (sessionId) =>
        pendingInteractionKind(
          this.runtime.getPendingInteractions(),
          sessionId,
        ),
      watches: async (sessionId) =>
        this.isAssistantWork(sessionId) &&
        !(await sessionTakenOver(this.workOwnership, sessionId)),
      announceChanged: () => this.announceSessionsChanged(),
      notify: (sessionId, since) =>
        this.outbox.alert(
          {
            sessionId,
            kind: "stalled",
            detail: null,
            requestId: null,
            at: since,
          },
          "turn",
        ),
      onFailed: (error) =>
        logDaemonDiagnostic("warn", "delegation.stallCheckFailed", { error }),
    });
    const workSessions = {
      createSession: (input: CreateSessionPayload) => this.createSession(input),
      saveSession: (session: SessionRecord) => this.state.saveSession(session),
      createWorktree: (input: {
        workspaceId: string;
        branch: string;
        startPoint?: string;
      }) => this.worktrees.createWorktree(input),
      sendSessionMessage: (command: SendSessionCommand) =>
        this.sendSessionMessage(command),
      hasActiveRun: (sessionId: string) => this.runs.hasActiveRun(sessionId),
      teamBusy: (sessionId: string) => this.team.leadTeamBusy(sessionId),
      teamProgress: (sessionId: string, turnEndedAt: string | null) =>
        this.team.progressSince(sessionId, turnEndedAt),
      waitingFor: (sessionId: string) =>
        pendingInteractionKind(
          this.runtime.getPendingInteractions(),
          sessionId,
        ),
      ...this.workOwnership,
      queuedBy: (sessionId: string) => this.runCapacity.limitOn(sessionId),
      stalledSince: (sessionId: string) =>
        this.workStalls.stalledSince(sessionId),
      supportsSteering: (session: SessionRecord) =>
        this.agents.supportsSteering(session),
      changedFiles: (sessionId: string) => this.changedFiles(sessionId),
      archiveSession: (sessionId: string) => this.archiveSession(sessionId),
      deleteSession: (sessionId: string) =>
        this.sessionLifecycle.deleteSession(sessionId),
    };
    this.remoteWork = new RemoteWorkHost({
      ...workSessions,
      listWorkspaces: () => this.state.listWorkspaces(),
      listRoles: () => this.listAgentRoles(),
      getSession: (sessionId) => this.state.getSession(sessionId),
      stopSession: (sessionId) => this.stopSessionWork(sessionId),
      assertUploaded: (attachments) =>
        this.workspaces.assertUploadedAttachments(attachments),
      latestRun: (sessionId) => this.state.getLatestRun(sessionId),
      getRunReply: (sessionId, runId) =>
        this.state.getRunReply(sessionId, runId),
      announceChanged: () => this.announceSessionsChanged(),
    });
    const goalIssues = createGoalIssues(this.dataService);
    const workOf = (issueId: string) => this.delegations.workOf(issueId);
    const openWaits = (issueId: string) => this.goalWaits(issueId);
    this.goals = new GoalService({
      repository: this.state.data.goals,
      issues: goalIssues,
      personaExists: (id) =>
        this.state.data.personalAgents.getById(id) !== null,
      workOf,
      openWaits,
      onClosed: (goal) => {
        this.agentRequests.withdrawForGoal(goal.issueId);
        this.waits.cancelForGoal(goal.issueId);
        this.followUps.cancelForGoal(goal.issueId);
        this.onGoalClosed(goal);
      },
      announceChanged: () =>
        this.events.emit("daemon.event", {
          type: "data.changed",
          areas: ["personal"],
        }),
    });
    this.dataService.onIssueChanged = (issue, actor) => {
      if (actor?.kind !== "session") this.goals.onIssueChanged(issue);
      this.waits.poke("issue", issue.id);
    };
    this.delegations = new DelegationModule({
      ...workSessions,
      goals: new WorkGoals({
        goals: this.goals,
        workOf,
        openWaits,
        deleteIssue: (id) => goalIssues.delete(id),
      }),
      leadOf: async (sessionId) =>
        (await this.team.findForSession(sessionId))?.team.leadSessionId ?? null,
      userTurnMessage: (sessionId) => this.userTurnMessage(sessionId),
      listMessages: (sessionId) =>
        this.state.listMessagesBySessionId(sessionId),
      issues: {
        resolve: async (ref) => {
          const issue = await this.dataService.resolveIssue(ref);
          return issue ? { id: issue.id, identifier: issue.identifier } : null;
        },
        attach: (issueId, sessionId) =>
          this.dataService.startIssueWork(issueId, sessionId),
        comment: (sessionId, body) =>
          this.dataService.commentSessionIssues(sessionId, body),
        commentOn: (issueId, body, sessionId) =>
          goalIssues.comment(issueId, body, { kind: "session", sessionId }),
      },
      remote: remoteWorkGateway(this.remoteHosts),
      repository: this.state.data.delegations,
      getPersona: async (personaId) => {
        const row = this.state.data.personalAgents.getById(personaId);
        if (!row) return null;
        const role = await this.state.getAgentRole(row.roleId);
        return {
          id: row.id,
          name: role?.name ?? row.id,
          homeSessionId: row.homeSessionId,
        };
      },
      getSession: (sessionId) => this.state.getSession(sessionId),
      listWorkspaces: () => this.state.listWorkspaces(),
      listRoles: () => this.listAgentRoles(),
      listTemplates: () => this.team.listTemplates(),
      createTeam: (input) => this.team.create(input),
      submitReport: (command, options) =>
        this.submitSessionMessage(command, options),
      stopSession: (sessionId) => this.stopSessionWork(sessionId),
      latestRun: (sessionId) => this.state.getLatestRun(sessionId),
      failedCalls: (sessionId, runId) => this.failedCalls(sessionId, runId),
      background: this.assistantBackground,
      acted: async (sessionId, runId) =>
        (await this.state.listToolCallsBySessionId(sessionId)).some(
          (call) => call.runId === runId,
        ),
      relayRoles: (personaId) =>
        this.state.data.personalAgents.getById(personaId)?.relayRoleIds ?? [],
      hasOpenRequest: (sessionId) =>
        this.agentRequests
          .listOpen()
          .some((request) => request.sessionId === sessionId),
      onStarted: (personaId) =>
        this.assistantMetrics.count(personaId, "workSessions"),
      onRelayed: (personaId) =>
        this.assistantMetrics.count(personaId, "relays"),
      getRunReply: (sessionId, runId) =>
        this.state.getRunReply(sessionId, runId),
      getMessage: (messageId) => this.state.getMessageById(messageId),
      track: (work) => void this.runs.track(work),
      onReportFailed: (error) =>
        logDaemonDiagnostic("warn", "delegation.reportFailed", {
          error: errorMessage(error, "Unknown error"),
        }),
      onStopFailed: (error) =>
        logDaemonDiagnostic("warn", "delegation.stopFailed", {
          error: errorMessage(error, "Unknown error"),
        }),
      announceChanged: () => this.announceSessionsChanged(),
    });
    this.goalQueue = new GoalQueue({
      goals: this.goals,
      persona: (id) => this.state.data.personalAgents.getById(id),
      paused: async () => (await this.assistantQueue()).paused,
      activeRuns: () => this.runs.activeRuns().length,
      limits: () => this.settings.readAgentRunLimits(),
      relations: async (issueId) =>
        (await this.dataService.getIssueDetail({ id: issueId }))?.relations ??
        [],
      onlyWorkspace: async () => {
        const known = (await this.state.listWorkspaces()).filter(
          isWorkWorkspace,
        );
        return known.length === 1 ? (known[0]?.id ?? null) : null;
      },
      hosts: async () => (await this.delegations.catalog()).hosts ?? [],
      start: (payload) => this.delegations.start(payload),
      digest: (personaId, titles) => this.alertQueueDigest(personaId, titles),
    });
    this.events.on("daemon.event", (event: WindiloDaemonEvent) => {
      if (
        event.type === "data.changed" &&
        event.areas.some((area) => QUEUE_AREAS.has(area))
      ) {
        this.goalQueue.poke();
      }
    });
    this.scriptRuns = new ScriptRunModule({
      repository: this.state.scriptRuns,
      getSession: (sessionId) => this.state.getSession(sessionId),
      saveSession: (session) => this.state.saveSession(session),
      saveAgent: (agent) => this.state.scriptRuns.saveAgent(agent),
      getAgentRole: (id) => this.state.getAgentRole(id),
      permissionModes: (agentId) => this.agentPermissionModes(agentId),
      getSetting: (key) => this.state.getAppSetting(key),
      setSetting: (key, value) => this.state.setAppSetting(key, value),
      createWorktree: (input) => this.worktrees.createWorktree(input),
      sendSessionMessage: (command) => this.sendSessionMessage(command),
      waitForSessionTurn: (sessionId) => this.waitForSessionTurn(sessionId),
      hasActiveTurn: (sessionId) => this.runs.hasActiveRun(sessionId),
      supportsSteering: (session) => this.agents.supportsSteering(session),
      stopSession: (sessionId) => this.stopSession(sessionId),
      broadcast: (event) => {
        this.events.emit("daemon.event", event);
        this.events.emit("daemon.event", {
          type: "data.changed",
          areas: ["agent"],
        });
      },
      now: () => new Date().toISOString(),
      createId: () => crypto.randomUUID(),
    });
    this.applications = new ApplicationService(
      this.mcp,
      async (id) => (await this.personalAgents.get(id)) !== null,
      undefined,
      () =>
        this.events.emit("daemon.event", {
          type: "data.changed",
          areas: ["applications"],
        }),
    );
    registerDaemonAgentTools(this.agentTools.registry, {
      applicationActions: this.applicationActions,
      askedByUser: (sessionId) => this.askedByUser(sessionId),
      goals: this.goals,
      background: this.assistantBackground,
      state: this.state,
      peerMessaging: this.peerMessaging,
      team: this.team,
      turnStart: this.turnStart,
      memory: this.memory,
      scriptRuns: this.scriptRuns,
      applications: this.applications,
      personalAgents: this.personalAgents,
      delegations: this.delegations,
      remoteWork: this.remoteWork,
      routines: this.routines,
      workCleanup: () => this.workCleanup(),
      followUps: this.followUps,
      waits: this.waits,
      agentRequests: this.agentRequests,
      workspaces: this.workspaces,
      settings: this.settings,
      dataService: this.dataService,
      decks: this.decks,
      deleteRoutine: (id, keepSessionId) =>
        this.deleteRoutine(id, keepSessionId),
    });
    this.runs = new SessionRunCoordinator({
      store: this.state,
      emit: (event) => this.runtime.emitAgentEvent(event),
      afterPersistedEvents: (work) => this.runtime.withEventPersistence(work),
      onRunSettled: (run) => {
        void this.continueQueue(run.sessionId).finally(() =>
          this.waits.poke("session", run.sessionId),
        );
      },
      onRunEnded: (run) => {
        this.runCapacity.onRunEnded(run);
        this.goalQueue.poke();
      },
      now: () => new Date().toISOString(),
      createId: () => crypto.randomUUID(),
    });
    this.runCapacity = new RunCapacity({
      readLimits: () => this.settings.readAgentRunLimits(),
      activeRuns: () => this.runs.activeRuns(),
      getSession: (sessionId) => this.state.getSession(sessionId),
      hasActiveRun: (sessionId) => this.runs.hasActiveRun(sessionId),
      dispatchQueued: (sessionId) => this.resumeQueuedSession(sessionId),
      expireRun: (sessionId, runId, reason) =>
        this.expireRun(sessionId, runId, reason),
      track: (work) => void this.runs.track(work),
      onError: (error) =>
        logDaemonDiagnostic("error", "runs.capacityFailed", { error }),
    });
    this.runtime = new AgentRuntimeManager({
      broadcastAgentEvent: (event) => {
        this.events.emit("daemon.event", event);
      },
      activeRunId: (sessionId) => this.runs.activeRunId(sessionId),
      onProviderEvent: (event) => this.runs.noteProviderEvent(event),
      userDataPath: options.userDataPath,
      agentTools: this.agentTools,
      resolveMcpServers: async (agentId) =>
        (await this.agents.isAgentDisabled(agentId))
          ? []
          : this.mcp.serversForAgent(agentId),
      reclaim: {},
      effectiveSession: (session) =>
        this.state.isWorkspaceTrusted(session.workspaceId)
          ? session
          : {
              ...session,
              writeMode: "read-only",
              permissionMode:
                untrustedPermissionMode({
                  agentId: session.agentType,
                  permissionMode: session.permissionMode ?? null,
                  options: [],
                }).permissionMode ?? undefined,
            },
      isWorkspaceTrusted: (workspaceId) =>
        this.state.isWorkspaceTrusted(workspaceId),
      personaIdForSession: (session) =>
        this.personalAgents.personaForSession(session)?.id ?? null,
    });
    this.titles = new SessionTitles({
      state: this.state,
      runtime: this.runtime,
      credentials: this.providerCredentials,
    });
    this.workspaceChanges = createWorkspaceChangeCoordinator({
      userDataPath: options.userDataPath,
      repository: this.state.turnChangeSets,
      getNativeSession: (sessionId) => this.runtime.getAgentSession(sessionId),
      onChangeSet: (changeSet) => {
        this.events.emit("daemon.event", {
          type: "workspace.changes.updated",
          sessionId: changeSet.sessionId,
          changeSet,
        });
      },
    });
    this.sessionConfig = new SessionConfigService({
      state: this.state,
      agents: this.agents,
      providerService: this.providerService,
      workspaces: this.workspaces,
      sessionCommands: this.sessionCommands,
      runs: this.runs,
      adoptHomeThreadRuntime: (session) => this.adoptHomeThreadRuntime(session),
      announceSessionsChanged: () => this.announceSessionsChanged(),
    });
    this.sessionTurns = new SessionTurnService({
      state: this.state,
      agents: this.agents,
      dataService: this.dataService,
      peerMessaging: this.peerMessaging,
      providerCredentials: this.providerCredentials,
      team: this.team,
      scriptRuns: this.scriptRuns,
      runtime: this.runtime,
      workspaceChanges: this.workspaceChanges,
      worktrees: this.worktrees,
      turnStart: this.turnStart,
      sessionCommands: this.sessionCommands,
      runs: this.runs,
      runCapacity: this.runCapacity,
      queuedFollowUps: this.queuedFollowUps,
      personaIdForSession: (session) =>
        this.personalAgents.personaForSession(session)?.id ?? null,
      isAssistantWork: (sessionId) => this.isAssistantWork(sessionId),
      endHandBack: (sessionId) =>
        this.workOwnership.reports.endHandBack(sessionId),
      isStopping: () => this.stopping,
      dispatchSteeringMessage: (payload, userMessage, providerConfig) =>
        this.dispatchSteeringMessage(payload, userMessage, providerConfig),
      announceSessionsChanged: () => this.announceSessionsChanged(),
    });
    this.sessionLifecycle = new SessionLifecycleService({
      state: this.state,
      agents: this.agents,
      sessionConfig: this.sessionConfig,
      personalAgents: this.personalAgents,
      team: this.team,
      scriptRuns: this.scriptRuns,
      memory: this.memory,
      runtime: this.runtime,
      sessionCommands: this.sessionCommands,
      sessionRuntimeStates: this.sessionRuntimeStates,
      runs: this.runs,
      queuedFollowUps: this.queuedFollowUps,
      workspaceChanges: this.workspaceChanges,
      worktrees: this.worktrees,
      stopSessionTurn: (sessionId) => this.stopSessionTurn(sessionId),
      disposeSessionRuntime: (sessionId) =>
        this.disposeSessionRuntime(sessionId),
      getSessionExecutionContext: (sessionId) =>
        this.getSessionExecutionContext(sessionId),
      announceSessionsChanged: () => this.announceSessionsChanged(),
    });
    this.sessionRewind = new SessionRewindService({
      state: this.state,
      runtime: this.runtime,
      runs: this.runs,
      workspaceChanges: this.workspaceChanges,
      sessionCommands: this.sessionCommands,
      disposeSessionRuntime: (sessionId) =>
        this.disposeSessionRuntime(sessionId),
      getSessionExecutionContext: (sessionId) =>
        this.getSessionExecutionContext(sessionId),
      announceSessionsChanged: () => this.announceSessionsChanged(),
    });
    this.durableRecovery = new DurableTurnRecovery({
      state: this.state,
      agents: this.agents,
      providerCredentials: this.providerCredentials,
      sessionCommands: this.sessionCommands,
      runs: this.runs,
      isStopping: () => this.stopping,
      getSessionExecutionContext: (sessionId) =>
        this.getSessionExecutionContext(sessionId),
      refreshSessionWorkingPath: (payload) =>
        this.refreshSessionWorkingPath(payload),
      startSessionRun: (payload, userMessage, providerConfig) =>
        this.startSessionRun(payload, userMessage, providerConfig),
      agentToolDescriptors: () => this.agentTools.registry.allDescriptors(),
    });
    this.queueDispatcher = new SessionQueueDispatcher({
      state: this.state,
      agents: this.agents,
      personalAgents: this.personalAgents,
      providerCredentials: this.providerCredentials,
      runtime: this.runtime,
      sessionCommands: this.sessionCommands,
      runs: this.runs,
      queuedFollowUps: this.queuedFollowUps,
      isStopping: () => this.stopping,
      getSessionExecutionContext: (sessionId) =>
        this.getSessionExecutionContext(sessionId),
      createRuntimePersistence: (session) =>
        this.createRuntimePersistence(session),
      acceptSessionMessage: (command, acceptOptions) =>
        this.acceptSessionMessage(command, acceptOptions),
      announceSessionsChanged: () => this.announceSessionsChanged(),
    });
    this.personaDelivery = new PersonaDeliveryBridge({
      state: this.state,
      personalAgents: this.personalAgents,
      routines: this.routines,
      outbox: this.outbox,
      saveAgentRole: (payload) => this.saveAgentRole(payload),
      updateSessionTitle: (payload) => this.updateSessionTitle(payload),
      applySessionRuntime: (payload, principal) =>
        this.applySessionRuntime(payload, principal),
      removeSession: (sessionId) => this.removeSession(sessionId),
      submitSessionMessage: (command) => this.submitSessionMessage(command),
      background: this.assistantBackground,
    });
    void this.reconcileWorkspaceChanges();
    this.checkpointReconcileTimer = setInterval(
      () => void this.reconcileWorkspaceChanges(),
      CHECKPOINT_RECONCILE_INTERVAL_MS,
    );
    this.checkpointReconcileTimer.unref?.();
    this.runtime.configureAgentEventPersistence(async (event, context) => {
      const persisted = await this.state.persistAgentEvent(event, context);
      await this.state.sessionAttention.applyEvent(event);
      if (isSessionRuntimeEvent(event)) this.sessionRuntimeStates.apply(event);
      if (event.type === "session.mode.updated" && event.availableModes) {
        await this.state.cacheSessionModes(
          event.sessionId,
          event.availableModes,
        );
      }
      if (event.type === "tool.started") {
        if (toolMayMutateWorkspace(event.toolCall)) {
          this.workspaceChanges.markToolActivity(event.sessionId);
        }
      }
      if (event.type === "workspace.native-evidence") {
        await this.workspaceChanges.ingestNativeEvidence({
          sessionId: event.sessionId,
          userMessageId: event.userMessageId,
          evidence: event.evidence,
        });
      }
      if (
        event.type === "message.completed" &&
        event.message.role === "assistant"
      ) {
        await this.workspaceChanges.bindAssistantMessage({
          sessionId: event.sessionId,
          messageId: event.message.id,
        });
      }
      if (event.type === "turn.completed") {
        await this.workspaceChanges.finalizeTurn({
          sessionId: event.sessionId,
          messageId: event.messageId,
        });
      }
      this.assistantMetrics.onAgentEvent(event);
      await this.team.onAgentEvent(event);
      this.workStalls.onAgentEvent(event);
      await this.delegations.onAgentEvent(event);
      const alert = pushTriggerForEvent(event, new Date());
      const asked =
        event.type === "turn.completed" &&
        this.askedThisTurn.delete(event.sessionId);
      if (
        alert &&
        !(asked && alert.kind === "turnCompleted") &&
        !this.reportedByAssistant(alert)
      ) {
        this.raiseAlert(alert);
      }
      if (event.type === "state.changed" && event.status === "error") {
        await this.workspaceChanges.failTurn(event.sessionId, "failed");
      }
      return persisted;
    });
    if (options.autoStartMemory === true) {
      void this.memory
        .initializeOnStartup()
        .then(() => cleanUpToldLedgers(this.state, this.memory))
        .catch((error: unknown) =>
          logDaemonDiagnostic("warn", "memory.toldLedgerCleanupFailed", {
            error: error instanceof Error ? error.message : String(error),
          }),
        );
    }
  }

  private raiseAlert(alert: PushTrigger) {
    void this.outbox
      .alert(alert, "turn")
      .catch((error: unknown) =>
        logDaemonDiagnostic("warn", "outbox.alertFailed", { error }),
      );
  }

  private reportedByAssistant(alert: PushTrigger) {
    const turnEnd =
      alert.kind === "turnCompleted" || alert.kind === "turnFailed";
    return (
      turnEnd &&
      (this.isBackgroundThread(alert.sessionId) ||
        this.delegations.reporting(alert.sessionId) ||
        this.remoteWork.reporting(alert.sessionId))
    );
  }

  startBackgroundRecovery() {
    if (this.startupRecovery || this.stopping) return;
    this.startupRecovery = this.runs.track(this.recoverInterruptedWork());
  }

  private async recoverInterruptedWork() {
    try {
      await this.state.waitForStartupRecovery();
      this.routines.recoverInterrupted();
      await this.resumeDurableTurns();
      this.routines.awaitRecovered();
      await this.scriptRuns.resumeInterrupted();
      await this.team.recoverReports();
      await this.delegations.recoverReports();
      if (!this.stopping) await this.requeueHeldWork();
      await this.decks.collectUnusedImages();
      await this.personalAgents.reconcileRoles();
      if (!this.stopping) {
        this.routines.start();
        this.followUps.start();
        this.waits.start();
        this.goalQueue.start();
        this.agentRequests.start();
        this.assistantBackground.start();
        this.outbox.start();
        this.workStalls.start();
      }
    } catch {
      logDaemonDiagnostic("warn", "daemon.recoveryUnavailable");
    }
  }

  private alertTarget(session: SessionRecord) {
    return this.personaDelivery.alertTarget(session);
  }

  private alertRoutineRun(run: RoutineRunRecord) {
    return this.personaDelivery.alertRoutineRun(run);
  }

  deleteRoutine(id: string, keepSessionId?: string) {
    return this.personaDelivery.deleteRoutine(id, keepSessionId);
  }

  private deliverFollowUp(followUp: FollowUpRecord) {
    return this.personaDelivery.deliverFollowUp(followUp);
  }

  private deliverAgentRequestNotice(request: AgentRequestRecord) {
    return this.personaDelivery.deliverAgentRequestNotice(request);
  }

  private removeRoutinesOf(agentId: string) {
    return this.personaDelivery.removeRoutinesOf(agentId);
  }

  archiveSession(sessionId: string) {
    return this.sessionLifecycle.archiveSession(sessionId);
  }

  private announceSessionsChanged() {
    this.events.emit("daemon.event", {
      type: "data.changed",
      areas: ["agent"],
    });
  }

  restoreSession(sessionId: string) {
    return this.sessionLifecycle.restoreSession(sessionId);
  }

  archiveSessions(sessionIds: string[]): Promise<ArchiveSessionsResult> {
    return this.sessionLifecycle.archiveSessions(sessionIds);
  }

  restoreSessions(sessionIds: string[]) {
    return this.sessionLifecycle.restoreSessions(sessionIds);
  }

  status(): WindiloDaemonStatus {
    return {
      hostId: this.hostAccess.identity().hostId,
      pid: process.pid,
      protocolVersion: DAEMON_PROTOCOL_VERSION,
      runtimeFingerprint: this.runtimeFingerprint,
      socketPath: this.socketPath,
      startedAt: this.startedAt,
    };
  }

  getActiveWork() {
    return {
      agentTurns: this.runs.activeWorkCount,
      queuedInputs: this.queuedFollowUps.size,
      workspaceSearches: this.searchService.activeCount,
    };
  }

  syncKeepAwake() {
    this.keepAwakeSync = this.keepAwakeSync
      .then(async () => {
        if (this.shutdownPromise) return;
        const status = await this.hostAccess.remoteAccessStatus();
        this.keepAwake.set(status.listening && status.settings.keepAwake);
      })
      .catch((error: unknown) =>
        logDaemonDiagnostic("warn", "daemon.keepAwakeFailed", { error }),
      );
  }

  shutdown() {
    if (!this.shutdownPromise) {
      this.shutdownPromise = this.performShutdown();
    }
    return this.shutdownPromise;
  }

  async bootstrap(): Promise<AppBootstrapData> {
    const data = await this.state.bootstrap();
    return {
      ...data,
      pausedQueueSessionIds: this.pausedQueueSessionIds(data.queuedAgentInputs),
      workspaces: data.workspaces.map(withMissingRootPaths),
    };
  }

  listSessionAttention() {
    return this.state.sessionAttention.list();
  }

  updateSessionAttention(payload: UpdateSessionAttentionPayload) {
    return this.state.sessionAttention.update(payload);
  }

  private async reconcileWorkspaceChanges() {
    try {
      const workspaces = await this.state.listWorkspaces();
      await this.workspaceChanges.reconcile(
        workspaces.flatMap((workspace) => workspace.rootPaths),
      );
    } catch (error) {
      logDaemonDiagnostic("warn", "workspace-changes.reconcile failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    await this.state.maintainStorage();
  }

  listSessions() {
    return this.state.listSessions();
  }

  listPendingInteractions() {
    return this.runtime.getPendingInteractions();
  }

  private readEventSeq: () => number = () => 0;

  bindEventSeqProvider(provider: () => number) {
    this.readEventSeq = provider;
  }

  async pullSync(input: SyncPullInput): Promise<SyncPullResult> {
    return this.runtime.withEventPersistence(async () => {
      const eventSeq = this.readEventSeq();
      await this.state.getDatabase();
      const result = await pullSync(
        this.state.syncSources({
          getPlan: (sessionId) => this.runtime.getSessionPlan(sessionId),
          getInteractions: () => this.runtime.getPendingInteractions(),
        }),
        { epoch: this.startedAt, eventSeq },
        input,
      );
      return {
        ...result,
        pausedQueueSessionIds: this.pausedQueueSessionIds(
          result.queuedAgentInputs,
        ),
      };
    });
  }

  private pausedQueueSessionIds(inputs: QueuedAgentInputRecord[]) {
    const sessionIds = new Set(inputs.map((input) => input.sessionId));
    return [...sessionIds].filter(
      (sessionId) =>
        !this.queuedFollowUps.has(sessionId) &&
        !this.runs.hasActiveRun(sessionId),
    );
  }

  async getSessionSnapshot(sessionId: string) {
    validateSessionId(sessionId);
    const session = await this.state.getSession(sessionId);
    if (!session) {
      return null;
    }

    const [page, queuedAgentInputs, usage] = await Promise.all([
      this.state.readTranscriptPage(sessionId, null),
      this.state.listQueuedAgentInputs(sessionId),
      this.state.getSessionUsage(sessionId),
    ]);

    return {
      session,
      messages: page.messages,
      activeMessages: this.state.listActiveMessagesBySessionId(sessionId),
      toolCalls: page.toolCalls,
      queuedAgentInputs,
      activeRun: this.state.getActiveRun(sessionId),
      usage,
      turnStats: page.turnStats,
      turnChangeSets: page.turnChangeSets,
      interactions: this.runtime.getSessionInteractions(sessionId),
      plan: this.runtime.getSessionPlan(sessionId),
      olderBeforeSeq: page.olderBeforeSeq,
    };
  }

  async getSessionTranscriptPage(sessionId: string, beforeSeq: number | null) {
    validateSessionId(sessionId);
    return this.state.readTranscriptPage(sessionId, beforeSeq);
  }

  getSessionExecutionTree(sessionId: string, maxDepth?: number) {
    return loadExecutionTree(
      {
        listSessions: () => this.state.listSessions(),
        listRuns: (id) => this.state.listRunsBySessionId(id),
        listToolCalls: (id) => this.state.listToolCallSummaries(id),
        getInteractions: () => this.runtime.getPendingInteractions(),
        getPlan: (id) => this.runtime.getSessionPlan(id),
      },
      sessionId,
      maxDepth,
    );
  }

  listAgentRoles() {
    return this.agentRoles.list();
  }

  private async agentPermissionModes(agentId: AgentId) {
    const agents = await this.agents.listAgents(agentId);
    return (
      agents.find((agent) => agent.id === agentId)?.capabilities
        .permissionModes ?? []
    );
  }

  getAgentRole(id: string) {
    return this.agentRoles.get(id);
  }

  private applyPersonaRole(
    agentId: string,
    homeSessionId: string,
    role: AgentRoleRecord,
  ) {
    return this.personaDelivery.applyPersonaRole(agentId, homeSessionId, role);
  }

  private adoptHomeThreadRuntime(session: SessionRecord) {
    return this.personaDelivery.adoptHomeThreadRuntime(session);
  }

  saveAgentRole(payload: SaveAgentRolePayload): Promise<AgentRoleRecord> {
    return this.agentRoles.save(payload);
  }

  deleteAgentRole(id: string) {
    return this.agentRoles.delete(id);
  }

  saveSessionConfiguration(
    input: SessionConfiguration,
    principal: HostPrincipal = LOCAL_REQUEST_CONTEXT.principal,
  ) {
    return this.sessionConfig.saveSessionConfiguration(input, principal);
  }

  updateSessionRuntime(
    input: UpdateSessionRuntimePayload,
    principal: HostPrincipal,
  ) {
    return this.sessionConfig.updateSessionRuntime(input, principal);
  }

  private applySessionRuntime(
    input: UpdateSessionRuntimePayload,
    principal: HostPrincipal,
  ) {
    return this.sessionConfig.applySessionRuntime(input, principal);
  }

  resolveNewSessionDefaults(input: CreateSessionPayload) {
    return this.sessionConfig.resolveNewSessionDefaults(input);
  }

  createSession(input: CreateSessionPayload) {
    return this.sessionConfig.createSession(input);
  }

  async getSession(sessionId: string) {
    validateSessionId(sessionId);
    return this.state.getSession(sessionId);
  }

  async getLatestSessionReply(sessionId: string) {
    validateSessionId(sessionId);
    return this.state.getLatestReply(sessionId);
  }

  setSessionPeerInbound(sessionId: string, policy: "deliver" | "refuse") {
    return this.sessionLifecycle.setSessionPeerInbound(sessionId, policy);
  }

  private getSessionExecutionContext(sessionId: string) {
    return this.sessionTurns.getSessionExecutionContext(sessionId);
  }

  getSessionInteractions(sessionId: string) {
    validateSessionId(sessionId);
    return this.runtime.getSessionInteractions(sessionId);
  }

  getSessionRuntimeState(sessionId: string) {
    validateSessionId(sessionId);
    return this.sessionRuntimeStates.get(sessionId);
  }

  deleteSession(sessionId: string) {
    return this.sessionLifecycle.deleteSession(sessionId);
  }

  private removeSession(sessionId: string) {
    return this.sessionLifecycle.removeSession(sessionId);
  }

  forkSession(payload: ForkSessionPayload): Promise<SessionRecord> {
    return this.sessionLifecycle.forkSession(payload);
  }

  switchSessionAgent(sessionId: string, agentType: AgentId) {
    return this.sessionLifecycle.switchSessionAgent(sessionId, agentType);
  }

  listContextTransfers(sessionId: string) {
    validateSessionId(sessionId);
    return this.state.listContextTransfers(sessionId);
  }

  updateSessionTitle(payload: UpdateSessionTitlePayload) {
    return this.titles.update(payload);
  }

  async refineSessionTitle(
    payload: RefineSessionTitlePayload,
  ): Promise<SessionRecord | null> {
    return this.titles.refine(
      await this.getSession(payload.sessionId),
      payload,
    );
  }

  setSessionPinned(payload: SetSessionPinnedPayload) {
    return this.sessionLifecycle.setSessionPinned(payload);
  }

  async listSessionSlashCommands(
    agentType: AgentId,
    workspaceRootPath: string,
  ) {
    if (await this.agents.isAgentDisabled(agentType)) {
      return [];
    }
    return this.runtime.listSessionSlashCommands(agentType, workspaceRootPath);
  }

  rewindSession(payload: RewindSessionPayload) {
    return this.sessionRewind.rewind(payload);
  }

  async undoTurnChanges(input: UndoTurnChangesInput) {
    const { workspaceRootPath } = await this.requireWorkspacePaths(
      input.sessionId,
    );
    return this.workspaceChanges.undo({
      ...input,
      workspaceRootPath,
    });
  }

  async getToolCallResult(input: GetToolCallResultInput) {
    if (!isToolCallId(input?.toolCallId)) {
      throw new Error("Invalid tool call ID");
    }
    return this.state.getToolCallResult(input.toolCallId);
  }

  async getTurnChangeFile(input: TurnChangeFileContentRequest) {
    const { workspaceRootPath } = await this.requireWorkspacePaths(
      input.sessionId,
    );
    return this.workspaceChanges.getFileContent({
      ...input,
      workspaceRootPath,
    });
  }

  async listTurnChangeSets(sessionId: string) {
    const byMessage = await this.workspaceChanges.listBySession(sessionId);
    return Object.values(byMessage)
      .filter(
        (changeSet) =>
          changeSet.files.length > 0 &&
          changeSet.status !== "collecting" &&
          changeSet.status !== "error",
      )
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  async getTurnChangeDiff(input: TurnChangeDiffRequest) {
    const { workspaceRootPath } = await this.requireWorkspacePaths(
      input.sessionId,
    );
    return this.workspaceChanges.getDiff({
      ...input,
      workspaceRootPath,
    });
  }

  sendSessionMessage(command: SendSessionCommand) {
    return this.sessionTurns.sendSessionMessage(command);
  }

  private deliverTeammateReport(report: TeammateReportCommand) {
    return this.sessionTurns.deliverTeammateReport(report);
  }

  private submitSessionMessage(
    command: SendSessionCommand,
    options?: { hold?: boolean },
  ) {
    return this.sessionTurns.submitSessionMessage(command, options);
  }

  private acceptSessionMessage(
    command: SendSessionCommand,
    options?: { dequeued?: boolean; hold?: boolean },
  ) {
    return this.sessionTurns.acceptSessionMessage(command, options);
  }

  private startSessionRun(
    payload: SessionRuntimeMessage,
    savedMessage: MessageRecord,
    providerConfig: RuntimePersistence["providerConfig"],
  ) {
    return this.sessionTurns.startSessionRun(
      payload,
      savedMessage,
      providerConfig,
    );
  }

  private resumeDurableTurns() {
    return this.durableRecovery.resumeAll();
  }

  waitForSessionTurn(sessionId: string): Promise<SessionTurnOutcome | null> {
    return this.sessionTurns.waitForSessionTurn(sessionId);
  }

  private isAssistantWork(sessionId: string) {
    return (
      this.delegations.reporting(sessionId) ||
      this.remoteWork.reporting(sessionId)
    );
  }

  /** The next queued input runs at once, except an assistant's, which waits its turn for a slot. */
  private async continueQueue(sessionId: string) {
    const next = this.queuedFollowUps.peek(sessionId);
    if (next?.payload.origin && this.isAssistantWork(sessionId)) {
      this.runCapacity.hold(sessionId, null);
      this.runCapacity.startWaiting();
      return;
    }
    await this.startNextQueuedFollowUp(sessionId);
  }

  /** Delegated work that waited for a slot when the daemon stopped gets back in line. */
  private async requeueHeldWork() {
    for (const sessionId of await this.state.listSessionsWithQueuedInputs()) {
      if (!this.isAssistantWork(sessionId)) continue;
      if (this.runs.hasActiveRun(sessionId)) continue;
      const status = this.state.getLatestRun(sessionId)?.status ?? "completed";
      if (status !== "completed") continue;
      if (await sessionTakenOver(this.workOwnership, sessionId)) continue;
      this.runCapacity.hold(sessionId, null);
    }
    this.runCapacity.startWaiting();
  }

  private expireRun(sessionId: string, runId: string, reason: string) {
    return this.sessionTurns.expireRun(sessionId, runId, reason);
  }

  private async assistantState(personaId: string, sessionId: string) {
    try {
      const work = await this.delegations.known(personaId);
      const home =
        this.state.data.personalAgents.getById(personaId)?.homeSessionId;
      const sessionIds = new Set([
        sessionId,
        home,
        ...work.map((item) => item.sessionId),
      ]);
      return renderAssistantTurnState({
        now: new Date(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        goals: await this.goals.list({ personaId }),
        work,
        requests: this.agentRequests
          .listOpen()
          .filter((request) => sessionIds.has(request.sessionId)),
        followUps: this.followUps.list(personaId, "pending"),
      });
    } catch (error) {
      logDaemonDiagnostic("warn", "persona.turnStateFailed", { error });
      return null;
    }
  }

  private async changedFiles(sessionId: string) {
    const [toolCalls, changes] = await Promise.all([
      this.state.listToolCallsBySessionId(sessionId),
      this.state.turnChangeSets.listBySessionId(sessionId),
    ]);
    return [
      ...new Set([
        ...handoffFiles(toolCalls).changed,
        ...Object.values(changes).flatMap((change) =>
          change.files.map((file) => file.path),
        ),
      ]),
    ];
  }

  /** What a goal waits for besides its running sessions. */
  private goalWaits(issueId: string): string[] {
    const sessions = new Set(
      this.state.data.delegations
        .listByGoal(issueId)
        .map((row) => row.workSessionId),
    );
    return [
      ...this.agentRequests
        .listOpen()
        .filter(
          (request) =>
            request.goalIssueId === issueId || sessions.has(request.sessionId),
        )
        .map((request) => request.title),
      ...this.waits.openFor(issueId).map(waitLabel),
    ];
  }

  workCleanup() {
    return listWorkCleanup({
      worktrees: () => this.worktrees.listManagedWorktrees(),
      workOf: (sessionId) => this.delegations.holding(sessionId),
    });
  }

  private onGoalClosed(goal: AssistantGoal) {
    this.delegations.archiveFinished(goal.issueId);
    if (goal.phase !== "done") return;
    this.assistantMetrics.count(goal.personaId, "goalsDone");
    void this.delegations
      .workOf(goal.issueId)
      .then((work) => {
        if (work.every((item) => !item.userTookOver)) {
          this.assistantMetrics.count(goal.personaId, "goalsUnaided");
        }
      })
      .catch((error: unknown) =>
        logDaemonDiagnostic("warn", "assistantMetrics.goalFailed", { error }),
      );
  }

  async assistantQueue(): Promise<AssistantQueueState> {
    const stored = await this.state.getAppSetting(
      ASSISTANT_QUEUE_PAUSED_SETTING_KEY,
    );
    return { paused: stored === "true" };
  }

  async setAssistantQueuePaused(paused: boolean) {
    await this.state.setAppSetting(
      ASSISTANT_QUEUE_PAUSED_SETTING_KEY,
      String(paused),
    );
    this.events.emit("daemon.event", {
      type: "data.changed",
      areas: ["personal"],
    });
    return { paused };
  }

  private alertQueueDigest(personaId: string, titles: readonly string[]) {
    const persona = this.state.data.personalAgents.getById(personaId);
    if (!persona) return;
    this.alertHomeThread(
      persona.homeSessionId,
      titles.join("\n"),
      new Date().toISOString(),
    );
  }

  private alertHomeThread(sessionId: string, detail: string, at: string) {
    this.assistantMetrics.count(
      this.state.data.personalAgents.findByHomeSession(sessionId)?.id,
      "notifications",
    );
    void this.outbox
      .alert(
        { sessionId, kind: "turnCompleted", detail, requestId: null, at },
        "turn",
      )
      .catch((error: unknown) =>
        logDaemonDiagnostic("warn", "outbox.alertFailed", { error }),
      );
  }

  async reopenGoal(payload: ReopenGoalPayload, actor: IssueActor) {
    const goal = await reopenGoal(
      {
        goals: this.goals,
        issues: createGoalIssues(this.dataService),
        delegations: this.delegations,
        restoreSession: (sessionId) => this.restoreSession(sessionId),
        tellAssistant: (personaId, content) =>
          this.tellAssistant(personaId, content),
      },
      payload,
      actor,
    );
    this.assistantMetrics.count(goal.personaId, "goalsReopened");
    return goal;
  }

  /** The thread an assistant handles events in, started over once its model cache has gone cold. */
  private async backgroundSession(persona: PersonalAgentRow) {
    const current = persona.backgroundSessionId
      ? await this.state.getSession(persona.backgroundSessionId)
      : null;
    const role = await this.state.getAgentRole(persona.roleId);
    const fresh =
      current &&
      !current.archivedAt &&
      current.agentType === role?.agentId &&
      Date.now() - Date.parse(current.lastMessageAt ?? current.createdAt) <
        BACKGROUND_THREAD_IDLE_MS;
    if (current && fresh) return current.id;
    const session = await this.createSession({
      workspaceId: PERSONAL_WORKSPACE_ID,
      agentRoleId: persona.roleId,
      title: role?.name ?? "Assistant",
    });
    this.personalAgents.setBackgroundSession(persona.id, session.id);
    if (current && !current.archivedAt) {
      await this.archiveSession(current.id).catch(() => undefined);
    }
    return session.id;
  }

  private async postBackgroundResult(
    persona: PersonalAgentRow,
    message: {
      id: string;
      content: string;
      origin: MessageOrigin;
      goalIssueId?: string | null;
    },
  ) {
    const posted = await this.inbox.postToSession(
      persona.homeSessionId,
      message.content,
      message.origin,
      message.id,
    );
    await this.state.sessionAttention.recordPosted(
      persona.homeSessionId,
      posted.createdAt,
    );
    const goal = message.goalIssueId
      ? this.goals.get(message.goalIssueId)
      : null;
    if (goal?.plan) {
      this.goalQueue.finished(persona.id, message.content);
      return;
    }
    this.alertHomeThread(
      persona.homeSessionId,
      message.content,
      posted.createdAt,
    );
  }

  private isBackgroundThread(sessionId: string) {
    return (
      this.state.data.personalAgents.findByBackgroundSession(sessionId) !== null
    );
  }

  private async failedCalls(sessionId: string, runId: string) {
    return (await this.state.listToolCallsBySessionId(sessionId))
      .filter((call) => call.runId === runId && call.status === "failed")
      .slice(-5)
      .map((call) => {
        const output =
          typeof call.rawOutput === "string"
            ? call.rawOutput
            : JSON.stringify(call.rawOutput ?? "");
        return `${call.title}: ${output.slice(0, 300)}`;
      });
  }

  private async tellAssistant(personaId: string, content: string) {
    const persona = this.state.data.personalAgents.getById(personaId);
    if (!persona) return;
    await this.submitSessionMessage({
      sessionId: persona.homeSessionId,
      messageId: crypto.randomUUID(),
      content,
      delivery: "queue-after-run",
    });
  }

  private async userTurnMessage(sessionId: string) {
    const run = this.runs
      .activeRuns()
      .find((active) => active.sessionId === sessionId);
    if (!run || this.routines.runningRoutine(sessionId)) return null;
    const trigger = await this.state.getMessageById(run.triggerMessageId);
    return trigger?.role === "user" && !trigger.origin ? trigger : null;
  }

  /** False as soon as anything but the user's own words went into the running turn. */
  private async askedByUser(sessionId: string) {
    const trigger = await this.userTurnMessage(sessionId);
    if (!trigger) return false;
    const messages = await this.state.listMessagesBySessionId(sessionId);
    const start = messages.findIndex((message) => message.id === trigger.id);
    const inputs = [
      ...unansweredInputsBefore(messages.slice(0, start)),
      ...messages.slice(start).filter((message) => message.role === "user"),
    ];
    return inputs.every((message) => !message.origin);
  }

  resumeQueuedSession(sessionId: string) {
    return this.queueDispatcher.resumeQueuedSession(sessionId);
  }

  updateQueuedAgentInput(
    sessionId: string,
    messageId: string,
    content: string,
    attachments?: MessageAttachment[],
  ) {
    return this.queueDispatcher.updateQueuedAgentInput(
      sessionId,
      messageId,
      content,
      attachments,
    );
  }

  deleteQueuedAgentInput(sessionId: string, messageId: string) {
    return this.queueDispatcher.deleteQueuedAgentInput(sessionId, messageId);
  }

  steerQueuedAgentInput(sessionId: string, messageId: string) {
    return this.queueDispatcher.steerQueuedAgentInput(sessionId, messageId);
  }

  sendQueuedAgentInputNow(sessionId: string, messageId: string) {
    return this.queueDispatcher.sendQueuedAgentInputNow(sessionId, messageId);
  }

  private startNextQueuedFollowUp(sessionId: string) {
    return this.queueDispatcher.startNextQueuedFollowUp(sessionId);
  }

  setSessionRuntimeMode(sessionId: string, modeId: string) {
    return this.runtime.setSessionRuntimeMode(sessionId, modeId);
  }

  setSessionRuntimeConfigOption(
    sessionId: string,
    configId: string,
    value: boolean | string,
  ) {
    return this.runtime.setSessionRuntimeConfigOption(
      sessionId,
      configId,
      value,
    );
  }

  stopSession(sessionId: string) {
    return this.sessionTurns.stopSession(sessionId);
  }

  private stopSessionWork(sessionId: string) {
    return this.sessionTurns.stopSessionWork(sessionId);
  }

  private stopTeammateSession(
    sessionId: string,
    options: { discardQueued: boolean },
  ) {
    return this.sessionTurns.stopTeammateSession(sessionId, options);
  }

  private stopSessionTurn(sessionId: string) {
    return this.sessionTurns.stopSessionTurn(sessionId);
  }

  private disposeSessionRuntime(sessionId: string) {
    return this.sessionTurns.disposeSessionRuntime(sessionId);
  }

  resolvePermission(requestId: string, optionId: string) {
    return this.runtime.resolveAgentPermission(requestId, optionId);
  }

  resolveQuestion(questionId: string, answer: string) {
    return this.runtime.resolveAgentQuestion(questionId, answer);
  }

  resolvePlanApproval(approvalId: string, decision: AgentPlanApprovalDecision) {
    return this.runtime.resolveAgentPlanApproval(approvalId, decision);
  }

  private createRuntimePersistence(
    session: Pick<SessionRecord, "id" | "agentType">,
  ): Promise<RuntimePersistence> {
    return this.sessionTurns.createRuntimePersistence(session);
  }

  private async performShutdown() {
    this.stopping = true;
    await this.startupRecovery;
    this.routines.stop();
    await this.followUps.stop();
    await this.waits.stop();
    await this.goalQueue.stop();
    this.agentRequests.stop();
    await this.assistantBackground.stop();
    this.outbox.stop();
    this.workStalls.stop();
    clearInterval(this.checkpointReconcileTimer);
    this.keepAwake.dispose();
    await this.scriptRuns.shutdown();
    this.runCapacity.close(new Error("Daemon is shutting down"));
    const interrupted = await this.runs.interruptAll();
    await this.state.noteRestartInterruptions(
      interrupted.map((run) => run.sessionId),
    );
    this.queuedFollowUps.clear();
    await this.delegations.dispose();
    this.remoteHosts.dispose();
    try {
      const results = await Promise.allSettled([
        this.runtime.shutdown(),
        this.acpRegistry.ready,
        Promise.resolve().then(() => this.searchService.dispose()),
        this.applications.dispose(),
        Promise.resolve().then(() => this.mcp.dispose()),
        this.terminals.dispose(),
        this.memory.shutdown(),
        Promise.resolve().then(() => this.workspaces.close()),
      ]);
      await closeDurableHosts();
      await this.runs.drainBackground();
      await this.runtime.flushEvents();
      const failures = results.flatMap((result) =>
        result.status === "rejected" ? [result.reason] : [],
      );
      if (failures.length)
        throw new AggregateError(failures, "Daemon shutdown failed");
    } finally {
      this.state.close();
      this.events.removeAllListeners();
    }
  }

  private refreshSessionWorkingPath(payload: SessionRuntimeMessage) {
    return this.sessionTurns.refreshSessionWorkingPath(payload);
  }

  private requireWorkspacePaths(sessionId: string) {
    return this.sessionTurns.requireWorkspacePaths(sessionId);
  }

  private dispatchSteeringMessage(
    payload: SessionRuntimeMessage,
    userMessage: MessageRecord,
    providerConfig: AgentRuntimeProviderConfig | null,
  ) {
    return this.queueDispatcher.dispatchSteeringMessage(
      payload,
      userMessage,
      providerConfig,
    );
  }
}

export function onAgentEvent(
  service: WindiloDaemonService,
  listener: (event: AgentEvent) => void,
) {
  const daemonListener = (event: WindiloDaemonEvent) => {
    if (isAgentEvent(event) && !("conversationId" in event)) {
      listener(event);
    }
  };
  service.events.on("daemon.event", daemonListener);
  return () => {
    service.events.off("daemon.event", daemonListener);
  };
}
