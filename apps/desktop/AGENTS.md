# Cocurdex desktop

Rules for `apps/desktop`, in addition to the repository root `AGENTS.md`.

`apps/desktop/src` is the shared renderer for both the Electron app and the daemon-served web client (`packages/daemon/src/web-assets.ts`, `lib/web-host-bridge.ts`).

## Development and verification

- For new `t("...")` calls, run `pnpm --filter @cocurdex/desktop i18n:extract`, fill `en-US` and `zh-CN`, then run `i18n:types`, `i18n:lint`, and `pnpm exec biome check --write apps/desktop/src/i18n`.
- Start or restart the dev app yourself when verification needs it (`pnpm --filter @cocurdex/desktop dev:inspect` rebuilds `prepare:cli` and spawns the rebuilt daemon, required after main, preload, or daemon edits, or when HMR misses CSS/renderer updates). Stop only the exact `dev:inspect`/`dev` PID tree, relaunch detached to a persistent log file, wait for CDP, and report the log path.
- Attach over CDP yourself to inspect console logs, DOM, layout, and screenshots (`.agents/skills/debug-desktop`); detach and restore state when finished.
- Never share the user's dev profile (`Cocurdex-dev`), CDP port 9222, or another checkout's Vite server in automated checks. Give each isolated instance a short `COCURDEX_USER_DATA_PATH` under `os.tmpdir()` (macOS socket paths cap at 103 bytes), a free `COCURDEX_REMOTE_DEBUGGING_PORT`, and its own `electron-vite dev` server (handled automatically by the scenario launcher). Stop `--keep` or superseded instances when done.
- CI checks startup chunk size against `apps/desktop/startup-budget.json` (`pnpm --filter @cocurdex/desktop check:startup-bundle` after build; `--update` only for justified growth). When touching startup paths, compare `pnpm --filter @cocurdex/desktop perf:startup` (`--onboarding` for first run) before and after.

## Public entries, heavy dependencies, and cycles

- Barrels are external interfaces; files in the same domain import siblings via relative paths. Re-export explicitly by name (`noReExportAll` is enforced by Biome) with `type` on type-only exports, and keep executable code, side effects, tests, and CSS out of barrels. Main, preload, and renderer never share a barrel.
- `components/ui/index.ts` re-exports UI primitives except lazy-only heavy wrappers (`Slider` is imported directly from `@/components/ui/slider` so rolldown keeps it out of the startup chunk). Keep heavy editors, terminals, diff/tree renderers, highlighters, charts, and PDF modules behind feature subentries (for example `@/components/markdown-body-editor`) or `lazyComponent` wrappers (`*-lazy.tsx` from `@/lib`), never `React.lazy` / `Suspense` (blocked by Biome because React's 300 ms fallback throttle delays first reveal).
- Register routinely opened lazy views in `app/layout/app-shell/idle-preload.ts` (never `import()` barrels in `main.tsx`). Invert startup dependencies on heavy modules via events (`lib/theme-events.ts`).
- Keep feature dependencies one-way (`pnpm --filter @cocurdex/desktop lint:cycles`); coordinate across features in `app/layout` or a higher feature, and never import `@/app/layout` from `features/*`.

## Host integration and UI structure

- Component layers: `components/ui/` holds shadcn / Base UI primitives (no product logic); `components/app/` holds shared app wrappers; `components/chat/` and `features/*` hold domain UI. Semantic colors, typography, and radii live in `styles/theme-tokens.css` and `styles/theme-tailwind.css`. Write Tailwind classes inline on JSX elements (`biome-plugins/no-hoisted-class-names.grit` rejects hoisted `*ClassName` variables outside lookup tables).
- Gate host-specific features on `desktopApi.capabilities` (`HostCapabilities`: `fileManager`, `nativeDirectoryDialog`, `terminal`, `browserView`), never platform or user-agent checks, hiding unavailable actions or falling back to daemon RPCs (such as `fs.listDirectories`). Respect browser-reserved shortcuts and narrow viewport widths in the web client, and verify changes in both Electron and browser hosts.
- Windows are frameless on all platforms: macOS draws traffic lights at top-left (`TITLEBAR_LEADING_RESERVE`, `html[data-traffic-lights]`) and Windows/Linux draw caption buttons at top-right (`--titlebar-controls-inset`). Full-window surfaces and secondary windows with hidden title bars must clear both regions and leave a drag strip (`AppWindowOverlayHeader` from `@/components/app`, with `app-no-drag` on interactive children).
- Secondary windows opened by the renderer must be tracked by channel/id, closed only by matching id on unmount, timeout, or open failure, and survive React StrictMode's mount-unmount-mount cycle via deferred close; mirror the contract in `lib/web-host-bridge.ts`.
- Scenario scripts (`tests/scenarios/lib/locate.mjs`) locate controls by accessible role and i18n name, and entity rows by domain attributes (`data-session-id`, `data-issue-id`, `data-note-id`, `data-item-path`); reserve `data-testid` for non-semantic surfaces like canvases.

## React hooks and effects

- Place `useEffect`, `useLayoutEffect`, and `useInsertionEffect` inside custom `use*` hooks imported under their own names (`biome-plugins/no-effect-outside-hooks.grit`). Derive values during render instead of syncing state in effects.
- The renderer uses the React Compiler: never read mutable module state or refs during render (`cache.get(id)`, `ref.current`), or the compiler will memoize stale output; expose external mutable state via `useSyncExternalStore`.
- Fetch request/response data with `swr` (`useSWR` with `{ dedupingInterval: 0 }` for local daemon RPCs, `useSWRImmutable` for on-demand remote queries), keeping keys and hooks in `*-queries.ts` and updating cache via `mutate`. Daemon-pushed state stays in jotai or `useSyncExternalStore` stores. Keep previous or cached data mounted across view switches (`idle-preload.ts`, `keepAlive` layers, row hover prefetch) so transitions do not flash blank frames (`tests/scenarios/app-navigation.mjs`).
- Keep `.tsx` component modules as clean Vite Fast Refresh boundaries: export only components and `type` exports from `.tsx` files, placing hooks, atoms, and helpers in sibling `.ts` modules (leave upstream `components/ui` exports like `buttonVariants` as-is).
