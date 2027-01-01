import {
  type InitializeResponse,
  type NewSessionRequest,
  type PromptResponse,
  RequestError,
  type RequestPermissionRequest,
  type SetSessionConfigOptionRequest,
} from "@agentclientprotocol/sdk/unstable";
import {
  AcpAgentAdapter,
  type AcpConnection,
  type AcpConnectionFactory,
} from "@cocurdex/agent-adapters/internal/acp/acp-agent-adapter";
import { AgentSteeringUnavailableError } from "@cocurdex/agent-core";
import type {
  AgentDescriptor,
  AgentEvent,
  AgentProviderSessionRecord,
  MessageRecord,
} from "@cocurdex/shared";
import { describe, expect, it, vi } from "vitest";

const descriptor: AgentDescriptor = {
  id: "acp:grok-build",
  label: "Grok Build",
  availability: "available",
  capabilities: {
    sessionModes: [
      { id: "default", name: "Default" },
      { id: "plan", name: "Plan" },
    ],
    permissionModes: [],
    writeModes: ["read-only", "native-write"],
    supportsSteering: false,
    supportsSelections: true,
    supportsStreaming: true,
    sessionTitleStrategy: "native",
    transport: "acp",
  },
};

function createHistory(sessionId: string): MessageRecord[] {
  return [
    {
      id: "user-1",
      sessionId,
      role: "user",
      content: "Earlier request",
      attachments: [],
      createdAt: "2026-07-24T00:00:00.000Z",
    },
  ];
}

function createAcpConnection(
  overrides: Partial<AcpConnection> = {},
): AcpConnection {
  return {
    initialize: async () => ({
      protocolVersion: 1,
      agentCapabilities: {},
    }),
    authenticate: async () => ({}),
    logout: async () => ({}),
    newSession: async () => ({ sessionId: "new-session" }),
    loadSession: async () => ({}),
    resumeSession: async () => ({}),
    forkSession: async () => ({ sessionId: "forked-session" }),
    setSessionMode: async () => ({}),
    setSessionModel: async () => ({}),
    extNotification: async () => {},
    extRequest: async () => ({}),
    setSessionConfigOption: async () => ({ configOptions: [] }),
    prompt: async (): Promise<PromptResponse> => ({
      stopReason: "end_turn",
    }),
    cancel: async () => undefined,
    close: () => Promise.resolve(),
    ...overrides,
  };
}

describe("AcpAgentAdapter discoverSessionModes", () => {
  it("opens a throwaway session to read the mode list and closes it", async () => {
    const close = vi.fn(async () => {});
    const newSession = vi.fn(async () => ({
      sessionId: "probe-session",
      modes: {
        currentModeId: "normal",
        availableModes: [
          { id: "normal", name: "Code", description: "Write and edit code" },
          { id: "bypass", name: "Bypass Permissions" },
        ],
      },
    }));
    const adapter = new AcpAgentAdapter(
      { args: ["acp"], command: "acp:devin", descriptor },
      async () =>
        createAcpConnection({
          close,
          newSession: newSession as AcpConnection["newSession"],
        }),
    );

    const modes = await adapter.discoverSessionModes({
      executablePath: "/usr/local/bin/devin",
    });

    expect(modes).toEqual([
      { id: "normal", name: "Code", description: "Write and edit code" },
      { id: "bypass", name: "Bypass Permissions", description: null },
    ]);
    expect(close).toHaveBeenCalled();
  });
});

