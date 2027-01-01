import type {
  InitializeResponse,
  PromptResponse,
} from "@agentclientprotocol/sdk/unstable";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import type {
  AcpConnection,
  AcpConnectionFactory,
} from "@windilo/agent-adapters/internal/acp/acp-connection";
import { createGrokBuildAdapter } from "@windilo/agent-adapters/internal/grok-build/grok-build-adapter";
import { AgentSteeringUnavailableError } from "@windilo/agent-core";
import type { AgentEvent, SessionRecord } from "@windilo/shared";
import { describe, expect, it, vi } from "vitest";

const TEST_GROK_LAUNCH = { command: "grok", args: ["agent", "stdio"] };

function createSessionRecord(): SessionRecord {
  return {
    id: "app-session-1",
    workspaceId: "workspace-1",
    title: "Grok steering",
    agentType: "acp:grok-build",
    status: "idle",
    writeMode: "native-write",
    sessionModeId: null,
    createdAt: "2026-08-02T00:00:00.000Z",
    updatedAt: "2026-08-02T00:00:00.000Z",
    lastMessageAt: null,
  };
}

describe("GrokBuildAdapter signed out", () => {
  function createSignedOutConnection() {
    return {
      initialize: vi.fn(async () => ({
        protocolVersion: 1,
        agentCapabilities: {},
        authMethods: [{ id: "grok.com", name: "Grok" }],
      })),
      authenticate: vi.fn(async () => ({})),
      newSession: vi.fn(async () => ({ sessionId: "grok-session-1" })),
      close: vi.fn(),
    } as unknown as AcpConnection;
  }

  it("asks for sign-in on send instead of opening the browser", async () => {
    const connection = createSignedOutConnection();
    const session = createGrokBuildAdapter(
      TEST_GROK_LAUNCH,
      async () => connection,
    ).createSession(
      { session: createSessionRecord(), workspaceRootPath: "/workspace" },
      vi.fn(),
    );

    await expect(
      session.sendMessage({ content: "Hi", attachments: [], history: [] }),
    ).rejects.toMatchObject({ reason: "agent.signInRequired" });
    expect(connection.authenticate).not.toHaveBeenCalled();
    expect(connection.newSession).not.toHaveBeenCalled();
  });

  it("does not open the browser while discovering session modes", async () => {
    const connection = createSignedOutConnection();
    const adapter = createGrokBuildAdapter(
      TEST_GROK_LAUNCH,
      async () => connection,
    );

    await expect(
      adapter.discoverSessionModes?.({ executablePath: "grok" }),
    ).rejects.toMatchObject({ reason: "agent.signInRequired" });
    expect(connection.authenticate).not.toHaveBeenCalled();
    expect(connection.close).toHaveBeenCalledOnce();
  });
});

