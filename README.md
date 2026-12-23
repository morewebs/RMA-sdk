# rma-sdk

Everything humans and coding agents need to build on top of [RMA](https://github.com/morewebs/RMA) - plugins, sandboxed UI views, composer actions, WebAssembly tools, native process tools, custom coding-agent harnesses, ACP agents, Claude Code content packs, persistent bots, webhooks, community marketplaces, and external daemon clients.

## First Five Minutes

### 1. Install the Agent Skills (for Claude Code, Codex, Antigravity, Cursor, OpenCode, ...)

```sh
npx skills add morewebs/rma-sdk
```

Or copy `skills/` into your workspace `.agents/skills/` or `.claude/skills/`. Your coding agent immediately knows every RMA runtime contract, security rule, manifest limit, and verification step.

### 2. Scaffold a Project with the CLI

```sh
node cli/rma-sdk.mjs init js-composer my-button
node cli/rma-sdk.mjs init js-view my-panel
node cli/rma-sdk.mjs init process-fullstack my-toolset
node cli/rma-sdk.mjs init process-hooks my-memory
node cli/rma-sdk.mjs init process-setup my-local-server
node cli/rma-sdk.mjs init wasm-tools my-wasm-tools
node cli/rma-sdk.mjs init harness my-agent-harness
node cli/rma-sdk.mjs init content my-team-pack
node cli/rma-sdk.mjs init acp my-acp-agent
node cli/rma-sdk.mjs init bot my-triage-bot
node cli/rma-sdk.mjs init daemon-client my-script
node cli/rma-sdk.mjs init marketplace my-catalog
```

### 3. Validate and Smoke-Test Before Opening RMA

```sh
node cli/rma-sdk.mjs validate ./my-button
node cli/rma-sdk.mjs smoke-process ./examples/03-process-workspace-inspector --tool workspace_summary --ui status
node cli/rma-sdk.mjs smoke-process ./examples/11-process-turn-memory --turn-start "hello" --turn-end "hi" --chat-deleted
node cli/rma-sdk.mjs smoke-process ./examples/12-process-setup --action build
node cli/rma-sdk.mjs smoke-harness ./examples/05-harness-minimal
node cli/rma-sdk.mjs validate-marketplace ./examples/10-marketplace-starter/.claude-plugin/marketplace.json
node cli/rma-sdk.mjs validate-skills ./skills
```

### 4. Install Locally in RMA

Open **Plugins > Install from a file or link > Folder** in RMA and pick your plugin folder. RMA stages, validates, shows every power and contribution for approval, and pins the approved record.

---

## What Can You Build?

| Goal | Extension Surface | Runtime / Entry | Start Here |
|---|---|---|---|
| Button in every composer (dictation, prompt inserts, image attachments) | **JS Plugin** | `runtime: "js"`, `composer_inputs` | [docs/js-plugins.md](docs/js-plugins.md), [examples/01-js-prompt-templates](examples/01-js-prompt-templates) |
| Custom dark-themed sidebar panel talking to web APIs or chats | **JS Plugin** | `runtime: "js"`, `views` (`place: "sidebar"`) | [docs/js-plugins.md](docs/js-plugins.md), [examples/02-js-api-fetcher](examples/02-js-api-fetcher) |
| Sandboxed agent tools (text/JSON transforms, pure compute, public HTTP APIs) | **WASM Plugin** | `runtime: "wasm"`, `tool.wasm` | [docs/wasm-plugins.md](docs/wasm-plugins.md), [examples/04-wasm-json-tools](examples/04-wasm-json-tools) |
| Native agent tools + full-stack sidebar UI + local CLI/filesystem orchestration | **Process Plugin** | `runtime: "process"`, JSON-RPC 2.0 stdio | [docs/process-plugins.md](docs/process-plugins.md), [examples/03-process-workspace-inspector](examples/03-process-workspace-inspector) |
| Memory and context for every App: add to a message before it goes, hear what was said | **Process Plugin** | `runtime: "process"`, `contributes.hooks` | [docs/process-plugins.md](docs/process-plugins.md#turn-hooks), [examples/11-process-turn-memory](examples/11-process-turn-memory) |
| A plugin the user sets up with a button, or that looks after a local server: status, actions, start with RMA | **Process Plugin** | `runtime: "process"`, `contributes.start` and `actions` | [docs/process-plugins.md](docs/process-plugins.md#setup-status-and-actions), [examples/12-process-setup](examples/12-process-setup) |
| Add a new coding-agent CLI as a first-class RMA App | **Harness Plugin** | `runtime: "process"`, top-level `harness` block | [docs/harness-plugins.md](docs/harness-plugins.md), [examples/05-harness-minimal](examples/05-harness-minimal) |
| Add any Agent Client Protocol CLI with zero custom code | **ACP Harness** | `~/.openremote/acp-harnesses.json` | [docs/content-and-acp.md](docs/content-and-acp.md), [examples/07-acp-custom-agent](examples/07-acp-custom-agent) |
| Share reusable skills, slash commands, subagents, hooks, and MCP servers | **Content / Claude Plugin** | `runtime: "content"` + `.claude-plugin/plugin.json` | [docs/content-and-acp.md](docs/content-and-acp.md), [examples/06-content-team-pack](examples/06-content-team-pack) |
| Build external scripts, dashboards, CI runners, or alternative UIs | **Daemon HTTP/SSE API + SDK** | `@morewebs/rma-sdk` (`RmaClient.connect()`) | [docs/daemon-api-bots-automations.md](docs/daemon-api-bots-automations.md), [examples/08-daemon-automation-client](examples/08-daemon-automation-client) |
| Persistent local assistant with `SOUL.md`, `MEMORY.md`, ACLs & Safety Guard | **Persistent Bot** | `POST /bots/import` or `/bots` API | [docs/daemon-api-bots-automations.md](docs/daemon-api-bots-automations.md), [examples/09-bot-starter](examples/09-bot-starter) |
| Publish a curated plugin catalog for your team or community | **Marketplace** | `.claude-plugin/marketplace.json` | [docs/marketplaces-and-testing.md](docs/marketplaces-and-testing.md), [examples/10-marketplace-starter](examples/10-marketplace-starter) |

---

## Important Naming Note (RMA vs `openremote`)

The product is **RMA** (`rma.moreweb.space`, `@morewebs/rma`, `@morewebs/rma-sdk`), while the runtime wire protocol keeps its original `openremote` identifiers for compatibility:

- Manifest filename: `openremote.json`
- Browser frame global: `window.openremote`
- WASM import module: `"openremote"` (`or_alloc`, `or_call`)
- Process env vars: `OPENREMOTE_PLUGIN_ID`, `OPENREMOTE_PLUGIN_ROOT`, `OPENREMOTE_PLUGIN_DATA`
- Daemon data dir: `~/.openremote` (override `OPENREMOTE_DATA_DIR`), `mcp-port`, `token`
- Full MCP tool name seen by agents: `mcp__openremote__<plugin>__<tool>` (max 64 chars)

Every doc, schema, helper, and skill in this repository uses the exact names the running RMA daemon actually reads.

---

## Repository Layout

| Path | Contents |
|---|---|
| [`docs/`](docs/) | Verified reference guides for every RMA extension surface |
| [`skills/`](skills/) | 7 installable Agent Skills (`agentskills.io` standard) |
| [`cli/`](cli/) | Zero-dependency `rma-sdk` CLI (`init`, `validate`, `validate-marketplace`, `validate-acp`, `validate-skills`, `smoke-process`, `smoke-harness`) |
| [`schemas/`](schemas/) | JSON Schemas for `openremote.json`, `marketplace.json`, and `acp-harnesses.json` |
| [`packages/daemon-client/`](packages/daemon-client/) | Zero-dependency JS/TS HTTP + SSE client (`RmaClient` / `OpenRemoteClient`, `discoverDaemon()`, `parseSseStream()`) |
| [`packages/plugin-js/`](packages/plugin-js/) | Complete TypeScript declarations for `window.openremote` + DOM/composer helpers |
| [`packages/plugin-process-node/`](packages/plugin-process-node/) | Zero-dependency Node JSON-RPC & NDJSON helpers for process plugins and harness drivers |
| [`packages/plugin-rust/`](packages/plugin-rust/) | Rust workspace with `rma-plugin-sdk`, `rma-wasm-sdk`, and `rma-harness-sdk` |
| [`examples/`](examples/) | 12 runnable, validated examples (including compiled Rust process, WASM, and harness binaries) |
| [`tests/`](tests/) | Automated test suite validating CLI, helpers, schemas, skills, and examples |

## License

This SDK kit (docs, skills, CLI, schemas, helper crates, and examples) is **MIT** licensed so you can build open-source or commercial plugins freely. The RMA app and daemon themselves are licensed `Apache-2.0` since v0.6.17 (14 December 2026); releases up to v0.6.16 were `AGPL-3.0-only`.
