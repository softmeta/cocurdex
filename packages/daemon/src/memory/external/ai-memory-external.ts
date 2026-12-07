import { lookupExecutable } from "@cocurdex/agent-core";
import {
  AI_MEMORY_DEFAULT_SERVER_URL,
  AI_MEMORY_RELEASE_BASE_URL,
  AI_MEMORY_VERSION,
  aiMemoryAsset,
  type MemoryPlatform,
  type MemorySettings,
} from "@cocurdex/shared";
import { allocateLoopbackPort } from "../rsrs-install";
import {
  aiMemoryAnswers,
  findManagedAiMemory,
  type HostedAiMemory,
  hostAiMemory,
  initAiMemoryDataDir,
  installManagedAiMemory,
  managedAiMemoryDataDir,
  managedAiMemoryDir,
} from "./ai-memory-host";
import { AiMemoryLibrary } from "./ai-memory-library";
import type { ExternalMemory, PendingMemoryInstall } from "./types";

const PREPARE_RETRY_MS = 5 * 60_000;

export interface AiMemoryHostDeps {
  answers(url: string): Promise<boolean>;
  findExecutable(): Promise<string | null>;
  /** A release an earlier install left in the folder Cocurdex manages. */
  findManaged(): Promise<{ executable: string; version: string } | null>;
  install(): Promise<string>;
  init(executable: string, dataDir: string): Promise<void>;
  allocatePort(): Promise<number>;
  host(input: {
    executable: string;
    dataDir: string;
    port: number;
    exited(code: number | null): void;
  }): Promise<HostedAiMemory>;
}

export interface AiMemoryExternalOptions {
  settings(): MemorySettings;
  /** The data folder of the user's own ai-memory install. */
  dataDir(): string;
  userDataPath: string;
  platform: MemoryPlatform;
  env: NodeJS.ProcessEnv;
  device: string;
  startRuntime?: boolean;
  now(): Date;
  changed(): void;
  host?: Partial<AiMemoryHostDeps>;
}

interface Endpoint {
  url: string;
  dataDir: string;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Reuses the user's ai-memory (a server already answering, or an installed
 * binary and its data folder), or a release Cocurdex installed earlier.
 * Downloading the pinned release waits for the user to agree. Without a
 * running server Cocurdex hosts `ai-memory serve` on loopback while the
 * library is chosen.
 */
export class AiMemoryExternal implements ExternalMemory {
  readonly id = "ai-memory" as const;
  readonly library: AiMemoryLibrary;
  private readonly deps: AiMemoryHostDeps;
  private endpoint: Endpoint | null = null;
  private hosted: HostedAiMemory | null = null;
  private preparing: Promise<void> | null = null;
  private prepareError: string | null = null;
  private failedAt = 0;
  private wanted = false;
  private awaitingInstall = false;
  private hostedVersion: string | null = null;
  private readonly installable: boolean;
  private readonly noBuildMessage: string;

  constructor(private readonly options: AiMemoryExternalOptions) {
    const asset = aiMemoryAsset(options.platform);
    this.installable = asset !== null;
    this.noBuildMessage = `ai-memory publishes no build for ${options.platform.os} ${options.platform.arch}; install it yourself and set its server address`;
    this.deps = {
      answers: (url) => aiMemoryAnswers(url),
      findExecutable: () => lookupExecutable("ai-memory", { env: options.env }),
      findManaged: async () =>
        asset
          ? findManagedAiMemory({ userDataPath: options.userDataPath, asset })
          : null,
      install: () => {
        if (!asset) throw new Error(this.noBuildMessage);
        return installManagedAiMemory({
          userDataPath: options.userDataPath,
          asset,
          platform: options.platform.os as NodeJS.Platform,
        });
      },
      init: initAiMemoryDataDir,
      allocatePort: allocateLoopbackPort,
      host: hostAiMemory,
      ...options.host,
    };
    this.library = new AiMemoryLibrary({
      serverUrl: () => this.customUrl() ?? this.endpoint?.url ?? null,
      dataDir: () =>
        this.customUrl() ? options.dataDir() : this.activeDataDir(),
      env: options.env,
      device: options.device,
      now: options.now,
    });
  }

  private customUrl() {
    return this.options.settings().providers.aiMemory.serverUrl;
  }

  private activeDataDir() {
    return this.endpoint?.dataDir ?? this.options.dataDir();
  }

  private managesServer() {
    return (
      this.wanted && !this.customUrl() && this.options.startRuntime !== false
    );
  }

  async start() {
    this.wanted = true;
    if (!this.managesServer()) return;
    await this.prepare();
  }

  private prepare(agreed = false) {
    this.preparing ??= this.connect(agreed)
      .then(
        () => {
          this.prepareError = null;
        },
        (error: unknown) => {
          this.prepareError = errorMessage(error);
          this.failedAt = Date.now();
          throw error;
        },
      )
      .finally(() => {
        this.preparing = null;
        this.options.changed();
      });
    this.options.changed();
    return this.preparing;
  }

