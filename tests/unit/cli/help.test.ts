import {
  formatCommandHelp,
  groupUsageLines,
  wrapLine,
} from "@windilo/cli/internal/help";
import { describe, expect, it } from "vitest";

describe("groupUsageLines", () => {
  it("groups usage by command and keeps notes with the command above them", () => {
    const groups = groupUsageLines([
      "  windilo memory recall <query> [--json]",
      "  Account secrets are read from a hidden prompt.",
      "  windilo script-run list [--json]",
    ]);

    expect(groups.get("memory")).toEqual([
      "windilo memory recall <query> [--json]",
      "Account secrets are read from a hidden prompt.",
    ]);
    expect(groups.get("script-run")).toEqual([
      "windilo script-run list [--json]",
    ]);
  });
});

describe("wrapLine", () => {
  it("breaks between options, never inside a bracketed option", () => {
    const rows = wrapLine(
      "windilo memory remember --title <title> [--importance important|trivial] [--tags a,b]",
      60,
      "      ",
    );

    expect(rows).toEqual([
      "windilo memory remember --title <title>",
      "      [--importance important|trivial] [--tags a,b]",
    ]);
    for (const row of rows) expect(row.length).toBeLessThanOrEqual(60);
  });
});

describe("formatCommandHelp", () => {
  it("moves an aligned trailing note under its usage line", () => {
    const text = formatCommandHelp(
      "web",
      ["windilo web [--json]                   Print the local web client URL"],
      80,
    );

    expect(text.split("\n")).toEqual([
      "Usage: windilo web <action> [options]",
      "",
      "  windilo web [--json]",
      "        Print the local web client URL",
    ]);
  });
});
