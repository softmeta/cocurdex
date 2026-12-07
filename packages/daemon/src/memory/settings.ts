import {
  isMemoryProviderId,
  MEMORY_SETTINGS_KEY,
  type MemoryDoctorReport,
  type MemoryProviderId,
  type MemorySettings,
  normalizeMemorySettings,
  parseMemorySettings,
  serializeMemorySettings,
} from "@cocurdex/shared";

export const MEMORY_INSTALL_STATE_KEY = "memory.installState";
export const MEMORY_CAPTURES_KEY = "memory.captures";

export const LEGACY_MEMORY_PROVIDER_ID = "rsrs";

export interface MemoryCaptureRecord {
  provider: string;
  memoryId: string | null;
  savedAt: string;
  lastAssistantMessageId: string | null;
  kind: "turn" | "session";
}

export type MemoryCaptureMap = Record<string, MemoryCaptureRecord>;

export function parseMemoryCaptures(raw: string | null): MemoryCaptureMap {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const result: MemoryCaptureMap = {};
    for (const [sessionId, value] of Object.entries(parsed)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const record = value as Partial<MemoryCaptureRecord>;
      if (typeof record.savedAt !== "string") continue;
      result[sessionId] = {
        provider:
          typeof record.provider === "string" && record.provider
            ? record.provider
            : LEGACY_MEMORY_PROVIDER_ID,
        memoryId: typeof record.memoryId === "string" ? record.memoryId : null,
        savedAt: record.savedAt,
        lastAssistantMessageId:
          typeof record.lastAssistantMessageId === "string"
            ? record.lastAssistantMessageId
            : null,
        kind: record.kind === "session" ? "session" : "turn",
      };
    }
    return result;
  } catch {
    return {};
  }
}

export function trimMemoryCaptures(captures: MemoryCaptureMap) {
  const entries = Object.entries(captures).sort((left, right) =>
    right[1].savedAt.localeCompare(left[1].savedAt),
  );
  return Object.fromEntries(entries.slice(0, 500));
}

export async function readMemoryCaptures(
  store: MemorySettingsStore,
): Promise<MemoryCaptureMap> {
  return parseMemoryCaptures(await store.getAppSetting(MEMORY_CAPTURES_KEY));
}

export async function writeMemoryCapture(
  store: MemorySettingsStore,
  sessionId: string,
  record: MemoryCaptureRecord,
) {
  const captures = await readMemoryCaptures(store);
  captures[sessionId] = record;
  await store.setAppSetting(
    MEMORY_CAPTURES_KEY,
    JSON.stringify(trimMemoryCaptures(captures)),
  );
}

export interface MemoryInstallState {
  attemptedAt: string | null;
  status: "idle" | "installing" | "ready" | "failed";
  version: string | null;
  executable: string | null;
  error: string | null;
  doctor: MemoryDoctorReport | null;
  // The pinned rsrs version whose install failed on a state only the user can
  // resolve; startup does not retry it automatically.
  blockedPin: string | null;
  ownedHome: string | null;
}

export interface MemorySettingsStore {
  getAppSetting(key: string): Promise<string | null>;
  setAppSetting(key: string, valueJson: string): Promise<unknown>;
}

function storesRsrsChoice(raw: string | null) {
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === "object" && parsed !== null && "rsrs" in parsed;
  } catch {
    return false;
  }
}

// Settings written before rsrs became optional carry no choice for it; an
// install that already ran on rsrs keeps it on.
export async function readMemorySettings(
  store: MemorySettingsStore,
  rsrsInUse = false,
): Promise<MemorySettings> {
  const raw = await store.getAppSetting(MEMORY_SETTINGS_KEY);
  const settings = parseMemorySettings(raw);
  return storesRsrsChoice(raw) ? settings : { ...settings, rsrs: rsrsInUse };
}

export async function writeMemorySettings(
  store: MemorySettingsStore,
  settings: MemorySettings,
): Promise<MemorySettings> {
  const normalized = normalizeMemorySettings(settings);
  await store.setAppSetting(
    MEMORY_SETTINGS_KEY,
    serializeMemorySettings(normalized),
  );
  return normalized;
}

function parseInstallState(raw: string | null): MemoryInstallState {
  if (!raw) {
    return {
      attemptedAt: null,
      status: "idle",
      version: null,
      executable: null,
      error: null,
      doctor: null,
      blockedPin: null,
      ownedHome: null,
    };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<MemoryInstallState>;
    return {
      attemptedAt:
        typeof parsed.attemptedAt === "string" ? parsed.attemptedAt : null,
      status:
        parsed.status === "installing" ||
        parsed.status === "ready" ||
        parsed.status === "failed"
          ? parsed.status
          : "idle",
      version: typeof parsed.version === "string" ? parsed.version : null,
      executable:
        typeof parsed.executable === "string" ? parsed.executable : null,
      error: typeof parsed.error === "string" ? parsed.error : null,
      doctor: parsed.doctor ?? null,
      blockedPin:
        typeof parsed.blockedPin === "string" ? parsed.blockedPin : null,
      ownedHome: typeof parsed.ownedHome === "string" ? parsed.ownedHome : null,
    };
  } catch {
    return {
      attemptedAt: null,
      status: "idle",
      version: null,
      executable: null,
      error: null,
      doctor: null,
      blockedPin: null,
      ownedHome: null,
    };
  }
}

export async function readMemoryInstallState(
  store: MemorySettingsStore,
): Promise<MemoryInstallState> {
  return parseInstallState(await store.getAppSetting(MEMORY_INSTALL_STATE_KEY));
}

export async function writeMemoryInstallState(
  store: MemorySettingsStore,
  state: MemoryInstallState,
) {
  await store.setAppSetting(MEMORY_INSTALL_STATE_KEY, JSON.stringify(state));
}

export const MEMORY_RSRS_RPC_PORT_KEY = "memory.rsrsRpcPort";

export async function readRsrsRpcPort(store: MemorySettingsStore) {
  const raw = await store.getAppSetting(MEMORY_RSRS_RPC_PORT_KEY);
  const port = raw ? Number(JSON.parse(raw)) : Number.NaN;
  return Number.isInteger(port) && port > 0 && port < 65_536 ? port : null;
}

export async function writeRsrsRpcPort(
  store: MemorySettingsStore,
  port: number,
) {
  await store.setAppSetting(MEMORY_RSRS_RPC_PORT_KEY, JSON.stringify(port));
}

export const MEMORY_INSTALL_DEFERRALS_KEY = "memory.installDeferrals";

/** The release of each library whose install the user put off. */
export type MemoryInstallDeferrals = Partial<Record<MemoryProviderId, string>>;

export async function readMemoryInstallDeferrals(
  store: MemorySettingsStore,
): Promise<MemoryInstallDeferrals> {
  const raw = await store.getAppSetting(MEMORY_INSTALL_DEFERRALS_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const deferrals: MemoryInstallDeferrals = {};
    for (const [id, version] of Object.entries(parsed)) {
      if (isMemoryProviderId(id) && typeof version === "string") {
        deferrals[id] = version;
      }
    }
    return deferrals;
  } catch {
    return {};
  }
}

export async function writeMemoryInstallDeferrals(
  store: MemorySettingsStore,
  deferrals: MemoryInstallDeferrals,
) {
  await store.setAppSetting(
    MEMORY_INSTALL_DEFERRALS_KEY,
    JSON.stringify(deferrals),
  );
}