  // The user's own binary first, then the pinned release Cocurdex holds. A
  // download happens only once the user agreed; until then an older release
  // Cocurdex installed keeps serving.
  private async resolveExecutable(agreed: boolean) {
    const own = await this.deps.findExecutable();
    if (own) return { executable: own, own: true, version: null };
    const managed = await this.deps.findManaged();
    if (managed?.version === AI_MEMORY_VERSION) {
      return { ...managed, own: false };
    }
    if (agreed) {
      const executable = await this.deps.install();
      return { executable, own: false, version: AI_MEMORY_VERSION };
    }
    return managed ? { ...managed, own: false } : null;
  }

  private async connect(agreed: boolean) {
    if (await this.deps.answers(AI_MEMORY_DEFAULT_SERVER_URL)) {
      this.awaitingInstall = false;
      this.endpoint = {
        url: AI_MEMORY_DEFAULT_SERVER_URL,
        dataDir: this.options.dataDir(),
      };
      return;
    }
    const resolved = await this.resolveExecutable(agreed);
    if (!resolved) {
      if (!this.installable) throw new Error(this.noBuildMessage);
      this.awaitingInstall = true;
      this.failedAt = Date.now();
      return;
    }
    this.awaitingInstall = false;
    const { executable, own } = resolved;
    const dataDir = own
      ? this.options.dataDir()
      : managedAiMemoryDataDir(this.options.userDataPath);
    await this.deps.init(executable, dataDir);
    const hosted = await this.deps.host({
      executable,
      dataDir,
      port: await this.deps.allocatePort(),
      exited: () => {
        if (this.hosted !== hosted) return;
        this.hosted = null;
        this.endpoint = null;
        this.options.changed();
      },
    });
    if (!this.managesServer()) {
      await hosted.stop();
      return;
    }
    await this.hosted?.stop();
    this.hosted = hosted;
    this.hostedVersion = resolved.version;
    this.endpoint = { url: hosted.url, dataDir };
  }

  async pendingInstall(): Promise<PendingMemoryInstall | null> {
    if (!this.managesServer() || this.preparing) return null;
    const outdated =
      this.hosted !== null &&
      this.hostedVersion !== null &&
      this.hostedVersion !== AI_MEMORY_VERSION;
    if (!this.awaitingInstall && !outdated) return null;
    return {
      kind: outdated ? "update" : "install",
      version: AI_MEMORY_VERSION,
      source: AI_MEMORY_RELEASE_BASE_URL,
      location: managedAiMemoryDir(this.options.userDataPath),
    };
  }

  async installPending() {
    if (!this.managesServer()) {
      return {
        installed: false,
        message:
          "ai-memory uses the server address in its settings, so Cocurdex has nothing to install",
      };
    }
    await this.preparing?.catch(() => undefined);
    try {
      await this.prepare(true);
      return { installed: true, message: null };
    } catch (error) {
      return { installed: false, message: errorMessage(error) };
    }
  }

  private async release() {
    const hosted = this.hosted;
    this.hosted = null;
    this.hostedVersion = null;
    this.endpoint = null;
    await hosted?.stop();
  }

  async stop() {
    this.wanted = false;
    this.awaitingInstall = false;
    await this.release();
  }

  async shutdown() {
    await this.release();
  }

  async usable() {
    const available = await this.library.available();
    if (
      !available &&
      this.managesServer() &&
      !this.preparing &&
      Date.now() - this.failedAt >= PREPARE_RETRY_MS
    ) {
      this.endpoint = null;
      void this.prepare().catch(() => undefined);
    }
    return available;
  }

  async status() {
    const location = this.library.serverUrl();
    if (this.preparing) {
      return {
        id: this.id,
        available: false,
        preparing: true,
        version: null,
        location: this.customUrl() ?? null,
        error: null,
      };
    }
    try {
      const identity = await this.library.identity();
      return {
        id: this.id,
        available: true,
        preparing: false,
        version: identity?.version ?? null,
        location,
        error: null,
      };
    } catch (error) {
      const unreachable = this.managesServer() && !this.endpoint;
      return {
        id: this.id,
        available: false,
        preparing: false,
        version: null,
        location,
        error: this.awaitingInstall
          ? null
          : unreachable && this.prepareError
            ? this.prepareError
            : errorMessage(error),
      };
    }
  }

  settingsChanged(previous: MemorySettings, next: MemorySettings) {
    const before = previous.providers.aiMemory.serverUrl;
    const after = next.providers.aiMemory.serverUrl;
    if (before === after || !this.wanted) return;
    if (this.options.startRuntime === false) return;
    if (after) {
      void this.release();
      return;
    }
    this.failedAt = 0;
    void this.prepare().catch(() => undefined);
  }
}
