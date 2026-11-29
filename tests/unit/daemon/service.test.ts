import { homedir } from "node:os";
import path from "node:path";
import {
  AgentSteeringUnavailableError,
  createAgentRegistry,
} from "@cocurdex/agent-core";
import { CocurdexDaemonService } from "@cocurdex/daemon/internal/service";
import type {
  MessageAttachment,
  MessageRecord,
  SendSessionCommand,
  SessionRecord,
  WorkspaceRecord,
} from "@cocurdex/shared";
import { sessionConfiguration } from "@cocurdex/shared";
import { createTempDirs } from "@cocurdex/test-fixtures/temp-dirs";
import { afterEach, describe, expect, it, vi } from "vitest";

const tempDirs = createTempDirs();

function waitForDispatch<T>(assertion: () => T | Promise<T>) {
  return vi.waitFor(assertion, { timeout: 5_000 });
}

afterEach(async () => {
  await tempDirs.cleanup();
});

function createSession(): SessionRecord {
  return {
    id: "session-1",
    workspaceId: "workspace-1",
    title: "Queue test",
    agentType: "pi",
    status: "idle",
    writeMode: "read-only",
    sessionModeId: null,
    createdAt: "2026-08-02T00:00:00.000Z",
    updatedAt: "2026-08-02T00:00:00.000Z",
    lastMessageAt: null,
  };
}

function createWorkspace(): WorkspaceRecord {
  return {
    id: "workspace-1",
    name: "Queue test",
    rootPaths: ["/tmp/queue-test"],
    createdAt: "2026-08-02T00:00:00.000Z",
    updatedAt: "2026-08-02T00:00:00.000Z",
    lastOpenedAt: "2026-08-02T00:00:00.000Z",
    sortOrder: 1000,
  };
}

function createPayload(
  content: string,
  delivery: SendSessionCommand["delivery"],
): SendSessionCommand {
  return {
    sessionId: "session-1",
    messageId: crypto.randomUUID(),
    content,
    delivery,
  };
}

function createRuntimeMessage(content: string): MessageRecord {
  return {
    id: crypto.randomUUID(),
    sessionId: "session-1",
    role: "user",
    content,
    attachments: [],
    createdAt: new Date().toISOString(),
  };
}

async function createService(existingUserDataPath?: string) {
  const userDataPath =
    existingUserDataPath ?? (await tempDirs.create("cocurdex-queue-"));
  const service = new CocurdexDaemonService({
    runtimeFingerprint: "test",
    userDataPath,
  });
  const pi = createAgentRegistry()
    .list()
    .find((agent) => agent.id === "pi");
  if (!pi) throw new Error("Pi descriptor not found");
  vi.spyOn(service.agents, "listAgents").mockResolvedValue([
    { ...pi, availability: "available" },
  ]);
  await service.workspaces.saveWorkspace(createWorkspace());
  await service.saveSessionConfiguration(sessionConfiguration(createSession()));
  return service;
}

describe("CocurdexDaemonService workspace roots", () => {
  it("rejects the home directory as a workspace folder", async () => {
    const service = await createService();
    try {
      const home = homedir();
      const trailing = `${home}${path.sep}`;
      for (const rootPath of [home, trailing]) {
        await expect(
          service.workspaces.saveWorkspace({
            ...createWorkspace(),
            id: "workspace-home",
            rootPaths: [rootPath],
          }),
        ).rejects.toMatchObject({ reason: "workspace.unsafeRoot" });
      }
      await expect(
        service.workspaces.saveWorkspace({
          ...createWorkspace(),
          id: "workspace-root",
          rootPaths: [path.parse(home).root],
        }),
      ).rejects.toMatchObject({ reason: "workspace.unsafeRoot" });
    } finally {
      await service.shutdown();
    }
  });

  it("shares secondary folders but keeps primary folders unique", async () => {
    const service = await createService();
    try {
      const shared = createWorkspace().rootPaths[0];
      await expect(
        service.workspaces.saveWorkspace({
          ...createWorkspace(),
          id: "workspace-multi",
          rootPaths: ["/tmp/other-project", shared],
        }),
      ).resolves.toMatchObject({ id: "workspace-multi" });
      await expect(
        service.workspaces.saveWorkspace({
          ...createWorkspace(),
          id: "workspace-duplicate",
          rootPaths: [shared],
        }),
      ).rejects.toMatchObject({ reason: "workspace.primaryFolderTaken" });
    } finally {
      await service.shutdown();
    }
  });
});

