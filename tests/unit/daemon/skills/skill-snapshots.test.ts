import path from "node:path";
import { Readable } from "node:stream";
import { gunzipSync, gzipSync } from "node:zlib";
import { GithubSnapshotStore } from "@cocurdex/daemon/internal/skills/skill-snapshots";
import { createTempDirs } from "@cocurdex/test-fixtures/temp-dirs";
import { afterAll, describe, expect, it } from "vitest";
import { SkillTestRepo, skillMarkdown } from "./skill-test-repo";

const tempDirs = createTempDirs();

afterAll(async () => {
  await tempDirs.cleanup();
});

describe("GithubSnapshotStore.extract", () => {
  it("accepts an archive that keeps streaming after the tar end marker", async () => {
    const repo = new SkillTestRepo(tempDirs.createSync("snapshot-repo-"));
    repo.write(
      "skills/review/SKILL.md",
      skillMarkdown("review", "Review changes"),
    );
    const commit = repo.commit("initial skills");
    const padded = gzipSync(
      Buffer.concat([
        gunzipSync(repo.archive("acme-skills")),
        Buffer.alloc(4 * 1024 * 1024),
      ]),
    );
    const cacheDir = tempDirs.createSync("snapshot-cache-");
    const store = new GithubSnapshotStore(cacheDir);

    const snapshot = await store.extract(
      path.join(cacheDir, "acme", "skills"),
      Readable.from([padded]),
    );

    expect(snapshot.commit).toBe(commit);
    expect(snapshot.files.map((file) => file.path)).toEqual([
      "skills/review/SKILL.md",
    ]);
  });
});
