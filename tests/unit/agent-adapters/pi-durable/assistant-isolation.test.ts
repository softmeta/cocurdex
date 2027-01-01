import path from "node:path";
import type { Skill } from "@earendil-works/pi-coding-agent";
import type { LoadedMcpConfig } from "@earendil-works/pi-coding-agent/mcp-config";
import { filterSkillsForSession } from "@windilo/agent-adapters/internal/pi-durable/durable-resources";
import { onlyPiMcpServers } from "@windilo/agent-adapters/internal/pi-sdk/pi-mcp-agents";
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
      fakeSkill("windilo-note", "/home/.agents/skills/windilo-note/SKILL.md"),
      fakeSkill("windilo-team", "/home/.agents/skills/windilo-team/SKILL.md"),
      fakeSkill(
        "windilo-script-run",
        "/home/.agents/skills/windilo-script-run/SKILL.md",
      ),
      fakeSkill(
        "windilo-settings",
        "/home/.agents/skills/windilo-settings/SKILL.md",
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
    expect(workNames).toContain("windilo-team");
    expect(workNames).toContain("windilo-script-run");
    expect(workNames).toContain("windilo-settings");

    const defaultPersonalNames = filterSkillsForSession(skills, {
      cwd,
      isPersonalSession: true,
      allowedSkills: null,
    }).map((s) => s.name);
    expect(defaultPersonalNames).toEqual([
      "windilo-note",
      "global-extra",
      "private-ops",
    ]);

    const restrictedPersonalNames = filterSkillsForSession(skills, {
      cwd,
      isPersonalSession: true,
      allowedSkills: ["windilo-note"],
    }).map((s) => s.name);
    expect(restrictedPersonalNames).toEqual(["windilo-note", "private-ops"]);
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
            windilo: {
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
