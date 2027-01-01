import { createHash } from "node:crypto";
import { existsSync, realpathSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { ReasonError } from "@windilo/shared/errors";

export const DATABASE_FILENAME = "windilo.sqlite";
export const LEGACY_DATABASE_FILENAME = "cocurdex.sqlite";
export const DAEMON_METADATA_FILENAME = "daemon.json";
export const WINDILO_USER_DATA_PATH_ENV = "WINDILO_USER_DATA_PATH";
export const LEGACY_USER_DATA_PATH_ENV = "COCURDEX_USER_DATA_PATH";

export function getLegacyDefaultUserDataPath(
  platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
) {
  if (platform === "darwin") {
    return path.join(home, "Library", "Application Support", "Cocurdex");
  }

  if (platform === "win32") {
    return path.join(
      env.APPDATA ?? path.join(home, "AppData", "Roaming"),
      "Cocurdex",
    );
  }

  return path.join(
    env.XDG_CONFIG_HOME ?? path.join(home, ".config"),
    "Cocurdex",
  );
}

export function getDefaultUserDataPath(
  platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
) {
  if (platform === "darwin") {
    return path.join(home, "Library", "Application Support", "Windilo");
  }

  if (platform === "win32") {
    return path.join(
      env.APPDATA ?? path.join(home, "AppData", "Roaming"),
      "Windilo",
    );
  }

  return path.join(
    env.XDG_CONFIG_HOME ?? path.join(home, ".config"),
    "Windilo",
  );
}

export function getConfiguredUserDataPath(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const configuredPath =
    env[WINDILO_USER_DATA_PATH_ENV]?.trim() ||
    env[LEGACY_USER_DATA_PATH_ENV]?.trim();
  return configuredPath || getDefaultUserDataPath();
}

export function migrateLegacyUserDataDirectory(
  targetUserDataPath: string,
  platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): boolean {
  const defaultPath = getDefaultUserDataPath(platform, env, home);
  if (path.resolve(targetUserDataPath) !== path.resolve(defaultPath)) {
    return false;
  }
  if (existsSync(targetUserDataPath)) {
    return false;
  }
  const legacyPath = getLegacyDefaultUserDataPath(platform, env, home);
  if (!existsSync(path.join(legacyPath, LEGACY_DATABASE_FILENAME))) {
    return false;
  }
  try {
    renameSync(legacyPath, targetUserDataPath);
    return true;
  } catch {
    return false;
  }
}

export function getDaemonSocketPath(
  userDataPath = getDefaultUserDataPath(),
  platform = process.platform,
) {
  if (platform === "win32") {
    const profileId = createHash("sha256")
      .update(path.resolve(userDataPath))
      .digest("hex")
      .slice(0, 16);
    return `\\\\.\\pipe\\windilo-daemon-${profileId}`;
  }

  const socketPath = path.posix.join(userDataPath, "daemon.sock");
  const maxBytes = platform === "linux" ? 107 : 103;
  if (Buffer.byteLength(socketPath) > maxBytes) {
    throw new ReasonError(
      "daemon.socketPathTooLong",
      `Daemon socket path is longer than ${maxBytes} bytes, the limit on ${platform}: ${socketPath}. Use a shorter ${WINDILO_USER_DATA_PATH_ENV}.`,
    );
  }
  return socketPath;
}

export function getDaemonMetadataPath(userDataPath = getDefaultUserDataPath()) {
  return path.join(userDataPath, DAEMON_METADATA_FILENAME);
}

export function getDaemonLogDirectory(userDataPath = getDefaultUserDataPath()) {
  return path.join(userDataPath, "logs", "daemon");
}

export function getDesktopLogDirectory(
  userDataPath = getDefaultUserDataPath(),
) {
  return path.join(userDataPath, "logs", "desktop");
}

export function getDiagnosticsDirectory(
  userDataPath = getDefaultUserDataPath(),
) {
  return path.join(userDataPath, "diagnostics");
}

export function getDatabasePath(userDataPath = getDefaultUserDataPath()) {
  const primary = path.join(userDataPath, DATABASE_FILENAME);
  if (existsSync(primary)) {
    return primary;
  }
  const legacy = path.join(userDataPath, LEGACY_DATABASE_FILENAME);
  if (existsSync(legacy)) {
    return legacy;
  }
  return primary;
}

export function getWorktreeBasePath(
  userDataPath = getDefaultUserDataPath(),
  configuredRootPath?: string | null,
) {
  const configured = configuredRootPath?.trim();
  if (configured) {
    return path.resolve(configured);
  }
  return path.join(userDataPath, "worktrees");
}

export function hashRepoPath(value: string) {
  return createHash("sha256")
    .update(path.resolve(value))
    .digest("hex")
    .slice(0, 16);
}

export function createSessionWorktreePath(input: {
  repoRootPath: string;
  worktreeId: string;
  userDataPath?: string;
  worktreeRootPath?: string | null;
}) {
  return path.join(
    getWorktreeBasePath(input.userDataPath, input.worktreeRootPath),
    hashRepoPath(input.repoRootPath),
    input.worktreeId,
    path.basename(path.resolve(input.repoRootPath)) || "repository",
  );
}

export function resolveExistingPath(value: string) {
  try {
    return realpathSync.native(value);
  } catch {
    return path.resolve(value);
  }
}

function isPathInsideBase(target: string, base: string) {
  return target === base || target.startsWith(`${base}${path.sep}`);
}

export function isAppManagedWorktreePath(
  worktreePath: string,
  userDataPath?: string,
  configuredRootPath?: string | null,
) {
  const target = resolveExistingPath(worktreePath);
  const bases = [resolveExistingPath(getWorktreeBasePath(userDataPath))];
  if (configuredRootPath?.trim()) {
    const configured = resolveExistingPath(configuredRootPath.trim());
    if (!bases.includes(configured)) {
      bases.push(configured);
    }
  }
  return bases.some((base) => isPathInsideBase(target, base));
}
