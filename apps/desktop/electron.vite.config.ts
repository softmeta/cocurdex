import { createRequire } from "node:module";
import path from "node:path";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";
import { viteStaticCopy } from "vite-plugin-static-copy";
import { getWorkspaceDependencyNames } from "./electron-vite-workspace-dependencies";
import { buildPolicyDefine } from "./scripts/build-policy-define.mjs";

const require = createRequire(import.meta.url);
const pdfjsDistRoot = path.dirname(require.resolve("pdfjs-dist/package.json"));
const desktopPackage = require("./package.json") as {
  dependencies?: Record<string, string>;
};
const bundledWorkspaceDependencies = getWorkspaceDependencyNames(
  desktopPackage.dependencies,
);

const sideEffectFreeWorkspaceSources = ["client-runtime", "secure-channel"].map(
  (name) => path.resolve(__dirname, "../../packages", name, "src"),
);

function sourceDirectoryPattern(root: string) {
  const escaped = root
    .split(/[\\/]/)
    .map((segment) => segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("[\\\\/]");
  return new RegExp(`^${escaped}[\\\\/]`, "i");
}

const alias = {
  "@": path.resolve(__dirname, "src"),
  "@windilo/shared/errors": path.resolve(
    __dirname,
    "../../packages/shared/src/errors.ts",
  ),
  "@windilo/shared/node": path.resolve(
    __dirname,
    "../../packages/shared/src/node.ts",
  ),
  "@windilo/shared": path.resolve(
    __dirname,
    "../../packages/shared/src/index.ts",
  ),
  "@windilo/agent-core": path.resolve(
    __dirname,
    "../../packages/agent-core/src/index.ts",
  ),
  "@windilo/agent-adapters/desktop-provider": path.resolve(
    __dirname,
    "../../packages/agent-adapters/src/desktop-provider.ts",
  ),
  "@windilo/agent-adapters": path.resolve(
    __dirname,
    "../../packages/agent-adapters/src/index.ts",
  ),
  "@windilo/deck": path.resolve(__dirname, "../../packages/deck/src/index.ts"),
  "@windilo/db": path.resolve(__dirname, "../../packages/db/src/index.ts"),
  "@windilo/note-doc/bytes": path.resolve(
    __dirname,
    "../../packages/note-doc/src/bytes.ts",
  ),
  "@windilo/note-doc/preview": path.resolve(
    __dirname,
    "../../packages/note-doc/src/preview.ts",
  ),
  "@windilo/note-doc": path.resolve(
    __dirname,
    "../../packages/note-doc/src/index.ts",
  ),
  "@windilo/daemon/background-launch": path.resolve(
    __dirname,
    "../../packages/daemon/src/background/launch-args.ts",
  ),
  "@windilo/daemon/client": path.resolve(
    __dirname,
    "../../packages/daemon/src/client.ts",
  ),
  "@windilo/daemon/paths": path.resolve(
    __dirname,
    "../../packages/daemon/src/paths.ts",
  ),
  "@windilo/product-skills": path.resolve(
    __dirname,
    "../../packages/product-skills/src/index.ts",
  ),
  "@windilo/rpc/client": path.resolve(
    __dirname,
    "../../packages/rpc/src/client.ts",
  ),
  "@windilo/client-runtime/remote-files": path.resolve(
    __dirname,
    "../../packages/client-runtime/src/remote-files.ts",
  ),
  "@windilo/client-runtime/secure-transport": path.resolve(
    __dirname,
    "../../packages/client-runtime/src/secure-transport.ts",
  ),
  "@windilo/client-runtime": path.resolve(
    __dirname,
    "../../packages/client-runtime/src/index.ts",
  ),
  "@windilo/rpc/method-scopes": path.resolve(
    __dirname,
    "../../packages/rpc/src/method-scopes.ts",
  ),
  "@windilo/rpc": path.resolve(__dirname, "../../packages/rpc/src/index.ts"),
};

export default defineConfig(({ command }) => ({
  main: {
    define: buildPolicyDefine(),
    resolve: {
      alias,
    },
    build: {
      minify: command === "build",
      externalizeDeps: {
        exclude: bundledWorkspaceDependencies,
      },
      lib: {
        entry: "electron/main.ts",
      },
      rolldownOptions: {
        output: {
          keepNames: true,
        },
      },
    },
  },
  preload: {
    resolve: {
      alias,
    },
    build: {
      isolatedEntries: true,
      minify: command === "build",
      externalizeDeps: {
        exclude: bundledWorkspaceDependencies,
      },
      rolldownOptions: {
        input: {
          preload: path.resolve(__dirname, "electron/preload.ts"),
          "browser-preload": path.resolve(
            __dirname,
            "electron/browser-preload.ts",
          ),
        },
        output: {
          format: "cjs",
          entryFileNames: "[name].cjs",
          keepNames: true,
        },
      },
    },
  },
  renderer: {
    root: ".",
    plugins: [
      react(),
      babel({ presets: [reactCompilerPreset({ target: "19" })] }),
      tailwindcss(),
      viteStaticCopy({
        targets: [
          {
            src: path.join(pdfjsDistRoot, "cmaps/*").replace(/\\/g, "/"),
            dest: "cmaps",
            rename: { stripBase: true },
          },
          {
            src: path
              .join(pdfjsDistRoot, "standard_fonts/*")
              .replace(/\\/g, "/"),
            dest: "standard_fonts",
            rename: { stripBase: true },
          },
        ],
      }),
    ],
    resolve: {
      alias,
    },
    optimizeDeps: {
      exclude: ["monaco-editor", "@monaco-editor/react"],
    },
    build: {
      minify: command === "build",
      manifest: true,
      rolldownOptions: {
        input: {
          index: "index.html",
        },
        treeshake: {
          moduleSideEffects: sideEffectFreeWorkspaceSources.map((root) => ({
            test: sourceDirectoryPattern(root),
            sideEffects: false,
          })),
          manualPureFunctions: ["console.log", "console.info", "console.debug"],
        },
      },
    },
  },
}));
