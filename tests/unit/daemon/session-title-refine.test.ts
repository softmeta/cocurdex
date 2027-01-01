import { createAgentRegistry } from "@windilo/agent-core";
import { WindiloDaemonService } from "@windilo/daemon/internal/service";
import { sessionConfiguration } from "@windilo/shared";
import { createTempDirs } from "@windilo/test-fixtures/temp-dirs";
import { afterEach, describe, expect, it, vi } from "vitest";

const tempDirs = createTempDirs();

const generateProviderSessionTitleMock = vi.hoisted(() => vi.fn());

vi.mock("@windilo/daemon/internal/provider/session-title", () => ({
  generateProviderSessionTitle: generateProviderSessionTitleMock,
}));

const now = "2026-08-02T00:00:00.000Z";
const services: WindiloDaemonService[] = [];

afterEach(async () => {
  vi.clearAllMocks();
  for (const service of services.splice(0)) await service.shutdown();
  await tempDirs.cleanup();
});

async function createService() {
  const userDataPath = await tempDirs.create("windilo-title-");
  const service = new WindiloDaemonService({
    runtimeFingerprint: "test",
    userDataPath,
  });
  services.push(service);
  const pi = createAgentRegistry()
    .list()
    .find((agent) => agent.id === "pi");
  if (!pi) throw new Error("Pi descriptor not found");
  vi.spyOn(service.agents, "listAgents").mockResolvedValue([
    { ...pi, availability: "available" },
  ]);
  await service.workspaces.saveWorkspace({
    id: "workspace-1",
    name: "Title test",
    rootPaths: ["/tmp/title-test"],
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: now,
    sortOrder: 1000,
  });
  await service.saveSessionConfiguration(
    sessionConfiguration({
      id: "session-1",
      workspaceId: "workspace-1",
      title: "Draft title",
      agentType: "pi",
      status: "idle",
      writeMode: "read-only",
      sessionModeId: null,
      createdAt: now,
      updatedAt: now,
      lastMessageAt: null,
    }),
  );
  return service;
}

const refine = {
  sessionId: "session-1",
  message: "Fix the reconnect loop",
  fallbackTitle: "Draft title",
  expectedTitle: "Draft title",
};

describe("refineSessionTitle", () => {
  it("replaces the expected title with the generated one", async () => {
    const service = await createService();
    generateProviderSessionTitleMock.mockResolvedValue("Fix reconnect loop");

    const session = await service.refineSessionTitle(refine);

    expect(session?.title).toBe("Fix reconnect loop");
  });

  it("keeps a title the user renamed while generation was pending", async () => {
    const service = await createService();
    generateProviderSessionTitleMock.mockResolvedValue("Fix reconnect loop");

    const session = await service.refineSessionTitle({
      ...refine,
      expectedTitle: "Something else",
    });

    expect(session?.title).toBe("Draft title");
    expect(generateProviderSessionTitleMock).not.toHaveBeenCalled();
  });

  it("keeps the current title when generation yields nothing", async () => {
    const service = await createService();
    generateProviderSessionTitleMock.mockResolvedValue(null);

    const session = await service.refineSessionTitle(refine);

    expect(session?.title).toBe("Draft title");
  });
});
