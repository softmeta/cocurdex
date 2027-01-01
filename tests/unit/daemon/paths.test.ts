import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  createSessionWorktreePath,
  getConfiguredUserDataPath,
  getDaemonSocketPath,
  getDatabasePath,
  getDefaultUserDataPath,
  isAppManagedWorktreePath,
  LEGACY_DATABASE_FILENAME,
  migrateLegacyUserDataDirectory,
} from "@windilo/daemon/internal/paths";
import { createTempDirs } from "@windilo/test-fixtures/temp-dirs";
import { afterAll, describe, expect, it } from "vitest";

describe("getDefaultUserDataPath", () => {
  it("matches the Electron userData directory named after productName", () => {
    expect(getDefaultUserDataPath("darwin", {}, "/Users/example")).toBe(
      path.join("/Users/example", "Library", "Application Support", "Windilo"),
    );
    expect(getDefaultUserDataPath("win32", {}, "C:\\Users\\example")).toBe(
      path.join("C:\\Users\\example", "AppData", "Roaming", "Windilo"),
    );
    expect(getDefaultUserDataPath("linux", {}, "/home/example")).toBe(
      path.join("/home/example", ".config", "Windilo"),
    );
  });

  it("honors the platform data directory variables", () => {
    expect(
      getDefaultUserDataPath(
        "win32",
        { APPDATA: "D:\\Roaming" },
        "C:\\Users\\example",
      ),
    ).toBe(path.join("D:\\Roaming", "Windilo"));
    expect(
      getDefaultUserDataPath(
        "linux",
        { XDG_CONFIG_HOME: "/etc/windilo" },
        "/home/example",
      ),
    ).toBe(path.join("/etc/windilo", "Windilo"));
  });
});

describe("getDaemonSocketPath", () => {
  it("uses a filesystem socket on macOS and Linux", () => {
    expect(getDaemonSocketPath("/tmp/windilo", "darwin")).toBe(
      "/tmp/windilo/daemon.sock",
    );
    expect(getDaemonSocketPath("/tmp/windilo", "linux")).toBe(
      "/tmp/windilo/daemon.sock",
    );
  });

  it("rejects user data paths whose socket exceeds the platform limit", () => {
    const deep = `/${"a".repeat(94)}`;
    expect(() => getDaemonSocketPath(deep, "darwin")).toThrow(
      expect.objectContaining({ reason: "daemon.socketPathTooLong" }),
    );
    expect(getDaemonSocketPath(deep, "linux")).toBe(`${deep}/daemon.sock`);
    expect(() => getDaemonSocketPath(`${deep}aaaa`, "linux")).toThrow(
      expect.objectContaining({ reason: "daemon.socketPathTooLong" }),
    );
  });

  it("uses a profile-specific named pipe on Windows", () => {
    const first = getDaemonSocketPath("C:\\Users\\a\\Windilo", "win32");
    const second = getDaemonSocketPath("C:\\Users\\b\\Windilo", "win32");

    expect(first).toMatch(/^\\\\\.\\pipe\\windilo-daemon-[a-f0-9]{16}$/);
    expect(second).not.toBe(first);
  });
});

const userDataPath = path.resolve("/tmp/windilo-data");
const customRootPath = path.resolve("/tmp/custom-worktrees");

describe("session worktree paths", () => {
  it("places session worktrees under app data, hashed by repo", () => {
    const first = createSessionWorktreePath({
      repoRootPath: "/Users/example/project",
      worktreeId: "wt-1",
      userDataPath,
    });
    const second = createSessionWorktreePath({
      repoRootPath: "/Users/example/project",
      worktreeId: "wt-2",
      userDataPath,
    });

    expect(first.startsWith(userDataPath)).toBe(true);
    expect(first).toContain("worktrees");
    expect(first.endsWith(path.join("wt-1", "project"))).toBe(true);
    expect(first.split(path.sep).at(-3)).toBe(second.split(path.sep).at(-3));
    expect(first.startsWith("/Users/example/project")).toBe(false);
  });

  it("recognizes only app-managed worktree paths", () => {
    const managed = createSessionWorktreePath({
      repoRootPath: "/Users/example/project",
      worktreeId: "wt-1",
      userDataPath,
    });

    expect(isAppManagedWorktreePath(managed, userDataPath)).toBe(true);
    expect(
      isAppManagedWorktreePath("/Users/example/project", userDataPath),
    ).toBe(false);
  });

  it("treats both the default and configured roots as managed", () => {
    const configured = createSessionWorktreePath({
      repoRootPath: "/Users/example/project",
      worktreeId: "wt-2",
      userDataPath,
      worktreeRootPath: customRootPath,
    });
    const legacy = createSessionWorktreePath({
      repoRootPath: "/Users/example/project",
      worktreeId: "wt-1",
      userDataPath,
    });

    expect(configured.startsWith(customRootPath)).toBe(true);
    expect(
      isAppManagedWorktreePath(configured, userDataPath, customRootPath),
    ).toBe(true);
    expect(isAppManagedWorktreePath(legacy, userDataPath, customRootPath)).toBe(
      true,
    );
  });
});

describe("legacy Cocurdex compatibility", () => {
  const tempDirs = createTempDirs();
  afterAll(async () => {
    await tempDirs.cleanup();
  });

  it("falls back to COCURDEX_USER_DATA_PATH when WINDILO_USER_DATA_PATH is unset", () => {
    expect(
      getConfiguredUserDataPath({ COCURDEX_USER_DATA_PATH: "/tmp/legacy" }),
    ).toBe("/tmp/legacy");
    expect(
      getConfiguredUserDataPath({
        WINDILO_USER_DATA_PATH: "/tmp/windilo",
        COCURDEX_USER_DATA_PATH: "/tmp/legacy",
      }),
    ).toBe("/tmp/windilo");
  });

  it("opens an existing cocurdex.sqlite when windilo.sqlite does not exist", () => {
    const dir = tempDirs.createSync("windilo-legacy-db-");
    const legacyDb = path.join(dir, LEGACY_DATABASE_FILENAME);
    writeFileSync(legacyDb, "");
    expect(getDatabasePath(dir)).toBe(legacyDb);
  });

  it("migrates the legacy default Cocurdex directory to Windilo on first run", () => {
    const fakeHome = tempDirs.createSync("windilo-home-");
    const legacyDir = path.join(
      fakeHome,
      "Library",
      "Application Support",
      "Cocurdex",
    );
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(path.join(legacyDir, LEGACY_DATABASE_FILENAME), "db");

    const targetDir = getDefaultUserDataPath("darwin", {}, fakeHome);
    expect(
      migrateLegacyUserDataDirectory(targetDir, "darwin", {}, fakeHome),
    ).toBe(true);
    expect(existsSync(path.join(targetDir, LEGACY_DATABASE_FILENAME))).toBe(
      true,
    );
    expect(existsSync(legacyDir)).toBe(false);
  });
});
