import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PRODUCT_SKILL_NAMES = [
  "windilo-deck",
  "windilo-decide",
  "windilo-issue",
  "windilo-note",
  "windilo-persona",
  "windilo-script-run",
  "windilo-settings",
  "windilo-skills",
  "windilo-team",
] as const;

export type ProductSkillName = (typeof PRODUCT_SKILL_NAMES)[number];

export const MANAGED_MARKER_FILENAME = ".windilo-skills.json";

export type SkillScope = "project" | "global";

export type ManagedSkillsMarker = {
  managedBy: "windilo";
  packVersion: string;
  contentHash?: string;
  skills: string[];
  scope: SkillScope;
  installedAt: string;
};

export function getDefaultSkillsSourceRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "../skills");
}

async function listSkillFiles(
  sourceRoot: string,
  skillName: string,
): Promise<string[]> {
  try {
    const entries = await readdir(path.join(sourceRoot, skillName), {
      recursive: true,
      withFileTypes: true,
    });
    return entries
      .filter((entry) => entry.isFile())
      .map((entry) =>
        path
          .relative(sourceRoot, path.join(entry.parentPath, entry.name))
          .split(path.sep)
          .join("/"),
      );
  } catch {
    return [];
  }
}

export async function getProductSkillsPackVersion(
  sourceRoot = getDefaultSkillsSourceRoot(),
): Promise<string> {
  const hash = createHash("sha256");
  for (const skillName of PRODUCT_SKILL_NAMES) {
    const files = (await listSkillFiles(sourceRoot, skillName)).sort();
    for (const file of files) {
      hash.update(`${file}\0`);
      hash.update(await readFile(path.join(sourceRoot, file)));
      hash.update("\0");
    }
  }
  return hash.digest("hex").slice(0, 12);
}
