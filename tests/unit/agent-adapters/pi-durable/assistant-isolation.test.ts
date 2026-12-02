import path from "node:path";
import { filterSkillsForSession } from "@cocurdex/agent-adapters/internal/pi-durable/durable-resources";
import { onlyPiMcpServers } from "@cocurdex/agent-adapters/internal/pi-sdk/pi-mcp-agents";
import type { Skill } from "@earendil-works/pi-coding-agent";
import type { LoadedMcpConfig } from "@earendil-works/pi-coding-agent/mcp-config";
import { describe, expect, it } from "vitest";

function fakeSkill(name: string, filePath: string): Skill {
  return {
    name,
    description: `Skill ${name}`,
    filePath,
    baseDir: path.dirname(filePath),
    sourceInfo: {
      path: filePath,
      source: "user",
      scope: "user",
      origin: "top-level",
    },
    disableModelInvocation: false,
  };
}

describe("assistant skill and MCP isolation", () => {
  it("filters work-session-only skills and enforces per-assistant allowedSkills while preserving private skills", () => {
    const cwd = path.resolve("/data/personal/persona-1");
    const skills = [
      fakeSkill("cocurdex-note", "/home/.agents/skills/cocurdex-note/SKILL.md"),
      fakeSkill("cocurdex-team", "/home/.agents/skills/cocurdex-team/SKILL.md"),
      fakeSkill(
        "cocurdex-script-run",
        "/home/.agents/skills/cocurdex-script-run/SKILL.md",
      ),
      fakeSkill(
        "cocurdex-settings",
        "/home/.agents/skills/cocurdex-settings/SKILL.md",
      ),
      fakeSkill("global-extra", "/home/.agents/skills/global-extra/SKILL.md"),
      fakeSkill(
        "private-ops",
        path.join(cwd, ".agents", "skills", "private-ops", "SKILL.md"),
      ),
    ];

    const workNames = filterSkillsForSession(skills, {
      cwd,
      isPersonalSession: false,
    }).map((s) => s.name);
    expect(workNames).toContain("cocurdex-team");
    expect(workNames).toContain("cocurdex-script-run");
    expect(workNames).toContain("cocurdex-settings");

    const defaultPersonalNames = filterSkillsForSession(skills, {
      cwd,
      isPersonalSession: true,
      allowedSkills: null,
    }).map((s) => s.name);
    expect(defaultPersonalNames).toEqual([
      "cocurdex-note",
      "global-extra",
      "private-ops",
    ]);

    const restrictedPersonalNames = filterSkillsForSession(skills, {
      cwd,
      isPersonalSession: true,
      allowedSkills: ["cocurdex-note"],
    }).map((s) => s.name);
    expect(restrictedPersonalNames).toEqual(["cocurdex-note", "private-ops"]);
  });

  it("filters global Pi MCP servers by personaId while keeping project-scoped servers", () => {
    const loaded = {
      servers: [
        {
          name: "shared",
          scope: "user",
          source: "/global/mcp.json",
          config: { command: "node", args: ["a.js"] },
        },
        {
          name: "ops-only",
          scope: "user",
          source: "/global/mcp.json",
          config: {
            command: "node",
            args: ["b.js"],
            cocurdex: {
              agents: ["pi"],
              personas: { allPersonas: false, personaIds: ["persona-ops"] },
            },
          },
        },
        {
          name: "project-local",
          scope: "project",
          source: "/cwd/.pi/mcp.json",
          config: { command: "node", args: ["c.js"] },
        },
      ],
      errors: [],
    } as unknown as LoadedMcpConfig;

    expect(
      onlyPiMcpServers(loaded, { personaId: "persona-ops" }).servers.map(
        (s) => s.name,
      ),
    ).toEqual(["shared", "ops-only", "project-local"]);

    expect(
      onlyPiMcpServers(loaded, { personaId: "persona-other" }).servers.map(
        (s) => s.name,
      ),
    ).toEqual(["shared", "project-local"]);
  });
});
