import {
  LEGACY_USER_DATA_PATH_ENV,
  migrateLegacyUserDataDirectory,
  WINDILO_USER_DATA_PATH_ENV,
} from "@windilo/daemon/paths";

export function resolveUserDataPath(
  defaultUserDataPath: string,
  isPackaged: boolean,
): string {
  const configured =
    process.env[WINDILO_USER_DATA_PATH_ENV]?.trim() ||
    process.env[LEGACY_USER_DATA_PATH_ENV]?.trim();
  if (configured) {
    return configured;
  }
  if (isPackaged) {
    migrateLegacyUserDataDirectory(defaultUserDataPath);
    return defaultUserDataPath;
  }
  return `${defaultUserDataPath}-dev`;
}
