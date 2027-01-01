import type { WorkCleanupItem } from "@cocurdex/shared";
import type { AgentRequestService } from "../agent-requests";
import type { ApplicationActions } from "../application-actions";
import { resolveApplicationPrincipal } from "../application-principal";
import type { ApplicationService } from "../application-service";
import type { DaemonSettingsService } from "../daemon-settings";
import type { DaemonDataService } from "../data-service";
import type { DaemonDeckService } from "../decks";
import type { DelegationModule, RemoteWorkHost } from "../delegation";
import type { GoalService } from "../goals";
import type { MemoryService } from "../memory";
import type { PeerMessagingService } from "../peer-messaging";
import type { AssistantBackground, FollowUpService } from "../personal";
import { type PersonalAgentService, personaWritePartition } from "../personal";
import type { RoutineService } from "../routines";
import type { ScriptRunModule } from "../script-run";
import { readSessionActivity, type TurnStartContext } from "../session-control";
import type { DaemonState } from "../state";
import type { TeamModule } from "../team";
import type { WaitService } from "../waits";
import type { WorkspaceHost } from "../workspace-host";
import { registerApplicationTools } from "./groups/applications";
import { registerAssistantTools } from "./groups/assistant";
import { registerBackgroundTools } from "./groups/background";
import { registerDeckTools } from "./groups/decks";
import { registerFollowUpTools } from "./groups/follow-ups";
import { registerGoalTools } from "./groups/goals";
import { registerHistoryTools } from "./groups/history";
import { registerIssueTools } from "./groups/issues";
import { registerMemoryTools } from "./groups/memory";
import { registerMessagingTools } from "./groups/messaging";
import { registerNoteTools } from "./groups/notes";
import { registerRequestTools } from "./groups/requests";
import { registerRoutineTools } from "./groups/routines";
import { registerScriptRunTools } from "./groups/script-run";
import { registerSettingsTools } from "./groups/settings";
import { registerTeamTools } from "./groups/team";
import { registerWaitTools } from "./groups/waits";
import { registerWorkTools } from "./groups/work";
import type { AgentToolRegistry } from "./tool-registry";

export interface DaemonAgentToolDeps {
  state: Pick<DaemonState, "getSession" | "data">;
  peerMessaging: PeerMessagingService;
  team: TeamModule;
  turnStart: TurnStartContext;
  memory: MemoryService;
  scriptRuns: ScriptRunModule;
  applications: ApplicationService;
  applicationActions: ApplicationActions;
  /** Whether everything the session's running turn answers was written by the user. */
  askedByUser(sessionId: string): Promise<boolean>;
  personalAgents: PersonalAgentService;
  delegations: DelegationModule;
  workCleanup(): Promise<WorkCleanupItem[]>;
  goals: GoalService;
  background: AssistantBackground;
  remoteWork: RemoteWorkHost;
  routines: RoutineService;
  followUps: FollowUpService;
  waits: WaitService;
  agentRequests: AgentRequestService;
  workspaces: WorkspaceHost;
  settings: DaemonSettingsService;
  dataService: DaemonDataService;
  decks: DaemonDeckService;
  deleteRoutine(id: string, keepSessionId?: string): Promise<void>;
}

