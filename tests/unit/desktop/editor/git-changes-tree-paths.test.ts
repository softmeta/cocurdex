import { describe, expect, it } from "vitest";
import {
  fromGitTreePath,
  normalizeWorkspaceTreeRootName,
  toGitTreePath,
} from "@/features/editor/git-changes-tree-paths";

describe("git-changes-tree-paths", () => {
  it("normalizes empty or trailing-slash workspace names", () => {
    expect(normalizeWorkspaceTreeRootName("windilo")).toBe("windilo");
    expect(normalizeWorkspaceTreeRootName("windilo/")).toBe("windilo");
    expect(normalizeWorkspaceTreeRootName("  ")).toBe("workspace");
  });

  it("prefixes and strips the workspace root for file paths", () => {
    expect(toGitTreePath("windilo", "src/a.ts")).toBe("windilo/src/a.ts");
    expect(fromGitTreePath("windilo", "windilo/src/a.ts")).toBe("src/a.ts");
  });

  it("rejects the root directory row and foreign prefixes", () => {
    expect(fromGitTreePath("windilo", "windilo/")).toBeNull();
    expect(fromGitTreePath("windilo", "other/src/a.ts")).toBeNull();
  });
});