describe("GrokBuildAdapter steering", () => {
  it("injects a follow-up and reports unsupported Grok versions", async () => {
    const extRequest = vi.fn(async () => ({ status: "queued" }));
    const prompt = vi.fn(
      async (): Promise<PromptResponse> => ({ stopReason: "end_turn" }),
    );
    const connection = {
      initialize: vi.fn(
        async (): Promise<InitializeResponse> => ({
          protocolVersion: 1,
          agentCapabilities: {},
        }),
      ),
      authenticate: vi.fn(async () => ({})),
      logout: vi.fn(async () => ({})),
      newSession: vi.fn(async () => ({ sessionId: "grok-session-1" })),
      loadSession: vi.fn(async () => ({})),
      resumeSession: vi.fn(async () => ({})),
      forkSession: vi.fn(async () => ({ sessionId: "forked-session" })),
      setSessionMode: vi.fn(async () => ({})),
      setSessionConfigOption: vi.fn(async () => ({ configOptions: [] })),
      setSessionModel: vi.fn(async () => ({})),
      extNotification: vi.fn(async () => undefined),
      extRequest,
      prompt,
      cancel: vi.fn(async () => undefined),
      close: vi.fn(),
    } satisfies AcpConnection;
    const adapter = createGrokBuildAdapter(
      TEST_GROK_LAUNCH,
      async () => connection,
    );
    const session = adapter.createSession(
      {
        session: createSessionRecord(),
        workspaceRootPath: "/workspace",
      },
      vi.fn(),
    );

    const accepted = await session.sendMessage({
      messageId: "message-1",
      content: "Change course",
      attachments: [],
      history: [],
      delivery: "steer-active-run",
    });

    expect(adapter.getDescriptor().capabilities.supportsSteering).toBe(true);
    expect(extRequest).toHaveBeenCalledWith("x.ai/interject", {
      sessionId: "grok-session-1",
      text: "Change course",
      interjectionId: "message-1",
      content: [{ type: "text", text: "Change course" }],
    });
    expect(prompt).not.toHaveBeenCalled();
    expect(accepted).toMatchObject({
      id: "message-1",
      sessionId: "app-session-1",
      role: "user",
      content: "Change course",
    });

    extRequest.mockRejectedValueOnce(
      RequestError.methodNotFound("_x.ai/interject"),
    );
    await expect(
      session.sendMessage({
        messageId: "message-2",
        content: "Try again",
        attachments: [],
        history: [],
        delivery: "steer-active-run",
      }),
    ).rejects.toBeInstanceOf(AgentSteeringUnavailableError);
  });

  it("publishes the current Grok weekly credit usage", async () => {
    const events: AgentEvent[] = [];
    const connection = {
      initialize: vi.fn(
        async (): Promise<InitializeResponse> => ({
          protocolVersion: 1,
          agentCapabilities: {},
        }),
      ),
      authenticate: vi.fn(async () => ({})),
      logout: vi.fn(async () => ({})),
      newSession: vi.fn(async () => ({ sessionId: "grok-session-1" })),
      loadSession: vi.fn(async () => ({})),
      resumeSession: vi.fn(async () => ({})),
      forkSession: vi.fn(async () => ({ sessionId: "forked-session" })),
      setSessionMode: vi.fn(async () => ({})),
      setSessionConfigOption: vi.fn(async () => ({ configOptions: [] })),
      setSessionModel: vi.fn(async () => ({})),
      extNotification: vi.fn(async () => undefined),
      extRequest: vi.fn(async () => ({
        config: {
          creditUsagePercent: 65,
          currentPeriod: {
            type: "USAGE_PERIOD_TYPE_WEEKLY",
            end: "2026-08-10T00:00:00Z",
          },
        },
      })),
      prompt: vi.fn(
        async (): Promise<PromptResponse> => ({ stopReason: "end_turn" }),
      ),
      cancel: vi.fn(async () => undefined),
      close: vi.fn(),
    } satisfies AcpConnection;
    const session = createGrokBuildAdapter(
      TEST_GROK_LAUNCH,
      async () => connection,
    ).createSession(
      {
        session: createSessionRecord(),
        workspaceRootPath: "/workspace",
      },
      (event) => events.push(event),
    );

    await session.sendMessage({ content: "Start", history: [] });
    await vi.waitFor(() =>
      expect(events.some((event) => event.type === "rate_limits.updated")).toBe(
        true,
      ),
    );

    expect(connection.extRequest).toHaveBeenCalledWith("x.ai/models/list", {});
    expect(connection.extRequest).toHaveBeenCalledWith("x.ai/billing", {});
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "rate_limits.updated",
        rateLimits: expect.objectContaining({
          windows: [
            expect.objectContaining({ kind: "weekly", usedPercent: 65 }),
          ],
        }),
      }),
    );
  });

  it("waits for the remote model catalog before opening a session", async () => {
    const order: string[] = [];
    const connection = {
      initialize: vi.fn(async (): Promise<InitializeResponse> => {
        order.push("initialize");
        return { protocolVersion: 1, agentCapabilities: {} };
      }),
      authenticate: vi.fn(async () => ({})),
      logout: vi.fn(async () => ({})),
      newSession: vi.fn(async () => {
        order.push("newSession");
        return { sessionId: "grok-session-1" };
      }),
      loadSession: vi.fn(async () => ({})),
      resumeSession: vi.fn(async () => ({})),
      forkSession: vi.fn(async () => ({ sessionId: "forked-session" })),
      setSessionMode: vi.fn(async () => ({})),
      setSessionConfigOption: vi.fn(async () => ({ configOptions: [] })),
      setSessionModel: vi.fn(async () => ({})),
      extNotification: vi.fn(async () => undefined),
      extRequest: vi.fn(async (method: string) => {
        order.push(method);
        return {};
      }),
      prompt: vi.fn(
        async (): Promise<PromptResponse> => ({ stopReason: "end_turn" }),
      ),
      cancel: vi.fn(async () => undefined),
      close: vi.fn(),
    } satisfies AcpConnection;
    const session = createGrokBuildAdapter(
      TEST_GROK_LAUNCH,
      async () => connection,
    ).createSession(
      {
        session: createSessionRecord(),
        workspaceRootPath: "/workspace",
      },
      vi.fn(),
    );

    await session.sendMessage({ content: "Start", history: [] });

    expect(order.indexOf("x.ai/models/list")).toBeGreaterThan(
      order.indexOf("initialize"),
    );
    expect(order.indexOf("newSession")).toBeGreaterThan(
      order.indexOf("x.ai/models/list"),
    );
  });

  it("publishes the session MCP catalog after the Grok process is up", async () => {
    const events: AgentEvent[] = [];
    const connection = {
      initialize: vi.fn(
        async (): Promise<InitializeResponse> => ({
          protocolVersion: 1,
          agentCapabilities: {},
        }),
      ),
      authenticate: vi.fn(async () => ({})),
      logout: vi.fn(async () => ({})),
      newSession: vi.fn(async () => ({ sessionId: "grok-session-1" })),
      loadSession: vi.fn(async () => ({})),
      resumeSession: vi.fn(async () => ({})),
      forkSession: vi.fn(async () => ({ sessionId: "forked-session" })),
      setSessionMode: vi.fn(async () => ({})),
      setSessionConfigOption: vi.fn(async () => ({ configOptions: [] })),
      setSessionModel: vi.fn(async () => ({})),
      extNotification: vi.fn(async () => undefined),
      extRequest: vi.fn(async (method: string) => {
        if (method === "x.ai/mcp/list") {
          return {
            result: {
              servers: [
                {
                  name: "context7",
                  session: { enabled: true, status: "ready" },
                },
              ],
            },
          };
        }
        return {};
      }),
      prompt: vi.fn(
        async (): Promise<PromptResponse> => ({ stopReason: "end_turn" }),
      ),
      cancel: vi.fn(async () => undefined),
      close: vi.fn(),
    } satisfies AcpConnection;
    const session = createGrokBuildAdapter(
      TEST_GROK_LAUNCH,
      async () => connection,
    ).createSession(
      {
        session: createSessionRecord(),
        workspaceRootPath: "/workspace",
      },
      (event) => events.push(event),
    );

    await session.sendMessage({ content: "Start", history: [] });
    await vi.waitFor(() =>
      expect(
        events.some((event) => event.type === "provider.runtime.updated"),
      ).toBe(true),
    );

    expect(connection.extRequest).toHaveBeenCalledWith("x.ai/mcp/list", {
      cache: true,
      sessionId: "grok-session-1",
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "provider.runtime.updated",
        runtime: expect.objectContaining({
          providerId: "acp:grok-build",
          mcpServers: [{ name: "context7", status: "connected" }],
        }),
      }),
    );
  });

  it("re-reads the MCP catalog when Grok pushes a server status change", async () => {
    const events: AgentEvent[] = [];
    let mcpListCalls = 0;
    let notifyExt: ((method: string) => void) | undefined;
    let endTurn: (() => void) | undefined;
    const connection = {
      initialize: vi.fn(
        async (): Promise<InitializeResponse> => ({
          protocolVersion: 1,
          agentCapabilities: {},
        }),
      ),
      authenticate: vi.fn(async () => ({})),
      logout: vi.fn(async () => ({})),
      newSession: vi.fn(async () => ({ sessionId: "grok-session-1" })),
      loadSession: vi.fn(async () => ({})),
      resumeSession: vi.fn(async () => ({})),
      forkSession: vi.fn(async () => ({ sessionId: "forked-session" })),
      setSessionMode: vi.fn(async () => ({})),
      setSessionConfigOption: vi.fn(async () => ({ configOptions: [] })),
      setSessionModel: vi.fn(async () => ({})),
      extNotification: vi.fn(async () => undefined),
      extRequest: vi.fn(async (method: string) => {
        if (method === "x.ai/mcp/list") {
          mcpListCalls += 1;
          return {
            result: {
              servers: [
                {
                  name: "context7",
                  session: {
                    enabled: true,
                    status: mcpListCalls > 1 ? "ready" : "initializing",
                  },
                },
              ],
            },
          };
        }
        return {};
      }),
      prompt: vi.fn(
        (): Promise<PromptResponse> =>
          new Promise((resolve) => {
            endTurn = () => resolve({ stopReason: "end_turn" });
          }),
      ),
      cancel: vi.fn(async () => undefined),
      close: vi.fn(),
    } satisfies AcpConnection;
    const session = createGrokBuildAdapter(
      TEST_GROK_LAUNCH,
      async (options) => {
        expect(options.extNotificationMethods).toContain(
          "x.ai/mcp/server_status",
        );
        expect(options.extNotificationMethods).toContain("x.ai/session/update");
        expect(options.extNotificationMethods).toContain(
          "x.ai/session_notification",
        );
        notifyExt = (method) =>
          options.handlers.onExtNotification?.(method, undefined);
        return connection;
      },
    ).createSession(
      {
        session: createSessionRecord(),
        workspaceRootPath: "/workspace",
      },
      (event) => events.push(event),
    );

    const turn = session.sendMessage({ content: "Start", history: [] });
    await vi.waitFor(() => expect(mcpListCalls).toBe(1));
    notifyExt?.("x.ai/mcp/server_status");
    await vi.waitFor(() =>
      expect(
        events.filter((event) => event.type === "provider.runtime.updated"),
      ).toHaveLength(2),
    );
    endTurn?.();
    await turn;

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "provider.runtime.updated",
        runtime: expect.objectContaining({
          mcpServers: [{ name: "context7", status: "connected" }],
        }),
      }),
    );
  });
});

