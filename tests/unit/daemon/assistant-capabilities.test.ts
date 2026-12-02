import { ApplicationService } from "@cocurdex/daemon/internal/application-service";
import { DaemonMcpConfigService } from "@cocurdex/daemon/internal/mcp-config";
import type { DaemonMcpService } from "@cocurdex/daemon/internal/mcp-service";
import { mcpServerAllowsPersona, mcpServerPersonas } from "@cocurdex/shared";
import { createTempDirs } from "@cocurdex/test-fixtures/temp-dirs";
import { afterAll, describe, expect, it, vi } from "vitest";

const tempDirs = createTempDirs();
afterAll(() => tempDirs.cleanup());

describe("custom applications and per-persona MCP permissions", () => {
  it("adds custom URL and stdio MCP servers as managed Applications with per-persona access", async () => {
    const userDataPath = await tempDirs.create("cocurdex-custom-app-");
    const config = new DaemonMcpConfigService(userDataPath);
    const mcp = {
      config,
      test: vi.fn(),
      logout: vi.fn(async () => undefined),
      startLogin: vi.fn(),
      waitLogin: vi.fn(),
      cancelLogin: vi.fn(),
      completeLoginReturn: vi.fn(),
    } as unknown as DaemonMcpService;

    const personas = new Set(["persona-a", "persona-b"]);
    const service = new ApplicationService(mcp, async (id) => personas.has(id));

    await expect(
      service.add({
        applicationId: "custom",
        displayName: "Missing Config",
        personaIds: ["persona-a"],
      }),
    ).rejects.toMatchObject({ reason: "application.invalidConfig" });

    const remote = await service.add({
      applicationId: "custom",
      displayName: "Internal Docs",
      allPersonas: false,
      personaIds: ["persona-a"],
      serverConfig: {
        url: "https://mcp.internal.example/mcp",
        oauth: { clientName: "Cocurdex" },
      },
    });
    expect(remote.applicationId).toBe("custom");
    expect(remote.displayName).toBe("Internal Docs");

    const local = await service.add({
      applicationId: "custom",
      displayName: "Local Calendar",
      allPersonas: true,
      personaIds: [],
      serverConfig: {
        command: "npx",
        args: ["-y", "calendar-mcp"],
      },
    });
    expect(local.applicationId).toBe("custom");

    const listForA = await service.list({
      personaId: "persona-a",
      delegated: false,
      workSession: false,
    });
    const listForB = await service.list({
      personaId: "persona-b",
      delegated: false,
      workSession: false,
    });
    expect(listForA.map((item) => item.id).sort()).toEqual(
      [remote.id, local.id].sort(),
    );
    expect(listForB.map((item) => item.id)).toEqual([local.id]);
  });

  it("persists per-persona access on ordinary custom MCP servers and rejects managed applications", async () => {
    const userDataPath = await tempDirs.create("cocurdex-mcp-persona-");
    const config = new DaemonMcpConfigService(userDataPath);
    await config.saveServer("finance", {
      command: "node",
      args: ["finance-mcp.js"],
    });

    await config.setServerPersonas("finance", {
      allPersonas: false,
      personaIds: ["persona-finance"],
    });

    const servers = await config.readServers();
    expect(mcpServerPersonas(servers.finance)).toEqual({
      allPersonas: false,
      personaIds: ["persona-finance"],
    });
    expect(mcpServerAllowsPersona(servers.finance, "persona-finance")).toBe(
      true,
    );
    expect(mcpServerAllowsPersona(servers.finance, "persona-other")).toBe(
      false,
    );
    expect(mcpServerAllowsPersona(servers.finance, null)).toBe(true);
  });
});
