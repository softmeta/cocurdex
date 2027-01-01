import type { SavedHost } from "@windilo/client-runtime";

export function hostAddress(host: SavedHost) {
  return new URL(host.baseUrl).host;
}