describe("CocurdexDaemonService agent role avatars", () => {
  it("persists an avatar, keeps it on edits that omit it, and clears it on null", async () => {
    const userDataPath = await tempDirs.create("cocurdex-role-");
    const draft = {
      name: "Reviewer",
      agentId: "pi" as const,
      providerId: null,
      modelId: null,
      modelName: null,
      permissionMode: null,
      sessionModeId: null,
      reasoningEffort: null,
      serviceTier: null,
      fastMode: null,
      thinkingLevel: null,
      openCodeAgent: null,
      openCodeVariant: null,
    };
    const service = await createService(userDataPath);
    let roleId: string;
    try {
      const created = await service.saveAgentRole({
        ...draft,
        avatar: { kind: "emoji", emoji: "🦊", color: "teal" },
      });
      roleId = created.id;
      await service.saveAgentRole({ ...draft, id: roleId, name: "Renamed" });
    } finally {
      await service.shutdown();
    }

    const reopened = await createService(userDataPath);
    try {
      expect((await reopened.getAgentRole(roleId))?.avatar).toEqual({
        kind: "emoji",
        emoji: "🦊",
        color: "teal",
      });
      const cleared = await reopened.saveAgentRole({
        ...draft,
        id: roleId,
        avatar: null,
      });
      expect(cleared.avatar).toBeNull();
    } finally {
      await reopened.shutdown();
    }
  });

  it("refuses a name another role or assistant holds, but keeps saving a role whose name is unchanged", async () => {
    const service = await createService(
      await tempDirs.create("cocurdex-role-names-"),
    );
    const draft = {
      name: "Reviewer",
      agentId: "pi" as const,
      providerId: null,
      modelId: null,
      modelName: null,
      permissionMode: null,
      sessionModeId: null,
      reasoningEffort: null,
      serviceTier: null,
      fastMode: null,
      thinkingLevel: null,
      openCodeAgent: null,
      openCodeVariant: null,
    };
    try {
      const reviewer = await service.saveAgentRole(draft);
      const writer = await service.saveAgentRole({ ...draft, name: "Writer" });
      await service.personalAgents.create({
        role: { ...draft, name: "Coach" },
      });

      for (const name of [" reviewer ", "COACH"]) {
        await expect(
          service.saveAgentRole({ ...draft, name }),
        ).rejects.toMatchObject({ reason: "agentRole.nameTaken" });
        await expect(
          service.saveAgentRole({ ...draft, id: writer.id, name }),
        ).rejects.toMatchObject({ reason: "agentRole.nameTaken" });
      }
      expect(
        (await service.listAgentRoles()).map((role) => role.name).sort(),
      ).toEqual(["Reviewer", "Writer"]);

      await expect(
        service.saveAgentRole({ ...draft, id: reviewer.id, name: "REVIEWER" }),
      ).resolves.toMatchObject({ name: "REVIEWER" });

      await service.state.saveAgentRole({ ...reviewer, id: "older-duplicate" });
      await expect(
        service.saveAgentRole({
          ...draft,
          id: "older-duplicate",
          modelName: "Other model",
        }),
      ).resolves.toMatchObject({ modelName: "Other model" });
    } finally {
      await service.shutdown();
    }
  });
});