describe("AcpAgentAdapter", () => {
  it("negotiates ACP, creates a provider session, and maps a prompt turn", async () => {
    const events: AgentEvent[] = [];
    const providerUpdates: AgentProviderSessionRecord[] = [];
    let handlers: Parameters<AcpConnectionFactory>[0]["handlers"] | undefined;

    const connection: AcpConnection = {
      initialize: vi.fn(
        async (): Promise<InitializeResponse> => ({
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: {
              image: true,
            },
            sessionCapabilities: {
              resume: {},
            },
          },
          authMethods: [{ id: "cached_token", name: "Cached token" }],
        }),
      ),
      authenticate: vi.fn(async () => ({})),
      logout: vi.fn(async () => ({})),
      newSession: vi.fn(async () => ({
        sessionId: "grok-session-1",
        modes: {
          currentModeId: "default",
          availableModes: [
            { id: "default", name: "Default" },
            { id: "plan", name: "Plan" },
          ],
        },
        models: {
          currentModelId: "grok-4.5",
          availableModels: [
            { modelId: "grok-4.5", name: "Grok 4.5" },
            { modelId: "grok-mini", name: "Grok Mini" },
          ],
        },
      })),
      loadSession: vi.fn(async () => ({})),
      resumeSession: vi.fn(async () => ({})),
      forkSession: vi.fn(async () => ({ sessionId: "forked-session" })),
      setSessionMode: vi.fn(async () => ({})),
      setSessionModel: vi.fn(async () => ({})),
      extNotification: vi.fn(async () => {}),
      extRequest: vi.fn(async () => ({})),
      setSessionConfigOption: vi.fn(async () => ({
        configOptions: [
          {
            id: "safe-mode",
            name: "Safe mode",
            type: "boolean" as const,
            currentValue: true,
          },
        ],
      })),
      prompt: vi.fn(async (): Promise<PromptResponse> => {
        await handlers?.onSessionUpdate({
          sessionId: "grok-session-1",
          update: {
            sessionUpdate: "agent_message_chunk",
            messageId: "assistant-1",
            content: { type: "text", text: "Done" },
          },
        });
        return { stopReason: "end_turn" };
      }),
      cancel: vi.fn(async () => undefined),
      close: vi.fn(),
    };
    const connectionFactory: AcpConnectionFactory = vi.fn(async (options) => {
      handlers = options.handlers;
      return connection;
    });
    const adapter = new AcpAgentAdapter(
      {
        args: ["--no-auto-update", "agent", "stdio"],
        authMethodPriority: ["cached_token"],
        command: "grok",
        descriptor,
        modelProviderId: descriptor.id,
      },
      connectionFactory,
    );
    const sessionId = "app-session-1";
    const session = adapter.createSession(
      {
        session: {
          id: sessionId,
          workspaceId: "workspace-1",
          title: "Test",
          agentType: "acp:grok-build",
          status: "idle",
          writeMode: "native-write",
          sessionModeId: "plan",
          createdAt: "2026-07-24T00:00:00.000Z",
          updatedAt: "2026-07-24T00:00:00.000Z",
          lastMessageAt: null,
        },
        workspaceRootPath: "/workspace",
        onProviderSessionUpdate(update) {
          if (update) {
            providerUpdates.push(update);
          }
        },
      },
      (event) => events.push(event),
    );

    const result = await session.sendMessage({
      content: "Continue",
      attachments: [],
      history: createHistory(sessionId),
      providerSnapshot: {
        providerId: "acp:grok-build",
        providerName: "Grok Build",
        modelId: "grok-mini",
        modelName: "Grok Mini",
        api: "openai-completions",
        baseUrl: "https://example.test",
      },
    });
    await session.setMode?.("default");
    await session.setConfigOption?.("safe-mode", true);

    expect(connection.initialize).toHaveBeenCalledWith(
      expect.objectContaining({
        protocolVersion: 1,
        clientInfo: expect.objectContaining({ name: "Cocurdex" }),
      }),
    );
    expect(connection.authenticate).toHaveBeenCalledWith({
      methodId: "cached_token",
    });
    expect(connection.newSession).toHaveBeenCalledWith({
      cwd: "/workspace",
      mcpServers: [],
    });
    expect(connection.setSessionModel).toHaveBeenCalledWith({
      sessionId: "grok-session-1",
      modelId: "grok-mini",
    });
    expect(connection.prompt).toHaveBeenCalledWith({
      sessionId: "grok-session-1",
      prompt: [{ type: "text", text: "Continue" }],
    });
    expect(connection.setSessionMode).toHaveBeenNthCalledWith(1, {
      sessionId: "grok-session-1",
      modeId: "plan",
    });
    expect(connection.setSessionMode).toHaveBeenNthCalledWith(2, {
      sessionId: "grok-session-1",
      modeId: "default",
    });
    expect(connection.setSessionConfigOption).toHaveBeenCalledWith({
      sessionId: "grok-session-1",
      configId: "safe-mode",
      type: "boolean",
      value: true,
    });
    expect(providerUpdates).toEqual([
      expect.objectContaining({
        providerSessionId: "grok-session-1",
        resumable: true,
      }),
    ]);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "capabilities.updated",
        capabilities: expect.objectContaining({
          protocol: { kind: "acp", version: 1 },
          loadSession: true,
          resumeSession: true,
        }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "message.delta",
        delta: "Done",
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "turn.completed",
        stopReason: "end_turn",
      }),
    );
    expect(events).toContainEqual({
      type: "session.mode.updated",
      sessionId,
      currentModeId: "default",
    });
    expect(events).toContainEqual({
      type: "session.config.updated",
      sessionId,
      configOptions: [
        {
          id: "safe-mode",
          name: "Safe mode",
          type: "boolean",
          currentValue: true,
        },
      ],
    });
    expect(result).toMatchObject({
      sessionId,
      role: "assistant",
      content: "Done",
    });
    const deltaEvent = events.find((event) => event.type === "message.delta");
    expect(result.id).toBe(
      deltaEvent?.type === "message.delta" ? deltaEvent.messageId : null,
    );
  });

  it("sends provider session metadata computed from initialize on new sessions", async () => {
    const newSession = vi.fn(async () => ({
      sessionId: "antigravity-session",
    }));
    const sessionMeta = vi.fn((initialized: InitializeResponse) =>
      initialized.agentInfo?.version === "1.4.5"
        ? { antigravity: { disabledTools: ["run_workflow"] } }
        : undefined,
    );
    const session = new AcpAgentAdapter(
      {
        args: [],
        command: "agy_acp_server",
        descriptor,
        sessionMeta,
      },
      async () =>
        createAcpConnection({
          initialize: async () => ({
            protocolVersion: 1,
            agentCapabilities: {},
            agentInfo: { name: "antigravity-acp", version: "1.4.5" },
          }),
          newSession: newSession as AcpConnection["newSession"],
        }),
    ).createSession(
      {
        session: {
          id: "meta-session",
          workspaceId: "workspace-1",
          title: "Meta",
          agentType: "acp:grok-build",
          status: "idle",
          writeMode: "native-write",
          sessionModeId: null,
          createdAt: "2026-07-24T00:00:00.000Z",
          updatedAt: "2026-07-24T00:00:00.000Z",
          lastMessageAt: null,
        },
        workspaceRootPath: "/workspace",
      },
      () => undefined,
    );

    await session.sendMessage({ content: "Hi", history: [] });

    expect(sessionMeta).toHaveBeenCalledWith(
      expect.objectContaining({
        agentInfo: { name: "antigravity-acp", version: "1.4.5" },
      }),
    );
    expect(newSession).toHaveBeenCalledWith({
      cwd: "/workspace",
      mcpServers: [],
      _meta: { antigravity: { disabledTools: ["run_workflow"] } },
    });
  });

  it("passes the other workspace folders to agents that accept additional directories", async () => {
    async function openedSession(sessionCapabilities: object) {
      const newSession = vi.fn(async (_request: NewSessionRequest) => ({
        sessionId: "multi-root",
      }));
      const session = new AcpAgentAdapter(
        { args: [], command: "agy", descriptor },
        async () =>
          createAcpConnection({
            initialize: async () => ({
              protocolVersion: 1,
              agentCapabilities: { sessionCapabilities },
            }),
            newSession: newSession as AcpConnection["newSession"],
          }),
      ).createSession(
        {
          session: {
            id: "multi-root-session",
            workspaceId: "workspace-1",
            title: "Multi root",
            agentType: "acp:grok-build",
            status: "idle",
            writeMode: "native-write",
            sessionModeId: null,
            createdAt: "2026-07-24T00:00:00.000Z",
            updatedAt: "2026-07-24T00:00:00.000Z",
            lastMessageAt: null,
          },
          workspaceRootPath: "/workspace",
          workspaceRootPaths: [
            "/workspace",
            "/research",
            "/notes",
            "/research",
          ],
        },
        () => undefined,
      );
      await session.sendMessage({ content: "Hi", history: [] });
      return newSession.mock.calls[0]?.[0];
    }

    expect(await openedSession({ additionalDirectories: {} })).toEqual({
      cwd: "/workspace",
      mcpServers: [],
      additionalDirectories: ["/research", "/notes"],
    });
    expect(await openedSession({})).toEqual({
      cwd: "/workspace",
      mcpServers: [],
    });
  });

  it("ignores a persisted ACP session marked non-resumable", async () => {
    const resumeSession = vi.fn(async () => ({}));
    const loadSession = vi.fn(async () => ({}));
    const newSession = vi.fn(async () => ({ sessionId: "replacement" }));
    const connection = createAcpConnection({
      initialize: async () => ({
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
      }),
      newSession,
      loadSession,
      resumeSession,
    });
    const session = new AcpAgentAdapter(
      {
        args: ["agent", "stdio"],
        command: "grok",
        descriptor,
      },
      async () => connection,
    ).createSession(
      {
        session: {
          id: "non-resumable-session",
          workspaceId: "workspace-1",
          title: "Non-resumable",
          agentType: "acp:grok-build",
          status: "idle",
          writeMode: "native-write",
          sessionModeId: null,
          createdAt: "2026-07-24T00:00:00.000Z",
          updatedAt: "2026-07-24T00:00:00.000Z",
          lastMessageAt: null,
        },
        workspaceRootPath: "/workspace",
        providerSession: {
          sessionId: "non-resumable-session",
          providerSessionId: "stale-session",
          providerStateJson: "{}",
          providerVersion: null,
          resumable: false,
          updatedAt: "2026-07-24T00:00:00.000Z",
        },
      },
      () => undefined,
    );

    await session.sendMessage({ content: "Start", history: [] });

    expect(resumeSession).not.toHaveBeenCalled();
    expect(loadSession).not.toHaveBeenCalled();
    expect(newSession).toHaveBeenCalledOnce();
  });

  it("retries ACP initialization after a failed startup", async () => {
    const initialize = vi
      .fn()
      .mockRejectedValueOnce(new Error("temporary startup failure"))
      .mockResolvedValueOnce({
        protocolVersion: 1,
        agentCapabilities: {},
      });
    const connection = createAcpConnection({ initialize });
    const connectionFactory = vi.fn(async () => connection);
    const session = new AcpAgentAdapter(
      {
        args: ["agent", "stdio"],
        command: "grok",
        descriptor,
      },
      connectionFactory,
    ).createSession(
      {
        session: {
          id: "retry-session",
          workspaceId: "workspace-1",
          title: "Retry",
          agentType: "acp:grok-build",
          status: "idle",
          writeMode: "native-write",
          sessionModeId: null,
          createdAt: "2026-07-24T00:00:00.000Z",
          updatedAt: "2026-07-24T00:00:00.000Z",
          lastMessageAt: null,
        },
        workspaceRootPath: "/workspace",
      },
      () => undefined,
    );

    // biome-ignore lint/plugin: the test injects this error; the message is its identity
    await expect(
      session.sendMessage({ content: "First attempt", history: [] }),
    ).rejects.toThrow("temporary startup failure");
    await session.sendMessage({ content: "Retry", history: [] });

    expect(connectionFactory).toHaveBeenCalledTimes(2);
    expect(initialize).toHaveBeenCalledTimes(2);
  });

  it("respawns the agent and resumes its session after the connection is lost", async () => {
    const closeHandlers: Array<() => void> = [];
    const resumeSession = vi.fn(async () => ({}));
    const newSession = vi.fn(async () => ({ sessionId: "live-session" }));
    const prompts: string[] = [];
    const connectionFactory = vi.fn<AcpConnectionFactory>(
      async ({ handlers }) => {
        const connectionIndex = closeHandlers.length;
        closeHandlers.push(() => handlers.onClose?.());
        return createAcpConnection({
          initialize: async () => ({
            protocolVersion: 1,
            agentCapabilities: { sessionCapabilities: { resume: {} } },
          }),
          newSession,
          resumeSession,
          prompt: async () => {
            prompts.push(`connection-${connectionIndex}`);
            return { stopReason: "end_turn" };
          },
        });
      },
    );
    const session = new AcpAgentAdapter(
      { args: ["agent", "stdio"], command: "grok", descriptor },
      connectionFactory,
    ).createSession(
      {
        session: {
          id: "reconnect-session",
          workspaceId: "workspace-1",
          title: "Reconnect",
          agentType: "acp:grok-build",
          status: "idle",
          writeMode: "native-write",
          sessionModeId: null,
          createdAt: "2026-07-24T00:00:00.000Z",
          updatedAt: "2026-07-24T00:00:00.000Z",
          lastMessageAt: null,
        },
        workspaceRootPath: "/workspace",
      },
      () => undefined,
    );

    await session.sendMessage({ content: "First", history: [] });
    closeHandlers[0]?.();
    await session.sendMessage({
      content: "After crash",
      history: createHistory("reconnect-session"),
    });

    expect(connectionFactory).toHaveBeenCalledTimes(2);
    expect(newSession).toHaveBeenCalledOnce();
    expect(resumeSession).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "live-session" }),
    );
    expect(prompts).toEqual(["connection-0", "connection-1"]);
  });

  it("turns an ACP auth-required failure into a sign-in instruction", async () => {
    const events: AgentEvent[] = [];
    const session = new AcpAgentAdapter(
      { args: ["agent", "stdio"], command: "grok", descriptor },
      async () =>
        createAcpConnection({
          prompt: async () => {
            throw RequestError.authRequired();
          },
        }),
    ).createSession(
      {
        session: {
          id: "auth-session",
          workspaceId: "workspace-1",
          title: "Auth",
          agentType: "acp:grok-build",
          status: "idle",
          writeMode: "native-write",
          sessionModeId: null,
          createdAt: "2026-07-24T00:00:00.000Z",
          updatedAt: "2026-07-24T00:00:00.000Z",
          lastMessageAt: null,
        },
        workspaceRootPath: "/workspace",
      },
      (event) => events.push(event),
    );

    await expect(
      session.sendMessage({ content: "Hi", history: [] }),
    ).rejects.toMatchObject({ reason: "agent.signInRequired" });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "error",
        message: expect.stringContaining("Sign in from the model menu"),
      }),
    );
  });

  it("pushes the permission mode as an ext notification, once per change", async () => {
    const extNotification = vi.fn(async () => {});
    const connectionFactory: AcpConnectionFactory = vi.fn(
      async () =>
        ({
          initialize: async () => ({ protocolVersion: 1 }),
          authenticate: async () => ({}),
          logout: async () => ({}),
          newSession: async () => ({ sessionId: "grok-session-1" }),
          loadSession: async () => ({}),
          resumeSession: async () => ({}),
          forkSession: async () => ({ sessionId: "forked-session" }),
          setSessionMode: async () => ({}),
          setSessionModel: async () => ({}),
          extNotification,
          setSessionConfigOption: async () => ({ configOptions: [] }),
          prompt: async () => ({ stopReason: "end_turn" as const }),
          cancel: async () => undefined,
          close: () => Promise.resolve(),
        }) as unknown as AcpConnection,
    );
    const adapter = new AcpAgentAdapter(
      {
        args: [],
        command: "grok",
        descriptor,
        permissionModeNotification: {
          method: "x.ai/yolo_mode_changed",
          buildParams: (mode) =>
            mode === "grok-always-approve"
              ? { permission_mode: "always-approve", yolo_mode: true }
              : { permission_mode: "ask", yolo_mode: false, auto_mode: false },
        },
      },
      connectionFactory,
    );
    const sessionId = "app-session-2";
    const session = adapter.createSession(
      {
        session: {
          id: sessionId,
          workspaceId: "workspace-1",
          title: "Test",
          agentType: "acp:grok-build",
          status: "idle",
          writeMode: "native-write",
          sessionModeId: null,
          permissionMode: "grok-ask",
          createdAt: "2026-07-24T00:00:00.000Z",
          updatedAt: "2026-07-24T00:00:00.000Z",
          lastMessageAt: null,
        },
        workspaceRootPath: "/workspace",
      },
      () => {},
    );

    await session.sendMessage({ content: "one", attachments: [], history: [] });
    await session.sendMessage({
      content: "two",
      attachments: [],
      history: [],
      permissionMode: "grok-ask",
    });
    await session.sendMessage({
      content: "three",
      attachments: [],
      history: [],
      permissionMode: "grok-always-approve",
    });

    expect(extNotification).toHaveBeenCalledTimes(2);
    expect(extNotification).toHaveBeenNthCalledWith(
      1,
      "x.ai/yolo_mode_changed",
      {
        permission_mode: "ask",
        yolo_mode: false,
        auto_mode: false,
      },
    );
    expect(extNotification).toHaveBeenNthCalledWith(
      2,
      "x.ai/yolo_mode_changed",
      {
        permission_mode: "always-approve",
        yolo_mode: true,
      },
    );
  });

  it("maps the chosen Cocurdex permission option to the ACP option", async () => {
    let handlers: Parameters<AcpConnectionFactory>[0]["handlers"] | undefined;
    const connectionFactory: AcpConnectionFactory = vi.fn(async (options) => {
      handlers = options.handlers;
      return {
        initialize: async () => ({ protocolVersion: 1 }),
        authenticate: async () => ({}),
        logout: async () => ({}),
        newSession: async () => ({ sessionId: "unused" }),
        loadSession: async () => ({}),
        resumeSession: async () => ({}),
        forkSession: async () => ({ sessionId: "forked-session" }),
        setSessionMode: async () => ({}),
        setSessionModel: async () => ({}),
        extNotification: async () => {},
        extRequest: async () => ({}),
        setSessionConfigOption: async () => ({ configOptions: [] }),
        prompt: async (): Promise<PromptResponse> => ({
          stopReason: "end_turn",
        }),
        cancel: async () => undefined,
        close: () => Promise.resolve(),
      };
    });
    const adapter = new AcpAgentAdapter(
      {
        args: ["agent", "stdio"],
        command: "grok",
        descriptor,
      },
      connectionFactory,
    );
    const requestPermission = vi.fn(async () => ({
      decision: "allow_always" as const,
      optionId: "always",
    }));
    adapter.createSession(
      {
        session: {
          id: "app-session-1",
          workspaceId: "workspace-1",
          title: "Test",
          agentType: "acp:grok-build",
          status: "idle",
          writeMode: "native-write",
          sessionModeId: null,
          createdAt: "2026-07-24T00:00:00.000Z",
          updatedAt: "2026-07-24T00:00:00.000Z",
          lastMessageAt: null,
        },
        workspaceRootPath: "/workspace",
        requestPermission,
      },
      () => undefined,
    );

    await vi.waitFor(() => expect(handlers).toBeDefined());
    const request: RequestPermissionRequest = {
      sessionId: "unused",
      toolCall: {
        toolCallId: "tool-1",
        title: "Run tests",
        kind: "execute",
      },
      options: [
        {
          optionId: "once",
          name: "Allow once",
          kind: "allow_once",
        },
        {
          optionId: "always",
          name: "Always allow",
          kind: "allow_always",
        },
        {
          optionId: "reject",
          name: "Reject",
          kind: "reject_once",
        },
      ],
    };

    await expect(handlers?.requestPermission(request)).resolves.toEqual({
      outcome: {
        outcome: "selected",
        optionId: "always",
      },
    });
    expect(requestPermission).toHaveBeenCalledWith(
      expect.objectContaining({
        options: [
          expect.objectContaining({
            id: "once",
            label: "Allow once",
            labelSource: "provider",
          }),
          expect.objectContaining({
            id: "always",
            label: "Always allow",
            labelSource: "provider",
          }),
          expect.objectContaining({
            id: "reject",
            label: "Reject",
            labelSource: "provider",
          }),
        ],
      }),
    );
  });

  it("fills a sparse permission prompt from the tool call it follows", async () => {
    let handlers: Parameters<AcpConnectionFactory>[0]["handlers"] | undefined;
    const connectionFactory: AcpConnectionFactory = vi.fn(async (options) => {
      handlers = options.handlers;
      return createAcpConnection();
    });
    const adapter = new AcpAgentAdapter(
      {
        args: ["agent", "stdio"],
        command: "acp:devin",
        descriptor,
      },
      connectionFactory,
    );
    const requestPermission = vi.fn(async () => ({
      decision: "allow_once" as const,
      optionId: "once",
    }));
    adapter.createSession(
      {
        session: {
          id: "app-session-1",
          workspaceId: "workspace-1",
          title: "Test",
          agentType: "acp:grok-build",
          status: "idle",
          writeMode: "native-write",
          sessionModeId: null,
          createdAt: "2026-07-24T00:00:00.000Z",
          updatedAt: "2026-07-24T00:00:00.000Z",
          lastMessageAt: null,
        },
        workspaceRootPath: "/workspace",
        requestPermission,
      },
      () => undefined,
    );

    await vi.waitFor(() => expect(handlers).toBeDefined());
    await handlers?.onSessionUpdate({
      sessionId: "unused",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "call-1",
        title: "Ran echo",
        kind: "execute",
        rawInput: { command: "echo hi > /Users/richard/out.txt" },
        locations: [{ path: "/Users/richard/out.txt" }],
      },
    });

    await expect(
      handlers?.requestPermission({
        sessionId: "unused",
        toolCall: { toolCallId: "call-1" },
        options: [
          { optionId: "once", name: "Allow", kind: "allow_once" },
          { optionId: "reject", name: "Reject", kind: "reject_once" },
        ],
      }),
    ).resolves.toEqual({
      outcome: { outcome: "selected", optionId: "once" },
    });
    expect(requestPermission).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "execute",
        title: "Ran echo",
        rawInput: { command: "echo hi > /Users/richard/out.txt" },
        locations: [{ path: "/Users/richard/out.txt" }],
      }),
    );
  });

  it("rejects an edit in read-only mode when only the tool call knows the kind", async () => {
    let handlers: Parameters<AcpConnectionFactory>[0]["handlers"] | undefined;
    const connectionFactory: AcpConnectionFactory = vi.fn(async (options) => {
      handlers = options.handlers;
      return createAcpConnection();
    });
    const adapter = new AcpAgentAdapter(
      {
        args: ["agent", "stdio"],
        command: "acp:devin",
        descriptor,
      },
      connectionFactory,
    );
    const requestPermission = vi.fn(async () => ({
      decision: "allow_once" as const,
      optionId: "once",
    }));
    adapter.createSession(
      {
        session: {
          id: "app-session-1",
          workspaceId: "workspace-1",
          title: "Test",
          agentType: "acp:grok-build",
          status: "idle",
          writeMode: "read-only",
          sessionModeId: null,
          createdAt: "2026-07-24T00:00:00.000Z",
          updatedAt: "2026-07-24T00:00:00.000Z",
          lastMessageAt: null,
        },
        workspaceRootPath: "/workspace",
        requestPermission,
      },
      () => undefined,
    );

    await vi.waitFor(() => expect(handlers).toBeDefined());
    await handlers?.onSessionUpdate({
      sessionId: "unused",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "call-1",
        title: "Wrote /workspace/a.ts",
        kind: "edit",
      },
    });

    await expect(
      handlers?.requestPermission({
        sessionId: "unused",
        toolCall: { toolCallId: "call-1" },
        options: [
          { optionId: "once", name: "Allow", kind: "allow_once" },
          { optionId: "reject", name: "Reject", kind: "reject_once" },
        ],
      }),
    ).resolves.toEqual({
      outcome: { outcome: "selected", optionId: "reject" },
    });
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it("fails before sending when the saved ACP session cannot be loaded", async () => {
    const prompt = vi.fn(
      async (): Promise<PromptResponse> => ({ stopReason: "end_turn" }),
    );
    const connection: AcpConnection = {
      initialize: async () => ({
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
      }),
      authenticate: async () => ({}),
      logout: async () => ({}),
      newSession: vi.fn(async () => ({ sessionId: "replacement-session" })),
      loadSession: vi.fn(async () => {
        throw new Error("session not found");
      }),
      resumeSession: async () => ({}),
      forkSession: async () => ({ sessionId: "forked-session" }),
      setSessionMode: async () => ({}),
      setSessionModel: async () => ({}),
      extNotification: async () => {},
      extRequest: async () => ({}),
      setSessionConfigOption: async () => ({ configOptions: [] }),
      prompt,
      cancel: async () => undefined,
      close: () => Promise.resolve(),
    };
    const adapter = new AcpAgentAdapter(
      {
        args: ["agent", "stdio"],
        command: "grok",
        descriptor,
      },
      async () => connection,
    );
    const session = adapter.createSession(
      {
        session: {
          id: "app-session-1",
          workspaceId: "workspace-1",
          title: "Test",
          agentType: "acp:grok-build",
          status: "idle",
          writeMode: "native-write",
          sessionModeId: null,
          createdAt: "2026-07-24T00:00:00.000Z",
          updatedAt: "2026-07-24T00:00:00.000Z",
          lastMessageAt: null,
        },
        workspaceRootPath: "/workspace",
        providerSession: {
          sessionId: "app-session-1",
          providerSessionId: "missing-session",
          providerStateJson: "{}",
          providerVersion: null,
          resumable: true,
          updatedAt: "2026-07-24T00:00:00.000Z",
        },
      },
      () => undefined,
    );
    const history = [
      ...createHistory("app-session-1"),
      {
        id: "assistant-old",
        sessionId: "app-session-1",
        role: "assistant" as const,
        content: "Earlier answer",
        attachments: [],
        createdAt: "2026-07-24T00:00:01.000Z",
      },
      {
        id: "user-current",
        sessionId: "app-session-1",
        role: "user" as const,
        content: "Continue",
        attachments: [],
        createdAt: "2026-07-24T00:00:02.000Z",
      },
    ];

    await expect(
      session.sendMessage({
        content: "Continue",
        attachments: [],
        history,
      }),
    ).rejects.toMatchObject({ reason: "session.nativeRestoreFailed" });

    expect(connection.newSession).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
  });

  it("loads without replay and cancels the turn without closing the session", async () => {
    const connection: AcpConnection = {
      initialize: async () => ({
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
      }),
      authenticate: async () => ({}),
      logout: async () => ({}),
      newSession: vi.fn(async () => ({ sessionId: "unused-session" })),
      loadSession: vi.fn(async () => ({})),
      resumeSession: async () => ({}),
      forkSession: async () => ({ sessionId: "forked-session" }),
      setSessionMode: async () => ({}),
      setSessionModel: async () => ({}),
      extNotification: async () => {},
      extRequest: async () => ({}),
      setSessionConfigOption: async () => ({ configOptions: [] }),
      prompt: async (): Promise<PromptResponse> => ({
        stopReason: "end_turn",
      }),
      cancel: vi.fn(async () => undefined),
      close: vi.fn(() => Promise.resolve()),
    };
    const adapter = new AcpAgentAdapter(
      {
        args: ["agent", "stdio"],
        command: "grok",
        descriptor,
        loadSessionMeta: { noReplay: true },
      },
      async () => connection,
    );
    const session = adapter.createSession(
      {
        session: {
          id: "app-session-1",
          workspaceId: "workspace-1",
          title: "Test",
          agentType: "acp:grok-build",
          status: "idle",
          writeMode: "native-write",
          sessionModeId: null,
          createdAt: "2026-07-24T00:00:00.000Z",
          updatedAt: "2026-07-24T00:00:00.000Z",
          lastMessageAt: null,
        },
        workspaceRootPath: "/workspace",
        providerSession: {
          sessionId: "app-session-1",
          providerSessionId: "existing-session",
          providerStateJson: "{}",
          providerVersion: null,
          resumable: true,
          updatedAt: "2026-07-24T00:00:00.000Z",
        },
      },
      () => undefined,
    );

    await session.sendMessage({
      content: "Continue",
      attachments: [],
      history: createHistory("app-session-1"),
    });
    await session.stop();

    expect(connection.loadSession).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "existing-session",
        _meta: { noReplay: true },
      }),
    );
    expect(connection.newSession).not.toHaveBeenCalled();
    expect(connection.cancel).toHaveBeenCalledWith({
      sessionId: "existing-session",
      _meta: { cancelTrigger: "client_stop" },
    });
    expect(connection.close).not.toHaveBeenCalled();
  });

  it("routes extension-linked child updates into the child session", async () => {
    const events: AgentEvent[] = [];
    let handlers: Parameters<AcpConnectionFactory>[0]["handlers"] | undefined;
    const loadSession = vi.fn(async (request) => {
      if (request.sessionId === "provider-child") {
        await handlers?.onSessionUpdate({
          sessionId: "provider-child",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Child output" },
          },
        });
        handlers?.onExtNotification?.("vendor/subagents", {
          sessionId: "provider-child",
          update: {
            sessionUpdate: "turn_completed",
            stop_reason: "end_turn",
            elapsed_ms: 100,
          },
        });
      }
      return {};
    });
    const connection = createAcpConnection({
      newSession: async () => ({ sessionId: "provider-parent" }),
      prompt: async () => {
        await handlers?.onSessionUpdate({
          sessionId: "provider-parent",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "spawn-1",
            title: "Subagent",
            rawInput: { description: "Review", subagent_type: "reviewer" },
          },
        });
        handlers?.onExtNotification?.("vendor/subagents", {
          childSessionId: "provider-child",
        });
        await Promise.resolve();
        await Promise.resolve();
        handlers?.onExtNotification?.("vendor/subagents", {
          childSessionId: "provider-child",
          status: "completed",
        });
        handlers?.onExtNotification?.("vendor/subagents", {
          childSessionId: "provider-child",
          status: "completed",
        });
        return { stopReason: "end_turn" };
      },
    });
    const replayConnection = createAcpConnection({ loadSession });
    let connectionCount = 0;
    const adapter = new AcpAgentAdapter(
      {
        args: ["agent", "stdio"],
        command: "grok",
        descriptor,
        subagentProtocol: {
          notificationMethods: ["vendor/subagents"],
          replayLinkedSession: true,
          inspect(toolCall) {
            if (toolCall.title !== "Subagent") {
              return null;
            }
            return {
              kind: "spawn",
              providerSessionId: null,
              type: "reviewer",
              description: "Review",
            };
          },
          inspectNotification(_method, params) {
            const notification = params as {
              childSessionId: string;
              status?: string;
              update?: unknown;
            };
            if (notification.update) {
              return null;
            }
            const providerSessionId = notification.childSessionId;
            if (notification.status === "completed") {
              return {
                kind: "settlement",
                results: [{ providerSessionId, status: "completed" }],
              };
            }
            return {
              providerSessionId,
              type: "reviewer",
              description: "Review",
            };
          },
          readTurnCompletion(_method, params) {
            const notification = params as {
              sessionId?: string;
              update?: {
                sessionUpdate?: string;
                stop_reason?: string;
                elapsed_ms?: number;
              };
            };
            if (
              !notification.sessionId ||
              notification.update?.sessionUpdate !== "turn_completed"
            ) {
              return null;
            }
            return {
              providerSessionId: notification.sessionId,
              stopReason: "end_turn",
              durationMs: notification.update.elapsed_ms ?? 0,
            };
          },
        },
      },
      async (options) => {
        handlers = options.handlers;
        expect(options.extNotificationMethods).toContain("vendor/subagents");
        connectionCount += 1;
        return connectionCount === 1 ? connection : replayConnection;
      },
    );
    const session = adapter.createSession(
      {
        session: {
          id: "app-parent",
          workspaceId: "workspace-1",
          title: "Test",
          agentType: "acp:grok-build",
          status: "idle",
          writeMode: "native-write",
          sessionModeId: null,
          createdAt: "2026-07-24T00:00:00.000Z",
          updatedAt: "2026-07-24T00:00:00.000Z",
          lastMessageAt: null,
        },
        workspaceRootPath: "/workspace",
      },
      (event) => events.push(event),
    );

    await session.sendMessage({ content: "Start", history: [] });
    await vi.waitFor(() => expect(loadSession).toHaveBeenCalledOnce());
    expect(loadSession).toHaveBeenLastCalledWith({
      sessionId: "provider-child",
      cwd: "/workspace",
      mcpServers: [],
    });

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "message.delta",
        sessionId: "acp-subagent:app-parent:spawn-1",
        delta: "Child output",
      }),
    );
    expect(events).not.toContainEqual(
      expect.objectContaining({
        type: "message.delta",
        sessionId: "app-parent",
        delta: "Child output",
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "message.completed",
        sessionId: "acp-subagent:app-parent:spawn-1",
        message: expect.objectContaining({ content: "Child output" }),
      }),
    );
    expect(
      events.filter(
        (event) =>
          event.type === "message.delta" &&
          event.sessionId === "acp-subagent:app-parent:spawn-1",
      ),
    ).toHaveLength(1);
  });

  it("applies the thinking level through an effort session config option", async () => {
    const setSessionConfigOption = vi.fn(async () => ({ configOptions: [] }));
    const setSessionModel = vi.fn(async () => ({}));
    const connection = createAcpConnection({
      newSession: async () => ({
        sessionId: "devin-session-1",
        configOptions: [
          {
            id: "model",
            name: "Model",
            category: "model",
            type: "select" as const,
            currentValue: "swe-2-high",
            options: [
              { value: "swe-2-high", name: "SWE-2" },
              { value: "adaptive", name: "Adaptive" },
            ],
          },
          {
            id: "thought_level",
            name: "Thinking",
            category: "thought_level",
            type: "select" as const,
            currentValue: "high",
            options: [
              { value: "medium", name: "Medium" },
              { value: "high", name: "High" },
              { value: "max", name: "Max" },
            ],
          },
        ],
      }),
      setSessionConfigOption,
      setSessionModel,
    });
    const session = new AcpAgentAdapter(
      {
        args: ["acp"],
        command: "acp:devin",
        descriptor,
        modelProviderId: "acp:devin",
      },
      async () => connection,
    ).createSession(
      {
        session: {
          id: "devin-effort-session",
          workspaceId: "workspace-1",
          title: "Devin effort",
          agentType: "acp:devin",
          status: "idle",
          writeMode: "native-write",
          sessionModeId: null,
          createdAt: "2026-07-24T00:00:00.000Z",
          updatedAt: "2026-07-24T00:00:00.000Z",
          lastMessageAt: null,
        },
        workspaceRootPath: "/workspace",
      },
      () => {},
    );

    const providerSnapshot = {
      providerId: "acp:devin",
      providerName: "Devin",
      modelId: "swe-2-high",
      modelName: "SWE-2",
      api: "openai-responses" as const,
      baseUrl: "",
    };
    await session.sendMessage({
      content: "Build it",
      history: [],
      thinkingLevel: "max",
      providerSnapshot,
    });
    await session.sendMessage({
      content: "Keep going",
      history: [],
      thinkingLevel: "max",
      providerSnapshot,
    });

    expect(setSessionConfigOption).toHaveBeenCalledTimes(1);
    expect(setSessionConfigOption).toHaveBeenCalledWith({
      sessionId: "devin-session-1",
      configId: "thought_level",
      value: "max",
    });
    expect(setSessionModel).not.toHaveBeenCalled();
  });

  it("does not send an effort the session config option does not advertise", async () => {
    const setSessionConfigOption = vi.fn(async () => ({ configOptions: [] }));
    const connection = createAcpConnection({
      newSession: async () => ({
        sessionId: "devin-session-1",
        configOptions: [
          {
            id: "model",
            name: "Model",
            category: "model",
            type: "select" as const,
            currentValue: "swe-2-high",
            options: [{ value: "swe-2-high", name: "SWE-2" }],
          },
          {
            id: "thought_level",
            name: "Thinking",
            category: "thought_level",
            type: "select" as const,
            currentValue: "high",
            options: [
              { value: "medium", name: "Medium" },
              { value: "high", name: "High" },
            ],
          },
        ],
      }),
      setSessionConfigOption,
    });
    const session = new AcpAgentAdapter(
      {
        args: ["acp"],
        command: "acp:devin",
        descriptor,
        modelProviderId: "acp:devin",
      },
      async () => connection,
    ).createSession(
      {
        session: {
          id: "devin-effort-drop",
          workspaceId: "workspace-1",
          title: "Devin effort drop",
          agentType: "acp:devin",
          status: "idle",
          writeMode: "native-write",
          sessionModeId: null,
          createdAt: "2026-07-24T00:00:00.000Z",
          updatedAt: "2026-07-24T00:00:00.000Z",
          lastMessageAt: null,
        },
        workspaceRootPath: "/workspace",
      },
      () => {},
    );

    await session.sendMessage({
      content: "Build it",
      history: [],
      thinkingLevel: "max",
      providerSnapshot: {
        providerId: "acp:devin",
        providerName: "Devin",
        modelId: "swe-2-high",
        modelName: "SWE-2",
        api: "openai-responses",
        baseUrl: "",
      },
    });

    expect(setSessionConfigOption).not.toHaveBeenCalled();
  });

  it("applies the service tier through the speed option a model switch reveals", async () => {
    const modelOption = (currentValue: string) => ({
      id: "model",
      name: "Model",
      category: "model",
      type: "select" as const,
      currentValue,
      options: [
        { value: "swe-2-high", name: "SWE-2" },
        { value: "claude-opus-5-5-medium", name: "Claude Opus 5.5 Medium" },
      ],
    });
    const setSessionConfigOption = vi.fn(
      async (request: SetSessionConfigOptionRequest) => ({
        configOptions: [
          modelOption(
            request.configId === "model"
              ? String(request.value)
              : "claude-opus-5-5-medium",
          ),
          ...(request.value === "claude-opus-5-5-medium" ||
          request.configId === "speed"
            ? [
                {
                  id: "speed",
                  name: "Speed",
                  category: "model_config",
                  type: "select" as const,
                  currentValue:
                    request.configId === "speed"
                      ? String(request.value)
                      : "standard",
                  options: [
                    { value: "standard", name: "Standard" },
                    { value: "fast", name: "Fast" },
                  ],
                },
              ]
            : []),
        ],
      }),
    );
    const connection = createAcpConnection({
      newSession: async () => ({
        sessionId: "devin-session-1",
        configOptions: [modelOption("swe-2-high")],
      }),
      setSessionConfigOption,
    });
    const session = new AcpAgentAdapter(
      {
        args: ["acp"],
        command: "acp:devin",
        descriptor,
        modelProviderId: "acp:devin",
      },
      async () => connection,
    ).createSession(
      {
        session: {
          id: "devin-speed-session",
          workspaceId: "workspace-1",
          title: "Devin speed",
          agentType: "acp:devin",
          status: "idle",
          writeMode: "native-write",
          sessionModeId: null,
          createdAt: "2026-07-24T00:00:00.000Z",
          updatedAt: "2026-07-24T00:00:00.000Z",
          lastMessageAt: null,
        },
        workspaceRootPath: "/workspace",
      },
      () => {},
    );

    const providerSnapshot = {
      providerId: "acp:devin",
      providerName: "Devin",
      modelId: "claude-opus-5-5-medium",
      modelName: "Claude Opus 5.5 Medium",
      api: "openai-responses" as const,
      baseUrl: "",
      serviceTier: "fast",
    };
    await session.sendMessage({
      content: "Build it",
      history: [],
      providerSnapshot,
    });
    await session.sendMessage({
      content: "Keep going",
      history: [],
      providerSnapshot,
    });

    expect(setSessionConfigOption).toHaveBeenNthCalledWith(1, {
      sessionId: "devin-session-1",
      configId: "model",
      value: "claude-opus-5-5-medium",
    });
    expect(setSessionConfigOption).toHaveBeenNthCalledWith(2, {
      sessionId: "devin-session-1",
      configId: "speed",
      value: "fast",
    });
    expect(setSessionConfigOption).toHaveBeenCalledTimes(2);
  });

  it("restores the baseline speed when the tier selection is cleared", async () => {
    const modelOption = {
      id: "model",
      name: "Model",
      category: "model",
      type: "select" as const,
      currentValue: "claude-opus-5-5-medium",
      options: [
        { value: "claude-opus-5-5-medium", name: "Claude Opus 5.5 Medium" },
      ],
    };
    const speedOption = (currentValue: string) => ({
      id: "speed",
      name: "Speed",
      category: "model_config",
      type: "select" as const,
      currentValue,
      options: [
        { value: "standard", name: "Standard" },
        { value: "fast", name: "Fast" },
      ],
    });
    const setSessionConfigOption = vi.fn(
      async (request: SetSessionConfigOptionRequest) => ({
        configOptions: [modelOption, speedOption(String(request.value))],
      }),
    );
    const connection = createAcpConnection({
      newSession: async () => ({
        sessionId: "devin-session-1",
        configOptions: [modelOption, speedOption("fast")],
      }),
      setSessionConfigOption,
    });
    const session = new AcpAgentAdapter(
      {
        args: ["acp"],
        command: "acp:devin",
        descriptor,
        modelProviderId: "acp:devin",
      },
      async () => connection,
    ).createSession(
      {
        session: {
          id: "devin-speed-reset",
          workspaceId: "workspace-1",
          title: "Devin speed reset",
          agentType: "acp:devin",
          status: "idle",
          writeMode: "native-write",
          sessionModeId: null,
          createdAt: "2026-07-24T00:00:00.000Z",
          updatedAt: "2026-07-24T00:00:00.000Z",
          lastMessageAt: null,
        },
        workspaceRootPath: "/workspace",
      },
      () => {},
    );

    await session.sendMessage({
      content: "Build it",
      history: [],
      providerSnapshot: {
        providerId: "acp:devin",
        providerName: "Devin",
        modelId: "claude-opus-5-5-medium",
        modelName: "Claude Opus 5.5 Medium",
        api: "openai-responses",
        baseUrl: "",
        serviceTier: null,
      },
    });

    expect(setSessionConfigOption).toHaveBeenCalledWith({
      sessionId: "devin-session-1",
      configId: "speed",
      value: "standard",
    });
  });
});

