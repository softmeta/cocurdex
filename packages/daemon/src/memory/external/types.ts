import type {
  MemoryEntry,
  MemoryProviderId,
  MemoryProviderInstall,
  MemoryProviderStatus,
  MemoryRecallItem,
  MemorySettings,
} from "@cocurdex/shared";
import type { MemoryProvider } from "../provider";

export type PendingMemoryInstall = Omit<MemoryProviderInstall, "deferred">;

/**
 * An external memory library the built-in store is kept in step with. The
 * built-in store always holds every memory; the library adds recall of its
 * own and whatever it offers beyond the store (sync across devices, a wiki).
 */
export interface ExternalMemory {
  readonly id: MemoryProviderId;
  /** Read and written by library sync, and asked to widen recall. */
  readonly library: MemoryProvider;
  /**
   * Prepares the library when the daemon starts or the user chooses it, from
   * what is already on this machine. It never downloads.
   */
  start(reason: "startup" | "chosen"): Promise<void>;
  /** The download the library needs before it can run or update, if any. */
  pendingInstall(): Promise<PendingMemoryInstall | null>;
  /** Downloads and sets the library up, once the user agreed to it. */
  installPending(): Promise<{ installed: boolean; message: string | null }>;
  /** The user chose another library or none. */
  stop(): Promise<void>;
  /** The daemon is exiting. */
  shutdown(): Promise<void>;
  /** Recall and sync may use the library now. */
  usable(): Promise<boolean>;
  status(
    refresh: boolean,
  ): Promise<Omit<MemoryProviderStatus, "lastSyncAt" | "install">>;
  settingsChanged(previous: MemorySettings, next: MemorySettings): void;
  /** Read-only hits from a store the user keeps outside Cocurdex. */
  referenceRecall?(input: {
    query: string;
    limit: number;
    timeoutMs: number;
  }): Promise<MemoryRecallItem[]>;
  referenceShow?(id: string, timeoutMs: number): Promise<MemoryEntry | null>;
  /** An instruction for an agent whose own setup also drives this library. */
  hostNote?(agentType: string): Promise<string | null>;
}