describe("CocurdexDaemonService follow-up queue", () => {
  it("bootstraps without reading message history or tool results", async () => {
    const service = await createService();
    try {
      const message = createRuntimeMessage("Persisted history");
      await service.state.saveUserMessage(message);
      const toolCall = {
        id: "historical-tool",
        sessionId: message.sessionId,
        title: "Historical result",
        status: "completed" as const,
        content: [],
        rawOutput: "Large historical output",
        locations: [],
        startedAt: message.createdAt,
        updatedAt: message.createdAt,
      };
      await service.state.persistAgentEvent({
        type: "tool.finished",
        sessionId: message.sessionId,
        toolCall,
      });
      const database = await service.state.getDatabase();
      const listMessages = vi.spyOn(database.messages, "list");
      const listToolCalls = vi.spyOn(database.toolCalls, "list");

      const bootstrap = await service.bootstrap();

      expect(bootstrap.queuedMessages).toEqual([]);
      expect(bootstrap).not.toHaveProperty("messages");
      expect(bootstrap).not.toHaveProperty("toolCalls");
      expect(listMessages).not.toHaveBeenCalled();
      expect(listToolCalls).not.toHaveBeenCalled();
      expect(
        await service.state.listMessagesBySessionId(message.sessionId),
      ).toEqual([{ ...message, seq: 1 }]);
      expect(
        await service.state.listToolCallsBySessionId(message.sessionId),
      ).toEqual([expect.objectContaining(toolCall)]);
    } finally {
      await service.shutdown();
    }
  });

  it("registers the session runtime before the first send returns", async () => {
    const service = await createService();
    let releaseHistory: (() => void) | undefined;
    const history = new Promise<MessageRecord[]>((resolve) => {
      releaseHistory = () => resolve([]);
    });
    vi.spyOn(service.state, "listMessagesBySessionId").mockReturnValueOnce(
      history,
    );
    const send = vi
      .spyOn(service.runtime, "sendSessionMessage")
      .mockResolvedValue(createRuntimeMessage("First turn"));

    await service.sendSessionMessage(
      createPayload("First turn", "start-new-run"),
    );

    expect(service.getActiveWork().agentTurns).toBe(1);
    expect(service.runtime.getAgentSession("session-1")).not.toBeNull();
    releaseHistory?.();
    await waitForDispatch(() => expect(send).toHaveBeenCalledOnce());
    await service.shutdown();
  });

  it("keeps unfinished steering active after the main turn settles", async () => {
    const service = await createService();
    let completeTurn!: () => void;
    let completeSteering!: () => void;
    const turn = new Promise<MessageRecord>((resolve) => {
      completeTurn = () => resolve(createRuntimeMessage("First turn"));
    });
    const steering = new Promise<MessageRecord>((resolve) => {
      completeSteering = () => resolve(createRuntimeMessage("Steering"));
    });
    const send = vi
      .spyOn(service.runtime, "sendSessionMessage")
      .mockReturnValueOnce(turn)
      .mockReturnValueOnce(steering);
    try {
      await service.sendSessionMessage(
        createPayload("First turn", "start-new-run"),
      );
      await waitForDispatch(() => expect(send).toHaveBeenCalledOnce());
      await service.sendSessionMessage(
        createPayload("Steering", "steer-active-run"),
      );
      await waitForDispatch(() => expect(send).toHaveBeenCalledTimes(2));
      completeTurn();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(service.getActiveWork().agentTurns).toBe(1);
      completeSteering();
      await waitForDispatch(() =>
        expect(service.getActiveWork().agentTurns).toBe(0),
      );
    } finally {
      completeTurn();
      completeSteering();
      await new Promise<void>((resolve) => setImmediate(resolve));
      await service.shutdown();
    }
  });

  it("falls back to the durable queue when native steering is rejected", async () => {
    const service = await createService();
    let completeActiveTurn: (() => void) | undefined;
    const activeTurn = new Promise<MessageRecord>((resolve) => {
      completeActiveTurn = () => resolve(createRuntimeMessage("First turn"));
    });
    const send = vi
      .spyOn(service.runtime, "sendSessionMessage")
      .mockImplementationOnce(() => activeTurn)
      .mockRejectedValueOnce(
        new AgentSteeringUnavailableError("Grok Build steering is unavailable"),
      )
      .mockResolvedValue(createRuntimeMessage("Queued after failed steer"));

    await service.sendSessionMessage(
      createPayload("First turn", "start-new-run"),
    );
    await waitForDispatch(() => expect(send).toHaveBeenCalledOnce());

    const steered = await service.sendSessionMessage(
      createPayload("Queue me if steering fails", "steer-active-run"),
    );
    await waitForDispatch(async () => {
      const state = await service.bootstrap();
      expect(state.queuedAgentInputs).toEqual([
        expect.objectContaining({ messageId: steered.id }),
      ]);
    });

    completeActiveTurn?.();
    await waitForDispatch(() => expect(send).toHaveBeenCalledTimes(3));
    expect(send.mock.calls[2]?.[0]).toMatchObject({
      messageId: steered.id,
      content: "Queue me if steering fails",
      delivery: "start-new-run",
    });
    await waitForDispatch(async () => {
      const state = await service.bootstrap();
      expect(state.queuedAgentInputs).toEqual([]);
    });

    await service.shutdown();
  });

  it("starts a queued follow-up only after the active turn completes", async () => {
    const service = await createService();
    let completeActiveTurn: (() => void) | undefined;
    const activeTurn = new Promise<MessageRecord>((resolve) => {
      completeActiveTurn = () => resolve(createRuntimeMessage("First turn"));
    });
    const send = vi
      .spyOn(service.runtime, "sendSessionMessage")
      .mockImplementationOnce(() => activeTurn)
      .mockResolvedValue(createRuntimeMessage("Queued follow-up"));

    await service.sendSessionMessage(
      createPayload("First turn", "start-new-run"),
    );
    await waitForDispatch(() => expect(send).toHaveBeenCalledOnce());

    await service.sendSessionMessage(
      createPayload("First queued follow-up", "queue-after-run"),
    );
    await service.sendSessionMessage(
      createPayload("Second queued follow-up", "queue-after-run"),
    );
    expect(send).toHaveBeenCalledOnce();
    expect(service.getActiveWork()).toMatchObject({
      agentTurns: 1,
      queuedInputs: 2,
    });

    completeActiveTurn?.();
    await waitForDispatch(() => expect(send).toHaveBeenCalledTimes(3));
    expect(send.mock.calls[1]?.[0]).toMatchObject({
      content: "First queued follow-up",
      delivery: "start-new-run",
    });
    expect(send.mock.calls[1]?.[1].history).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ content: "Second queued follow-up" }),
      ]),
    );
    expect(send.mock.calls[2]?.[0]).toMatchObject({
      content: "Second queued follow-up",
      delivery: "start-new-run",
    });

    await service.shutdown();
  });

  it("starts a new run for a peer steer that arrives after the turn ended", async () => {
    const service = await createService();
    const send = vi
      .spyOn(service.runtime, "sendSessionMessage")
      .mockResolvedValue(createRuntimeMessage("Reply"));

    await service.sendSessionMessage({
      ...createPayload("Wrap up", "steer-active-run"),
      origin: { kind: "peer", sessionId: "lead", sessionTitle: "Lead" },
    });

    await waitForDispatch(() => expect(send).toHaveBeenCalledOnce());
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      content: "Wrap up",
      delivery: "start-new-run",
    });

    await service.shutdown();
  });

  it.each([
    { force: false, kept: 1 },
    { force: true, kept: 0 },
  ])(
    "keeps a stopped teammate's queued follow-ups unless forced (force: $force)",
    async ({ force, kept }) => {
      const service = await createService();
      let finishActiveTurn: (() => void) | undefined;
      const activeTurn = new Promise<MessageRecord>((resolve) => {
        finishActiveTurn = () => resolve(createRuntimeMessage("Stopped"));
      });
      const send = vi
        .spyOn(service.runtime, "sendSessionMessage")
        .mockImplementationOnce(() => activeTurn);
      const now = "2026-08-02T00:00:00.000Z";
      await service.state.saveSession({
        ...createSession(),
        id: "lead-session",
      });
      await service.state.teams.saveTeam({
        id: "team-1",
        leadSessionId: "lead-session",
        workspaceId: createWorkspace().id,
        status: "active",
        roster: null,
        createdAt: now,
        updatedAt: now,
      });
      await service.state.teams.saveMember({
        teamId: "team-1",
        sessionId: "session-1",
        name: "researcher",
        agentRoleId: null,
        status: "running",
        createdAt: now,
        updatedAt: now,
      });

      await service.sendSessionMessage(
        createPayload("First turn", "start-new-run"),
      );
      await waitForDispatch(() => expect(send).toHaveBeenCalledOnce());
      await service.sendSessionMessage(
        createPayload("Lead follow-up", "queue-after-run"),
      );

      await service.team.stopMember("team-1", "session-1", { force });
      finishActiveTurn?.();

      await expect(
        service.state.listQueuedAgentInputs("session-1"),
      ).resolves.toHaveLength(kept);
      expect(send).toHaveBeenCalledOnce();

      await service.shutdown();
    },
  );

  it("keeps a team working when its lead's turn is stopped, and stops it when the lead is archived", async () => {
    const service = await createService();
    const now = "2026-08-02T00:00:00.000Z";
    await service.state.saveSession({ ...createSession(), id: "lead-session" });
    await service.state.teams.saveTeam({
      id: "team-1",
      leadSessionId: "lead-session",
      workspaceId: createWorkspace().id,
      status: "active",
      roster: null,
      createdAt: now,
      updatedAt: now,
    });
    await service.state.teams.saveMember({
      teamId: "team-1",
      sessionId: "session-1",
      name: "researcher",
      agentRoleId: null,
      status: "running",
      createdAt: now,
      updatedAt: now,
    });

    await service.stopSession("lead-session");
    expect(await service.team.get("lead-session")).toMatchObject({
      team: { status: "active" },
      members: [{ status: "running" }],
    });

    await service.archiveSession("lead-session");
    expect(await service.team.get("lead-session")).toMatchObject({
      team: { status: "stopped" },
      members: [{ status: "stopped" }],
    });

    await service.shutdown();
  });

  it("places a queued follow-up after the reply it waited for", async () => {
    const service = await createService();
    let completeActiveTurn: (() => void) | undefined;
    const activeTurn = new Promise<MessageRecord>((resolve) => {
      completeActiveTurn = () => resolve(createRuntimeMessage("First turn"));
    });
    const send = vi
      .spyOn(service.runtime, "sendSessionMessage")
      .mockImplementationOnce(() => activeTurn)
      .mockResolvedValue(createRuntimeMessage("Queued follow-up"));

    await service.sendSessionMessage(
      createPayload("First turn", "start-new-run"),
    );
    await waitForDispatch(() => expect(send).toHaveBeenCalledOnce());
    const queued = await service.sendSessionMessage(
      createPayload("Queued follow-up", "queue-after-run"),
    );
    await service.state.persistAgentEvent({
      type: "message.completed",
      sessionId: "session-1",
      message: {
        ...createRuntimeMessage("First reply"),
        role: "assistant",
      },
    });

    completeActiveTurn?.();
    await waitForDispatch(() => expect(send).toHaveBeenCalledTimes(2));

    const contents = (
      await service.state.listMessagesBySessionId("session-1")
    ).map((message) => message.content);
    expect(contents).toEqual(["First turn", "First reply", "Queued follow-up"]);
    expect(queued.content).toBe("Queued follow-up");

    await service.shutdown();
  });

  it("broadcasts a session list change for every session mutation", async () => {
    const service = await createService();
    const changes: unknown[] = [];
    service.events.on("daemon.event", (event) => {
      if (event.type === "data.changed") changes.push(event);
    });
    const change = { type: "data.changed", areas: ["agent"] };
    try {
      await service.saveSessionConfiguration(
        sessionConfiguration({ ...createSession(), id: "session-2" }),
      );
      expect(changes).toEqual([change]);
      await service.archiveSession("session-2");
      expect(changes).toHaveLength(2);
      await service.restoreSession("session-2");
      expect(changes).toHaveLength(3);
      await service.deleteSession("session-2");
      expect(changes).toEqual([change, change, change, change]);
    } finally {
      await service.shutdown();
    }
  });

  it("broadcasts a data change when a follow-up queues behind an active turn", async () => {
    const service = await createService();
    const events: unknown[] = [];
    service.events.on("daemon.event", (event) => events.push(event));
    let completeActiveTurn: (() => void) | undefined;
    const activeTurn = new Promise<MessageRecord>((resolve) => {
      completeActiveTurn = () => resolve(createRuntimeMessage("First turn"));
    });
    const send = vi
      .spyOn(service.runtime, "sendSessionMessage")
      .mockImplementationOnce(() => activeTurn)
      .mockResolvedValue(createRuntimeMessage("Queued follow-up"));

    await service.sendSessionMessage(
      createPayload("First turn", "start-new-run"),
    );
    await waitForDispatch(() => expect(send).toHaveBeenCalledOnce());
    await service.sendSessionMessage(
      createPayload("Peer update", "queue-after-run"),
    );

    expect(events).toContainEqual({
      type: "data.changed",
      areas: ["agent"],
    });

    completeActiveTurn?.();
    await service.shutdown();
  });

  it("edits, deletes, and steers durable queued inputs", async () => {
    const service = await createService();
    let completeActiveTurn!: () => void;
    const activeTurn = new Promise<MessageRecord>((resolve) => {
      completeActiveTurn = () =>
        resolve(createRuntimeMessage("Interrupted turn"));
    });
    const shutdownRuntime = service.runtime.shutdown.bind(service.runtime);
    vi.spyOn(service.runtime, "shutdown").mockImplementation(async () => {
      completeActiveTurn();
      await shutdownRuntime();
    });
    const send = vi
      .spyOn(service.runtime, "sendSessionMessage")
      .mockImplementationOnce(() => activeTurn)
      .mockResolvedValue(createRuntimeMessage("Steered follow-up"));
    const emit = vi.spyOn(service.runtime, "emitAgentEvent");

    await service.sendSessionMessage(
      createPayload("First turn", "start-new-run"),
    );
    await waitForDispatch(() => expect(send).toHaveBeenCalledOnce());
    const firstQueued = await service.sendSessionMessage(
      createPayload("Edit me", "queue-after-run"),
    );
    const secondQueued = await service.sendSessionMessage(
      createPayload("Delete me", "queue-after-run"),
    );

    const editedAttachments: MessageAttachment[] = [
      { kind: "context-folder", folderPath: "src/cart" },
    ];
    await expect(
      service.updateQueuedAgentInput(
        "session-1",
        firstQueued.id,
        "Edited follow-up",
        editedAttachments,
      ),
    ).resolves.toMatchObject({
      content: "Edited follow-up",
      attachments: editedAttachments,
    });
    await service.deleteQueuedAgentInput("session-1", secondQueued.id);

    const beforeSteer = await service.bootstrap();
    expect(beforeSteer.queuedAgentInputs).toEqual([
      expect.objectContaining({ messageId: firstQueued.id }),
    ]);
    expect(beforeSteer.queuedMessages).toEqual([
      expect.objectContaining({
        id: firstQueued.id,
        content: "Edited follow-up",
      }),
    ]);

    await expect(
      service.steerQueuedAgentInput("session-1", firstQueued.id),
    ).resolves.toMatchObject({ content: "Edited follow-up" });
    expect(send.mock.calls[1]?.[0]).toMatchObject({
      content: "Edited follow-up",
      attachments: editedAttachments,
      delivery: "steer-active-run",
    });
    expect(emit).toHaveBeenCalledWith({
      type: "message.completed",
      sessionId: "session-1",
      message: expect.objectContaining({ id: firstQueued.id }),
    });
    expect((await service.bootstrap()).queuedAgentInputs).toEqual([]);

    await service.shutdown();
  });

  it("moves a steered queued input after replies streamed while it waited", async () => {
    const service = await createService();
    let completeActiveTurn!: () => void;
    const activeTurn = new Promise<MessageRecord>((resolve) => {
      completeActiveTurn = () => resolve(createRuntimeMessage("Active turn"));
    });
    const shutdownRuntime = service.runtime.shutdown.bind(service.runtime);
    vi.spyOn(service.runtime, "shutdown").mockImplementation(async () => {
      completeActiveTurn();
      await shutdownRuntime();
    });
    const send = vi
      .spyOn(service.runtime, "sendSessionMessage")
      .mockImplementationOnce(() => activeTurn)
      .mockResolvedValue(createRuntimeMessage("Steered"));
    const emit = vi.spyOn(service.runtime, "emitAgentEvent");

    const first = await service.sendSessionMessage(
      createPayload("First turn", "start-new-run"),
    );
    await waitForDispatch(() => expect(send).toHaveBeenCalledOnce());
    const queued = await service.sendSessionMessage(
      createPayload("Steer me", "queue-after-run"),
    );
    await service.state.persistAgentEvent({
      type: "message.completed",
      sessionId: "session-1",
      message: {
        ...createRuntimeMessage("Reply while queued"),
        role: "assistant",
      },
    });

    await service.steerQueuedAgentInput("session-1", queued.id);

    const messages = await service.state.listMessagesBySessionId("session-1");
    expect(messages.map((message) => message.content)).toEqual([
      "First turn",
      "Reply while queued",
      "Steer me",
    ]);
    const reply = messages[1];
    const steered = messages[2];
    expect(steered.seq).toBeGreaterThan(reply.seq ?? Number.POSITIVE_INFINITY);
    expect(steered.runId).toBe(first.runId);
    expect(emit).toHaveBeenCalledWith({
      type: "message.completed",
      sessionId: "session-1",
      message: expect.objectContaining({
        id: queued.id,
        seq: steered.seq,
        runId: first.runId,
      }),
    });

    await service.shutdown();
  });

  it("leaves the active turn and follow-up order intact when asked to send now", async () => {
    const service = await createService();
    let completeActiveTurn!: () => void;
    const activeTurn = new Promise<MessageRecord>((resolve) => {
      completeActiveTurn = () =>
        resolve(createRuntimeMessage("Completed first turn"));
    });
    const send = vi
      .spyOn(service.runtime, "sendSessionMessage")
      .mockImplementationOnce(() => activeTurn)
      .mockResolvedValue(createRuntimeMessage("Completed follow-up"));
    const cancel = vi.spyOn(service.runtime, "cancelSessionTurn");

    try {
      await service.sendSessionMessage(
        createPayload("First turn", "start-new-run"),
      );
      await waitForDispatch(() => expect(send).toHaveBeenCalledOnce());
      const firstQueued = await service.sendSessionMessage(
        createPayload("First queued", "queue-after-run"),
      );
      const secondQueued = await service.sendSessionMessage(
        createPayload("Second queued", "queue-after-run"),
      );

      await expect(
        service.sendQueuedAgentInputNow("session-1", secondQueued.id),
      ).rejects.toMatchObject({ reason: "session.busy" });
      expect(cancel).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledOnce();

      completeActiveTurn();
      await waitForDispatch(() => expect(send).toHaveBeenCalledTimes(3));
      expect(
        send.mock.calls.slice(1).map(([payload]) => payload.messageId),
      ).toEqual([firstQueued.id, secondQueued.id]);
    } finally {
      completeActiveTurn();
      await service.shutdown();
    }
  });

  it("keeps follow-ups paused across daemon restarts until sent", async () => {
    const userDataPath = await tempDirs.create("cocurdex-queue-restart-");
    const service = await createService(userDataPath);
    let completeActiveTurn!: () => void;
    const activeTurn = new Promise<MessageRecord>((resolve) => {
      completeActiveTurn = () =>
        resolve(createRuntimeMessage("Interrupted turn"));
    });
    const shutdownRuntime = service.runtime.shutdown.bind(service.runtime);
    vi.spyOn(service.runtime, "shutdown").mockImplementation(async () => {
      completeActiveTurn();
      await shutdownRuntime();
    });
    const originalSend = vi
      .spyOn(service.runtime, "sendSessionMessage")
      .mockReturnValue(activeTurn);

    await service.sendSessionMessage(
      createPayload("First turn", "start-new-run"),
    );
    await service.sendSessionMessage(
      createPayload("Survive restart", "queue-after-run"),
    );
    await waitForDispatch(() => expect(originalSend).toHaveBeenCalledOnce());
    await service.shutdown();

    const restarted = await createService(userDataPath);
    const bootstrap = await restarted.bootstrap();
    expect(bootstrap.queuedAgentInputs).toEqual([
      expect.objectContaining({ sessionId: "session-1" }),
    ]);
    expect(bootstrap.queuedMessages).toEqual([
      expect.objectContaining({
        id: bootstrap.queuedAgentInputs[0]?.messageId,
        content: "Survive restart",
      }),
    ]);

    const resumedSend = vi
      .spyOn(restarted.runtime, "sendSessionMessage")
      .mockResolvedValue(createRuntimeMessage("Survive restart"));
    restarted.startBackgroundRecovery();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(resumedSend).not.toHaveBeenCalled();

    await restarted.sendQueuedAgentInputNow(
      "session-1",
      bootstrap.queuedAgentInputs[0]?.messageId ?? "",
    );
    await waitForDispatch(() => expect(resumedSend).toHaveBeenCalledOnce());
    expect(resumedSend.mock.calls[0]?.[0]).toMatchObject({
      content: "Survive restart",
      delivery: "start-new-run",
    });
    await waitForDispatch(async () => {
      const state = await restarted.bootstrap();
      expect(state.queuedAgentInputs).toEqual([]);
    });

    await restarted.shutdown();
  });
});