describe("GrokBuildAdapter subagents", () => {
  it("idles a background child after x.ai/session_notification subagent_finished", async () => {
    const events: AgentEvent[] = [];
    let handlers: Parameters<AcpConnectionFactory>[0]["handlers"] | undefined;
    const connection = {
      initialize: vi.fn(
        async (): Promise<InitializeResponse> => ({
          protocolVersion: 1,
          agentCapabilities: {},
        }),
      ),
      authenticate: vi.fn(async () => ({})),
      logout: vi.fn(async () => ({})),
      newSession: vi.fn(async () => ({ sessionId: "provider-parent" })),
      loadSession: vi.fn(async () => ({})),
      resumeSession: vi.fn(async () => ({})),
      forkSession: vi.fn(async () => ({ sessionId: "forked-session" })),
      setSessionMode: vi.fn(async () => ({})),
      setSessionConfigOption: vi.fn(async () => ({ configOptions: [] })),
      setSessionModel: vi.fn(async () => ({})),
      extNotification: vi.fn(async () => undefined),
      extRequest: vi.fn(async () => ({})),
      prompt: vi.fn(async (): Promise<PromptResponse> => {
        await handlers?.onSessionUpdate({
          sessionId: "provider-parent",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "spawn-1",
            title: "spawn_subagent",
            status: "in_progress",
            rawInput: {
              description: "Explore Codex review",
              subagent_type: "explore",
            },
          },
        });
        handlers?.onExtNotification?.("x.ai/session_notification", {
          sessionId: "provider-parent",
          update: {
            sessionUpdate: "subagent_spawned",
            subagent_id: "child-1",
            child_session_id: "child-1",
            subagent_type: "explore",
            description: "Explore Codex review",
          },
        });
        await handlers?.onSessionUpdate({
          sessionId: "provider-parent",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "spawn-1",
            status: "completed",
            rawOutput: {
              type: "Text",
              text: "Subagent started in background.\nsubagent_id: child-1",
            },
          },
        });
        handlers?.onExtNotification?.("x.ai/session_notification", {
          sessionId: "provider-parent",
          update: {
            sessionUpdate: "subagent_finished",
            subagent_id: "child-1",
            child_session_id: "child-1",
            status: "completed",
          },
        });
        return { stopReason: "end_turn" };
      }),
      cancel: vi.fn(async () => undefined),
      close: vi.fn(),
    } satisfies AcpConnection;
    const session = createGrokBuildAdapter(
      TEST_GROK_LAUNCH,
      async (options) => {
        handlers = options.handlers;
        return connection;
      },
    ).createSession(
      {
        session: createSessionRecord(),
        workspaceRootPath: "/workspace",
      },
      (event) => events.push(event),
    );

    await session.sendMessage({ content: "Start", history: [] });

    const childUpserts = events.filter(
      (event) =>
        event.type === "session.upserted" &&
        event.session.sessionKind === "subagent",
    );
    expect(childUpserts.at(0)).toMatchObject({
      session: { status: "running", title: "Explore Codex review" },
    });
    expect(childUpserts.at(-1)).toMatchObject({
      session: { status: "idle" },
    });
  });
});

