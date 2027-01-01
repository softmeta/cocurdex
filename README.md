# Windilo

English · [简体中文](README.zh-CN.md)

Windilo is a desktop-first multi-agent development workspace. Chat, terminal,
editor, and browser preview stay in one shell so you can run several AI coding
agents without losing track of which session needs you.

Pre-release. macOS is the primary platform; Windows and Linux follow.

[Documentation](https://windilo.com/docs/) ·
[Getting started](https://windilo.com/docs/getting-started/)

## Feedback

Report bugs and feature proposals through GitHub Issues (see
[SUPPORT.md](SUPPORT.md)). For informal questions and discussion, join the
[Discord server](https://discord.gg/JuRyyv5bv) or the Feishu group:

<img src="docs/assets/feishu-feedback-group-qr.png" alt="Feishu group QR code" width="240" />

### Hit a problem?

The website and documentation are still catching up with the code, so some
answers are not written down yet. If something breaks while you use Windilo,
you do not have to wait for us:

1. Clone this repository and [run Windilo from source](#run-from-source).
2. Point any AI coding agent you already use at the checkout and let it debug
   the problem. The repository is structured for agent navigation; start the
   agent in the project root and it will find its way around.
3. Open a pull request with the fix, or an issue with the agent's diagnosis if
   the fix is unclear. Maintainers review the change, adjust it when needed,
   and ship it in the next release.

## License

Windilo is **source-available** under the
[Functional Source License 1.1](LICENSE.md) (`FSL-1.1-ALv2`), which becomes
Apache-2.0 two years after each version is published.

During the FSL period, Windilo is source-available rather than OSI-approved
open-source software.

You may use, modify, and self-host Windilo, including inside a company. You
may not offer Windilo as a competing product or hosted service. The Windilo
name and marks stay with softmeta LLC.

See [LICENSE.md](LICENSE.md) for the full terms, and
[CONTRIBUTING.md](CONTRIBUTING.md) if you want to submit a change.

Security reports must follow [SECURITY.md](SECURITY.md). General support is
described in [SUPPORT.md](SUPPORT.md), and use of the Windilo name and marks is
governed by [TRADEMARKS.md](TRADEMARKS.md).
Third-party components and services remain subject to their own terms; see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Run from source

You need Node.js 24 and pnpm.

```bash
pnpm install
pnpm --filter @windilo/desktop dev
```

Install and authenticate at least one agent CLI you already use (`claude`,
`codex`, `opencode`, `grok`, and others). Windilo drives those runtimes; it
does not ship model access.

The desktop app starts a local daemon. No Windilo account is required.

## Product data

`windilo.sqlite` is the sole source of truth for app-owned Notes, Issues,
views, tags, links, and full-text search indexes. The Windilo daemon is the
only process that opens the database.

Desktop, CLI, and future integrations use the daemon API. External tools must
use the `windilo` CLI rather than reading or writing the private SQLite schema.
Markdown is an explicit import/export format, never a second writable store.

## Repository

| Path | Role |
|------|------|
| `apps/desktop` | Electron desktop app |
| `apps/cli` | `windilo` CLI |
| `packages/daemon` | Local daemon (owns SQLite and agent runtimes) |
| `packages/rpc` | Desktop/CLI ↔ daemon contract (internal; no compatibility promise yet) |
| `apps/mobile` | iOS and Android app |
| `apps/web` | Web client, reached through the relay |
| `services/relay` | Self-hostable relay that forwards end-to-end encrypted traffic |
| `services/push` | Push gateway for approvals and alerts |

The desktop works without the relay or the push gateway. Team sync and a
self-hosted control plane are planned; they will use the same source-available
terms.

User-facing docs: [windilo.com/docs](https://windilo.com/docs/) (site source
lives in the private `windilo-sites` repository).
