import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const desktopRoot = path.resolve(import.meta.dirname, "../../../apps/desktop");
const packagesRoot = path.resolve(import.meta.dirname, "../../../packages");

const packageEntries: Record<string, string> = {
  "@windilo/shared/errors": "shared/src/errors.ts",
  "@windilo/shared/node": "shared/src/node.ts",
  "@windilo/shared": "shared/src/index.ts",
  "@windilo/rpc/client": "rpc/src/client.ts",
  "@windilo/rpc/method-scopes": "rpc/src/method-scopes.ts",
  "@windilo/rpc": "rpc/src/index.ts",
  "@windilo/client-runtime": "client-runtime/src/index.ts",
  "@windilo/daemon/client": "daemon/src/client.ts",
  "@windilo/daemon/background-launch": "daemon/src/background/launch-args.ts",
  "@windilo/daemon/paths": "daemon/src/paths.ts",
  "@windilo/daemon": "daemon/src/index.ts",
  "@windilo/agent-core": "agent-core/src/index.ts",
  "@windilo/agent-adapters/desktop-provider":
    "agent-adapters/src/desktop-provider.ts",
  "@windilo/agent-adapters": "agent-adapters/src/index.ts",
  "@windilo/db": "db/src/index.ts",
  "@windilo/note-doc/bytes": "note-doc/src/bytes.ts",
  "@windilo/note-doc/preview": "note-doc/src/preview.ts",
  "@windilo/note-doc": "note-doc/src/index.ts",
};

const packageAliases = Object.entries(packageEntries).map(([find, entry]) => ({
  find: new RegExp(`^${find}$`),
  replacement: path.join(packagesRoot, entry),
}));

export default defineConfig({
  plugins: [react() as never],
  resolve: {
    alias: [
      { find: /^@\//, replacement: `${path.join(desktopRoot, "src")}/` },
      { find: /^@desktop\//, replacement: `${desktopRoot}/` },
      ...packageAliases,
    ],
  },
  test: {
    environment: "jsdom",
    pool: "vmThreads",
    vmMemoryLimit: "768MB",
    setupFiles: ["./setup.ts"],
  },
});