describe("AcpAgentAdapter prompt steering", () => {
  function startSession(
    overrides: Partial<AcpConnection>,
    requestQuestion?: () => Promise<string | null>,
  ) {
    const events: AgentEvent[] = [];
    let handlers: Parameters<AcpConnectionFactory>[0]["handlers"] | undefined;
    const session = new AcpAgentAdapter(
      {
        args: ["acp"],
        command: "agy",
        descriptor,
        steersWithPrompt: () => true,
      },
      async (options) => {
        handlers = options.handlers;
        return createAcpConnection(overrides);
      },
    ).createSession(
      {
        session: {
          id: "session-1",
          workspaceId: "workspace-1",
          title: "Steering",
          agentType: "acp:antigravity-acp",
          status: "idle",
          writeMode: "native-write",
          sessionModeId: null,
          createdAt: "2027-01-01T00:00:00.000Z",
          updatedAt: "2027-01-01T00:00:00.000Z",
          lastMessageAt: null,
        },
        workspaceRootPath: "/tmp/repo",
        requestQuestion,
      },
      (event) => events.push(event),
    );
    return { events, session, getHandlers: () => handlers };
  }

  it("keeps the turn open until the steering prompt returns", async () => {
    const replies: Array<(response: PromptResponse) => void> = [];
    const prompt = vi.fn(
      () =>
        new Promise<PromptResponse>((resolve) => {
          replies.push(resolve);
        }),
    );
    const { events, session } = startSession({ prompt });
    const turn = session.sendMessage({ content: "Start", history: [] });
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    await session.sendMessage({
      content: "Also check the tests",
      history: [],
      delivery: "steer-active-run",
    });
    expect(prompt).toHaveBeenCalledTimes(2);

    replies[0]?.({ stopReason: "end_turn" });
    await new Promise((resolve) => setImmediate(resolve));
    expect(events.some((event) => event.type === "turn.completed")).toBe(false);

    replies[1]?.({ stopReason: "end_turn" });
    await turn;
    expect(
      events.filter((event) => event.type === "turn.completed"),
    ).toHaveLength(1);
  });

  it("refuses to steer past an open question without failing the turn", async () => {
    let answer: (value: string) => void = () => undefined;
    let finish: (response: PromptResponse) => void = () => undefined;
    const prompt = vi.fn(
      () =>
        new Promise<PromptResponse>((resolve) => {
          finish = resolve;
        }),
    );
    const { events, session, getHandlers } = startSession(
      { prompt },
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const turn = session.sendMessage({ content: "Start", history: [] });
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    const elicitation = getHandlers()?.requestElicitation?.({
      sessionId: "new-session",
      mode: "form",
      message: "Question",
      requestedSchema: {
        type: "object",
        properties: { name: { type: "string" } },
      },
    });

    await expect(
      session.sendMessage({
        content: "Hurry",
        history: [],
        delivery: "steer-active-run",
      }),
    ).rejects.toBeInstanceOf(AgentSteeringUnavailableError);
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(events.some((event) => event.type === "error")).toBe(false);

    answer("Ada");
    await expect(elicitation).resolves.toEqual({
      action: "accept",
      content: { name: "Ada" },
    });
    finish({ stopReason: "end_turn" });
    await turn;
  });
});