describe("GrokBuildAdapter plan approval", () => {
  it("answers the exit_plan_mode reverse-request with the user's decision", async () => {
    let factoryOptions: Parameters<AcpConnectionFactory>[0] | undefined;
    const connection = {
      initialize: vi.fn(
        async (): Promise<InitializeResponse> => ({
          protocolVersion: 1,
          agentCapabilities: {},
        }),
      ),
      authenticate: vi.fn(async () => ({})),
      logout: vi.fn(async () => ({})),
      newSession: vi.fn(async () => ({ sessionId: "grok-session-1" })),
      loadSession: vi.fn(async () => ({})),
      resumeSession: vi.fn(async () => ({})),
      forkSession: vi.fn(async () => ({ sessionId: "forked-session" })),
      setSessionMode: vi.fn(async () => ({})),
      setSessionConfigOption: vi.fn(async () => ({ configOptions: [] })),
      setSessionModel: vi.fn(async () => ({})),
      extNotification: vi.fn(async () => undefined),
      extRequest: vi.fn(async () => ({})),
      prompt: vi.fn(
        async (): Promise<PromptResponse> => ({ stopReason: "end_turn" }),
      ),
      cancel: vi.fn(async () => undefined),
      close: vi.fn(),
    } satisfies AcpConnection;
    const requestPlanApproval = vi.fn(async () => ({
      outcome: "cancelled" as const,
      feedback: "Split the migration",
    }));
    createGrokBuildAdapter(TEST_GROK_LAUNCH, async (options) => {
      factoryOptions = options;
      return connection;
    }).createSession(
      {
        session: createSessionRecord(),
        workspaceRootPath: "/workspace",
        requestPlanApproval,
      },
      vi.fn(),
    );
    await vi.waitFor(() => expect(factoryOptions).toBeDefined());

    expect(factoryOptions?.extRequestMethods).toEqual(["x.ai/exit_plan_mode"]);
    const response = await factoryOptions?.handlers.onExtRequest?.(
      "x.ai/exit_plan_mode",
      {
        sessionId: "grok-session-1",
        toolCallId: "tool-1",
        planContent: "Plan",
      },
    );

    expect(requestPlanApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "tool-1",
        sessionId: "app-session-1",
        planContent: "Plan",
        source: "file-backed",
      }),
    );
    expect(response).toEqual({
      outcome: "cancelled",
      feedback: "Split the migration",
    });
  });
});
