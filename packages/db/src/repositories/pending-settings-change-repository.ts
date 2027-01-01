import type { PendingSettingsChangeRecord } from "@windilo/shared";

export interface PendingSettingsChangeRepository {
  list(): Promise<PendingSettingsChangeRecord[]>;
  add(change: PendingSettingsChangeRecord): Promise<void>;
  delete(id: string): Promise<void>;
}
