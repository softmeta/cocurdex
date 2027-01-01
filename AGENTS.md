# Cocurdex

## Working principles

- Use English for code, documentation, and commit messages.
- macOS, Windows, and Linux are equally supported release platforms. Design, implement, and verify every change for all three; see [Cross-platform](#cross-platform).
- Reason from first principles and propose the soundest solution, stating plainly where and why you disagree with a suggestion. Treat reference implementations as evidence rather than templates: adopt a design or library only when it fits this product's constraints (agents and people as equal users, every client, all three platforms, long-lived local data).
- Fix root causes and remove obsolete internal paths. Released contracts — persisted data, settings, and the `cocurdex` CLI commands, flags, and output that scripts and product skills depend on — change only additively or with a migration. Add other compatibility layers only when explicitly requested.
- Move large or binary data by streaming with on-demand reads (for example HTTP `Range`), never as base64 or whole-file RPC payloads, and avoid buffering whole files or duplicating large payloads across processes.
- A desktop change to a product behavior that mobile also shows (session modes, transcript states and labels, composer and message actions, assistant and chat threads, settings a phone user needs) ships the mobile counterpart in the same PR. Put shared derivation and formatting in `@cocurdex/client-runtime` or `@cocurdex/shared`. Leave desktop-only capabilities on desktop and note why in the PR; when unclear, ask the user.
- Work autonomously: run builds, dev restarts, daemon rebuilds, CDP checks, CLI calls, and PR checks yourself. Ask the user only for product decisions (via the structured question tool with concrete options and your recommendation first, or as an issue labeled `decision` via `/cocurdex-decide` if it can wait) or actions requiring credentials, interactive logins, or physical devices.
- Write only code and tests. Do not write READMEs, design docs, ADRs, glossaries, or guides. Reserve code comments and JSDoc for tool-required directives and short explanations of external protocol or CLI constraints next to the affected adapter (citing the upstream spec or issue). Agent instruction files (`AGENTS.md`, skills) may be maintained.
- Prefer the latest stable dependencies passing pnpm's minimum release age (widen ranges rather than adding `minimumReleaseAgeExclude`, and revert entries added by scaffolders). When a platform such as Expo pins `react-native` and `react`, use the versions pinned by the latest stable SDK. Pre-commit blocks `pnpm-lock.yaml` commits unless `COCURDEX_ALLOW_LOCKFILE_CHANGE=1` is set; review the lockfile diff, `allowBuilds`, and `pnpm run audit:deps` before committing.

## Cross-platform

Handle macOS, Windows, and Linux explicitly whenever touching processes, shells, signals, paths, permissions, line endings, or packaging.

- Spawn third-party executables through `spawnCommand` from `@cocurdex/agent-adapters` (cross-spawn) with argument arrays, never shell strings, so Windows `.cmd`/`.bat` shims and `PATHEXT` work.
- Stop process trees with `killProcessTree` (`taskkill /T /F` on Windows; graceful stop -> SIGTERM -> tree kill on POSIX) instead of `child.kill()`.
- Use `node:path`, case-aware path helpers, `os.homedir()`, `os.tmpdir()`, and the app's user-data path; never hardcode `/`, `~`, `HOME`, or `/tmp`, and tolerate `\r\n` in tool output.
- Do not depend on POSIX-only tools (`which`, `ps`, `unzip`, `bash`, GNU flags) without a cross-platform fallback. Prefer pure functions parameterized by `platform` so Windows and Linux logic is unit-testable on any host.

## Git and branches

Never edit or commit on `main`. Create a branch before the first edit (`git branch <name> && git checkout <name> && git branch -f main <original-commit>` if work already landed locally). Never push to `main` or rewrite its history.

Reuse the current non-`main` branch unless its PR has already merged or the user asks for a new branch. Keep one open PR per line of work (`gh pr list --state open --author @me` before creating a new branch from `main`) and fold follow-up fixes into it.

Land changes through a PR and merge queue (`gh pr merge <n>`). Clear every review thread first (fix it, or reply with a reason and resolve it). Do not merge `main` into a branch just to update it; merge `main` only when `gh pr view --json mergeStateStatus` reports `DIRTY` (do not rebase or force-push shared branches). Release tags on `main` are pushed only on explicit release requests (`.agents/skills/cocurdex-release`).

When review bots comment on a PR, handle all open threads in one batch before pushing. Change code only for concrete reproducible defects (adding a regression assertion when valuable); reply to false positives or speculative notes with the rationale, resolve them, and record recurring false-positive causes in `.cursor/BUGBOT.md`.

CI fingerprints the tree excluding `AGENTS.md`, `CLAUDE.md`, root `*.md`, `docs/`, Markdown under `.agents/`, `.claude/`, and `.cursor/`, and the desktop `version` field. Matching fingerprints skip already-verified jobs. Android mobile e2e runs on PRs without blocking merge; iOS flows run locally on Apple Silicon (`apps/mobile/AGENTS.md`). Queue PRs once required checks pass, and inspect any later mobile failure log to fix on the branch or in a follow-up.

## Architecture: daemon, host, and clients

Reusable product capabilities belong in `packages/daemon`, exposed through `@cocurdex/rpc`. Desktop-only host APIs use Electron IPC.

| Layer | Responsibilities |
| --- | --- |
| Daemon | Sessions, worktrees, notes, issues, providers, agent roles, product settings, permissions, plan approvals, headless workspace Git/filesystem operations, and all SQLite persistence. |
| Shared contracts | Types and invariants in `@cocurdex/shared`; named product RPC methods in `@cocurdex/rpc`. Do not add product behavior to `storage.call`. |
| Electron host (`apps/desktop/electron`) | Windows, menus, native dialogs, system appearance/fonts, protocols, BrowserView, PTY, `BrowserWindow`-bound file watching, updates, and thin `requestDaemon(...)` forwarding. |
| Hosted services (`services/*`, Go) | Relay and push gateway. They never read end-to-end encrypted content. |
| Clients (desktop/web renderer, mobile app, CLI) | UI and navigation orchestration over daemon contracts; no duplicate business protocols or client-owned product policies. |

Capabilities needed by the CLI must live in the daemon, not IPC.

The daemon serves remote principals (paired devices, web client) as well as the local user. Every filesystem-touching RPC must check the caller's principal in the daemon handler before touching disk: non-local principals may access only real paths inside registered workspaces (checking the existing parent directory on writes), covered by a test verifying refusal outside workspaces.

Right-panel features (files, Git, notes, issues, decks, browser, PDF, terminal) are agent-native: capabilities people use in the UI should also be exposed through the `cocurdex` CLI and product skills over the same daemon RPC, unless a host limitation prevents it (note any exception in the PR).

## Individuals and organizations

Cocurdex serves individuals, teams, and enterprises from one product. The local single-user loop must keep working offline, without an account.

- Use "organization" and "member" for people. "Team" means a group of agents, and "workspace" means a local project; do not reuse either for a company.
- New tables holding content that people may share carry `space_id` (default `local`), as notes and issues do. Record who acted, and keep the person distinct from the agent acting for them.
- Authorize every non-local request in the handler, against the caller and the specific record, not only its method scope. Test refusal across spaces.
- Keep provider keys, local paths, and personal assistant data (memory, private sessions) out of shared spaces unless the user shares them explicitly.
- Organization policy may narrow what a member or agent can do, never widen it. Audit access, permission, and policy changes without logging content or secrets.

## Data compatibility

Persisted user data outlives any single release. Never delete, recreate, or rewrite a database on version changes.

- Migrate `cocurdex.sqlite` forward in `packages/db/src/migrations.ts`, bumping `CURRENT_SCHEMA_VERSION` and adding a value-preserving step to `MIGRATION_STEPS` (add and backfill columns before dropping old ones).
- Treat persisted JSON columns (`provider_snapshot_json`, `attachments_json`, `origin_json`, workflow artifacts) as versioned data: read old shapes, or migrate stored values in the same release.
- Keep `getDefaultUserDataPath()` and `DATABASE_FILENAME` stable across channels and flavors.
- Recreate only a file missing the `COCU` marker after moving it to `.bak-<timestamp>`. Refuse databases with a newer schema version without modifying them.
- Pre-migration snapshots (`cocurdex.sqlite.pre-migration-<timestamp>`) keep the newest snapshot and up to three total once older than 14 days.
- Cover each migration with a test seeding the previous schema and asserting that sessions, workspaces, messages, notes, and issues survive.

## Verification and tests

After edits, run applicable checks in order:

1. For new `t("...")` calls, run the app's i18n chain (`apps/desktop/AGENTS.md`, `apps/mobile/AGENTS.md`) and fill `en-US` and `zh-CN`. Resolve conflicts in generated i18n files by rerunning the chain.
2. When touching `theme-preset.css` or `theme-tokens.css`, run `pnpm --filter @cocurdex/mobile generate:theme-colors`.
3. Run scoped TypeScript checks on affected packages.
4. Run `pnpm exec biome check --write <changed-files>` (or `git diff --check` for Markdown-only changes).

Testing conventions:

- Guard real business behavior, state transitions, persistence/protocol boundaries, and likely regressions. Do not commit source-text grep tests, trivial pass-through/lookup-table tests, or one-off styling/spacing assertions.
- Assert errors by structured field (`ReasonError.reason` / `DaemonClientError.reason`, Node `code`, or injected error identity), never by message text (`no-message-text-assertions` biome plugin).
- Tests live under root `tests/`: `tests/unit/<package>` (`@cocurdex/unit-<package>`), `tests/e2e`, `tests/scenarios`, and shared `tests/harness` (`@cocurdex/test-harness`). Keep e2e-only helpers in `tests/e2e/helpers`. Import tested packages via public entries, `*/testing`, or `@cocurdex/<package>/internal/<path>` (`@/` and `@desktop/` in desktop tests) — never relative paths into `packages/*/src` (enforced in prod by biome). Resolve runtime source paths via `createRequire(import.meta.url).resolve(...)`. Use `createTempDirs()` from `@cocurdex/test-fixtures/temp-dirs` with `afterAll` cleanup instead of `os.tmpdir()` / `mkdtemp`.
- Turborepo (`turbo.json`) runs `--affected` with task-level inputs. Desktop-build-backed tasks (`@cocurdex/e2e#test:desktop`, `@cocurdex/scenarios#test:ui`, `@cocurdex/desktop#check:startup-bundle`) depend on `@cocurdex/desktop#build` and `^transit`; run them via `pnpm exec turbo run <task>`. Any test package that reads, spawns, or builds another workspace package must declare it in `dependencies`. Confirm `turbo.json` or test dependency edits with `TURBO_SCM_BASE=HEAD pnpm exec turbo run <task> --affected --dry=json`.
- `tests/e2e` (`pnpm --filter @cocurdex/e2e test`) runs the real daemon and CLI against an isolated `COCURDEX_USER_DATA_PATH` with no real LLMs, network, keychain, or UI assertions. Build-backed desktop e2e lives in `tests/e2e/desktop/` (`pnpm exec turbo run test:desktop --filter @cocurdex/e2e`, or `COCURDEX_DESKTOP_PACKAGED=1`).
- Agent runs in tests use `tests/harness/helpers/llm-stub.ts` driving the real Pi adapter; do not add test-only adapters or daemon hooks. Shared synthetic data comes from `tests/harness/fixture-db/recipe.ts` (`installFixtureDb`, `openScenarioApp(args, { fixtureDb: true })`, or `--fixture-db`) using synthetic identities (`example.invalid` only).
- `tests/scenarios` drives the desktop UI over CDP using `tests/scenarios/lib` (`daemon-rpc.mjs`, `navigate.mjs`, `appearance.mjs`, `locate.mjs`). `COCURDEX_SCENARIO_RENDERER=built` runs against `apps/desktop/out` (as in CI), `--port <port>` attaches to a running app, `--keep` leaves the instance up (`stop-instance.mjs` stops it), and `pnpm test:ui` runs scenarios against a shared isolated instance (`--isolated` per scenario).

## Verifying user-facing changes

Verify user-facing changes end-to-end yourself on every affected client (desktop over CDP and web client in a browser per `apps/desktop/AGENTS.md`; mobile on simulator/emulator per `apps/mobile/AGENTS.md`). Isolate automated instances with separate userData paths, ports, and dev servers so concurrent agents and worktrees do not collide. Attach to the user's running app only for read-only real-data checks (or restore state afterward). Run at most 5 concurrent instances, and stop every process tree you started (by PID) as soon as you finish with it.

## Code structure and imports

- Colocate feature components, hooks, utilities, types, and fixtures; move shared code to `packages/*` rather than importing across `apps/*`.
- Expose narrow `index.ts` / `index.tsx` public entries. Use `@/*` across desktop features, `@cocurdex/*` across packages, and relative imports within a feature; never import `packages/*/src/*` or `apps/*/src/*`.
- Desktop-specific rules live in `apps/desktop/AGENTS.md`.
- Mobile-specific rules live in `apps/mobile/AGENTS.md`.

## Product knowledge and skills

- PRDs, specs, notes, and issues live only in `cocurdex.sqlite`, accessed via the `cocurdex` CLI (`/cocurdex-note`, `/cocurdex-issue`, `/cocurdex-decide`, `/cocurdex-team`, `/cocurdex-script-run`, `/cocurdex-deck`, `/cocurdex-persona`, `/cocurdex-settings`, `/cocurdex-skills`). Never open the SQLite file directly or write notes/issues into the workspace.
- Product skills live in `packages/product-skills` (`PRODUCT_SKILL_NAMES` in `packages/product-skills/src/manifest.ts`), symlinked from `.agents/skills` and `.claude/skills`. Repository-only development skills (`cocurdex-<topic>`, plus `shadcn` and `debug-desktop`) live as directories in `.agents/skills` linked from `.claude/skills` and stay out of `PRODUCT_SKILL_NAMES`.
- Product skills are part of the CLI contract: update affected `packages/product-skills/skills/cocurdex-*` skills in the same PR whenever CLI commands, flags, outputs, or underlying daemon capabilities change.