export function registerDaemonAgentTools(
  registry: AgentToolRegistry,
  deps: DaemonAgentToolDeps,
) {
  registerMessagingTools(registry, {
    listPeers: (fromSessionId) => deps.peerMessaging.listPeers(fromSessionId),
    sendPeerMessage: (payload) => deps.peerMessaging.send(payload),
  });
  registerTeamTools(registry, deps.team);
  registerHistoryTools(registry, {
    readSessionActivity: (caller, sessionId) =>
      readSessionActivity(
        deps.turnStart.activityReader(),
        caller.sessionId,
        sessionId,
        (id) => {
          const home = deps.state.data.personalAgents.findByBackgroundSession(
            caller.sessionId,
          )?.homeSessionId;
          const requester =
            deps.state.data.delegations.get(id)?.requesterSessionId ?? null;
          return home && (id === home || requester === home)
            ? caller.sessionId
            : requester;
        },
      ),
  });
  registerMemoryTools(registry, {
    isEnabled: () => deps.memory.areToolsEnabledSync(),
    recall: async (input, caller) => {
      const scope = await deps.turnStart.personaMemoryScopeFor(
        caller.sessionId,
      );
      return deps.memory.recallIn(input, scope?.read ?? null);
    },
    show: async (id, caller) => {
      const scope = await deps.turnStart.personaMemoryScopeFor(
        caller.sessionId,
      );
      return deps.memory.showIn(id, scope?.read ?? null);
    },
    remember: async (input, caller, target) => {
      const scope = await deps.turnStart.personaMemoryScopeFor(
        caller.sessionId,
      );
      return deps.memory.rememberIn(
        input,
        scope ? personaWritePartition(scope, target) : null,
      );
    },
    policy: (caller) =>
      caller.sessionKind === "personal"
        ? Promise.resolve(deps.memory.agentInstructions(true, true))
        : deps.memory.policy(),
  });
  registerScriptRunTools(registry, deps.scriptRuns);
  const personaOf = async (sessionId: string) => {
    const session = await deps.state.getSession(sessionId);
    return session
      ? (deps.personalAgents.personaForSession(session)?.id ?? null)
      : null;
  };
  // The user meets a background thread's requests in the home thread, which outlives it.
  const requestOwner = (sessionId: string) => {
    const persona =
      deps.state.data.personalAgents.findByBackgroundSession(sessionId);
    return {
      sessionId: persona?.homeSessionId ?? sessionId,
      background: persona !== null,
    };
  };
  registerApplicationTools(
    registry,
    deps.applications,
    (sessionId) =>
      resolveApplicationPrincipal(sessionId, {
        getSession: (id) => deps.state.getSession(id),
        persona: (session) =>
          deps.personalAgents.personaForSession(session)?.id ?? null,
        delegation: (id) =>
          deps.state.data.delegations.get(id)?.personaId ?? null,
        teamLead: async (id) =>
          (await deps.team.findForSession(id))?.team.leadSessionId ?? null,
      }),
    {
      guard: async (sessionId, principal, goal) => {
        const { personaId } = principal;
        if (!personaId) return null;
        const owner = requestOwner(principal.workSessionId ?? sessionId);
        const goalIssueId = goal
          ? (await deps.goals.require({ goal, personaId })).issueId
          : principal.workSessionId
            ? (deps.state.data.delegations.get(principal.workSessionId)
                ?.goalIssueId ?? null)
            : null;
        const caller = {
          personaId,
          sessionId,
          requestSessionId: owner.sessionId,
          background: owner.background,
          askedByUser: await deps.askedByUser(sessionId),
          goalIssueId,
        };
        return (call, execute) =>
          deps.applicationActions.run(
            caller,
            call,
            execute,
            (result) =>
              (result as { isError?: boolean } | null)?.isError === true,
          );
      },
    },
  );
  registerWorkTools(registry, {
    personaOf,
    catalog: (query) => deps.delegations.catalog(query),
    start: (payload, options) => deps.delegations.start(payload, options),
    list: (personaId) => deps.delegations.list(personaId),
    send: (payload, options) => deps.delegations.send(payload, options),
    stop: (target) => deps.delegations.stop(target),
    cleanup: () => deps.workCleanup(),
    archive: (target) => deps.delegations.archive(target),
    reporting: (sessionId) =>
      deps.delegations.reporting(sessionId) ||
      deps.remoteWork.reporting(sessionId),
    report: (sessionId, report) =>
      deps.delegations.reporting(sessionId)
        ? deps.delegations.recordReport(sessionId, report)
        : deps.remoteWork.recordReport(sessionId, report),
  });
  registerGoalTools(registry, {
    personaOf,
    list: (payload) => deps.goals.list(payload),
    others: async (personaId) => {
      const agents = await deps.personalAgents.list();
      if (!agents.find((agent) => agent.id === personaId)?.isDefault) {
        return null;
      }
      return new Map(
        agents
          .filter((agent) => agent.id !== personaId)
          .map((agent) => [agent.id, agent.role.name]),
      );
    },
    read: (target) => deps.goals.read(target),
    create: (payload, actor) => deps.goals.create(payload, actor),
    update: (payload, actor) => deps.goals.update(payload, actor),
    finish: (payload, actor) => deps.goals.finish(payload, actor),
  });
  registerAssistantTools(registry, {
    personaOf,
    setUserAddress: async (personaId, userAddress) =>
      (await deps.personalAgents.update({ id: personaId, userAddress }))
        .userAddress,
  });
  registerRoutineTools(registry, {
    personaOf,
    list: (agentId) => deps.routines.list(agentId),
    get: (id) => deps.routines.get(id),
    create: (payload) => deps.routines.create(payload),
    update: (payload) => deps.routines.update(payload),
    delete: (id, callerSessionId) => deps.deleteRoutine(id, callerSessionId),
    run: (id) => deps.routines.runNow(id).run,
    runs: (routineId, limit) => deps.routines.runs(routineId, limit),
    reporting: (sessionId) => deps.routines.isReporting(sessionId),
    report: (sessionId, report) => deps.routines.report(sessionId, report),
  });
  registerFollowUpTools(registry, {
    personaOf,
    list: (agentId) => deps.followUps.list(agentId),
    get: (id) => deps.followUps.get(id),
    create: (payload) => deps.followUps.create(payload),
    cancel: (id) => deps.followUps.cancel(id),
    resolveGoal: async (goal, personaId) =>
      (await deps.goals.require({ goal, personaId })).issueId,
  });
  registerWaitTools(registry, {
    personaOf,
    create: (payload) => deps.waits.create(payload),
    list: (personaId) => deps.waits.list({ personaId }),
    cancel: (id, personaId) => deps.waits.cancel(id, personaId),
  });
  registerBackgroundTools(registry, {
    reporting: (sessionId) => deps.background.reporting(sessionId),
    report: (sessionId, report) => deps.background.report(sessionId, report),
  });
  registerRequestTools(registry, {
    create: (payload) =>
      deps.agentRequests.create({
        ...payload,
        ...requestOwner(payload.sessionId),
      }),
    withdraw: (id, sessionId) =>
      deps.agentRequests.withdraw(id, requestOwner(sessionId).sessionId),
    resolveGoal: async (goal, caller) =>
      (
        await deps.goals.require({
          goal,
          personaId: await personaOf(caller.sessionId),
        })
      ).issueId,
    listForSession: (sessionId) =>
      deps.agentRequests.listForSession(requestOwner(sessionId).sessionId),
  });
  registerSettingsTools(registry, {
    getWorktreeEnvironment: (workspaceId) =>
      deps.workspaces.getWorktreeEnvironment(workspaceId),
    proposeWorktreeEnvironment: (input) =>
      deps.workspaces.proposeWorktreeEnvironment(input),
    getSettingValue: (key, workspaceId) =>
      deps.settings.getValue(key, workspaceId),
    setSettingValue: (input) => deps.settings.setValue(input),
  });
  registerNoteTools(registry, {
    list: () => deps.dataService.listNotes(),
    get: (id) => deps.dataService.getNote({ id }),
    create: (payload) => deps.dataService.createNote(payload),
    update: (payload) => deps.dataService.updateNote(payload),
  });
  registerIssueTools(registry, {
    loadView: (viewId) => deps.dataService.loadIssueView({ viewId }),
    resolveIssue: async (ref) => {
      const resolved = await deps.dataService.resolveIssue(ref);
      return resolved
        ? deps.dataService.getIssueDetail({ id: resolved.id })
        : null;
    },
    create: (payload) => deps.dataService.createIssue(payload),
    update: (payload) => deps.dataService.updateIssue(payload),
    comment: (payload) => deps.dataService.commentIssue(payload),
  });
  registerDeckTools(registry, {
    list: () => deps.decks.list(),
    get: (id) => deps.decks.get({ id }),
    create: (payload) => deps.decks.create(payload),
    update: (payload) => deps.decks.update(payload),
  });
}
