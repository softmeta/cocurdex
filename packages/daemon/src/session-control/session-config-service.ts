import {
  type AgentDescriptor,
  CHAT_WORKSPACE_ID,
  type CreateSessionPayload,
  type HostPrincipal,
  isChatWorkspaceId,
  isPersonalWorkspaceId,
  PERSONAL_WORKSPACE_ID,
  principalHasScope,
  ReasonError,
  type SessionConfiguration,
  type SessionRecord,
  type UpdateSessionRuntimePayload,
  validateSessionConfiguration,
} from "@cocurdex/shared";
import type { AgentCatalog } from "../agents";
import { LOCAL_REQUEST_CONTEXT } from "../host-access";
import type { DaemonProviderService } from "../provider";
import { withServerProviderConnection } from "../provider/server-connection";
import type { DaemonState } from "../state";
import type { WorkspaceHost } from "../workspace-host";
import type { SessionCommandQueue } from "./commands";
import { applySessionConfiguration } from "./configuration";
import {
  type NewSessionContext,
  resolveNewSession,
  resolveNewSessionDefaults,
  resolveSwitchedAgent,
} from "./create-session";
import type { SessionRunCoordinator } from "./run-coordinator";
import { resolveRuntimeUpdate } from "./update-runtime";

export interface SessionConfigServiceDeps {
  state: DaemonState;
  agents: Pick<
    AgentCatalog,
    | "detectAgents"
    | "discoverAgentCapabilities"
    | "listAgents"
    | "ensureAvailable"
  >;
  providerService: Pick<
    DaemonProviderService,
    "listCompatibleProviderModels" | "getAgentProviderDefault"
  >;
  workspaces: Pick<WorkspaceHost, "ensureFormWorkspace">;
  sessionCommands: SessionCommandQueue;
  runs: Pick<SessionRunCoordinator, "hasActiveRun">;
  adoptHomeThreadRuntime(session: SessionRecord): Promise<void>;
  announceSessionsChanged(): void;
}

export class SessionConfigService {
  constructor(private readonly deps: SessionConfigServiceDeps) {}

  async saveSessionConfiguration(
    input: SessionConfiguration,
    principal: HostPrincipal = LOCAL_REQUEST_CONTEXT.principal,
  ) {
    validateSessionConfiguration(input);
    const session = await this.deps.sessionCommands.run(input.id, async () =>
      this.configureSession(
        principalHasScope(principal, "credentials")
          ? input
          : await this.applyServerProviderConnection(input),
      ),
    );
    this.deps.announceSessionsChanged();
    return session;
  }

  async updateSessionRuntime(
    input: UpdateSessionRuntimePayload,
    principal: HostPrincipal,
  ) {
    const saved = await this.applySessionRuntime(input, principal);
    await this.deps.adoptHomeThreadRuntime(saved);
    return saved;
  }

  async applySessionRuntime(
    input: UpdateSessionRuntimePayload,
    principal: HostPrincipal,
  ) {
    const session = await this.deps.state.getSession(input.sessionId);
    if (!session)
      throw new ReasonError(
        "session.notFound",
        `Session ${input.sessionId} was not found.`,
      );
    const agent = (await this.deps.agents.listAgents(session.agentType)).find(
      (candidate) => candidate.id === session.agentType,
    );
    const configuration = resolveRuntimeUpdate(session, input, {
      compatibleModels:
        await this.deps.providerService.listCompatibleProviderModels(
          session.agentType,
        ),
      permissionModes:
        agent?.capabilities.permissionModes.map((option) => option.id) ?? [],
    });
    return this.saveSessionConfiguration(configuration, principal);
  }

  async resolveNewSessionDefaults(input: CreateSessionPayload) {
    return resolveNewSessionDefaults(
      input,
      await this.newSessionContext(input),
    );
  }

  async createSession(input: CreateSessionPayload) {
    const configuration = await resolveNewSession(
      input,
      crypto.randomUUID(),
      await this.newSessionContext(input),
    );
    return this.saveSessionConfiguration(configuration);
  }

  async resolveSwitchedAgent(session: SessionRecord, agent: AgentDescriptor) {
    return resolveSwitchedAgent(agent, {
      workspaceSessions: await this.workspaceSessions(session.workspaceId),
      ...this.modelSources(),
    });
  }

  private async workspaceSessions(workspaceId: string) {
    const sessions = await this.deps.state.listSessions();
    return sessions
      .filter((session) => session.workspaceId === workspaceId)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  private modelSources(): Pick<
    NewSessionContext,
    "compatibleModels" | "defaultModel"
  > {
    return {
      compatibleModels: (agentId) =>
        this.deps.providerService.listCompatibleProviderModels(agentId),
      defaultModel: (agentId) =>
        this.deps.providerService.getAgentProviderDefault(agentId),
    };
  }

  private async newSessionContext(
    input: CreateSessionPayload,
  ): Promise<NewSessionContext> {
    const role = input.agentRoleId
      ? await this.deps.state.getAgentRole(input.agentRoleId)
      : null;
    if (input.agentRoleId && !role) {
      throw new Error(`Agent role ${input.agentRoleId} was not found.`);
    }
    return {
      role,
      agents: await this.deps.agents.detectAgents(
        input.agentType ?? role?.agentId,
      ),
      discoverCapabilities: async (agent) => {
        const [discovered] = await this.deps.agents.discoverAgentCapabilities([
          agent,
        ]);
        return discovered ?? agent;
      },
      workspaceSessions: await this.workspaceSessions(input.workspaceId),
      ...this.modelSources(),
    };
  }

  private async applyServerProviderConnection(
    input: SessionConfiguration,
  ): Promise<SessionConfiguration> {
    const snapshot = input.providerSnapshot;
    if (!snapshot) return input;
    const configs = await this.deps.state.listProviderConfigs();
    const config =
      configs.find((candidate) => candidate.id === snapshot.providerId) ?? null;
    const models = config
      ? await this.deps.state.listProviderModels(config.id)
      : [];
    const stored = await this.deps.state.getSession(input.id);
    return {
      ...input,
      providerSnapshot: withServerProviderConnection(snapshot, {
        config,
        model:
          models.find((candidate) => candidate.modelId === snapshot.modelId) ??
          null,
        stored: stored?.providerSnapshot ?? null,
      }),
    };
  }

  private async configureSession(input: SessionConfiguration) {
    await this.deps.agents.ensureAvailable(input.agentType);
    if (isChatWorkspaceId(input.workspaceId)) {
      await this.deps.workspaces.ensureFormWorkspace(CHAT_WORKSPACE_ID, "Chat");
    }
    if (isPersonalWorkspaceId(input.workspaceId)) {
      await this.deps.workspaces.ensureFormWorkspace(
        PERSONAL_WORKSPACE_ID,
        "Personal",
      );
    }
    const workspace = (await this.deps.state.listWorkspaces()).find(
      (item) => item.id === input.workspaceId,
    );
    if (!workspace) throw new Error(`Workspace ${input.workspaceId} not found`);
    const existing = await this.deps.state.getSession(input.id);
    if (
      existing &&
      this.deps.runs.hasActiveRun(input.id) &&
      (existing.agentType !== input.agentType ||
        existing.worktreePath !== input.worktreePath)
    ) {
      throw new Error(
        "Stop the session before changing its agent or working path",
      );
    }
    const session = applySessionConfiguration(
      input,
      existing,
      new Date().toISOString(),
    );
    await this.deps.state.saveSession(session);
    return session;
  }
}
