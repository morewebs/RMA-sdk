# Choosing an RMA Extension Surface

RMA is designed so you can extend almost any layer without modifying the RMA app or daemon. Pick the narrowest surface that solves your problem - users review every power at install time, so sandboxed and minimal-power extensions are easier to trust and adopt.

## Quick Decision Tree

1. **Do you only need to give coding agents instructions, workflows, slash commands, or an existing MCP server?**
   - Build a **Content / Claude Plugin** (`runtime: "content"`, `.claude-plugin/plugin.json`). Zero custom code required. Note: `--plugin-dir` currently passes content plugins to Claude Code; cross-App skills live in `.agents/skills/<name>/SKILL.md`.
2. **Do you want UI inside the RMA console (a composer button or sidebar panel) talking to web APIs, the microphone, or RMA chats?**
   - Build a **JS Plugin** (`runtime: "js"`). Runs in a strict `sandbox="allow-scripts"` iframe with zero native binary distribution.
3. **Do you want to give agents fast, deterministic tools (parsing, calculations, transforms, or public HTTP API calls) with zero OS trust risk?**
   - Build a **WASM Plugin** (`runtime: "wasm"`). Runs inside the daemon's sandboxed `wasmi` interpreter - works identically on Windows, macOS, and Linux from one `.wasm` file.
4. **Do you need local filesystem access, subprocesses (`git`, `ssh`, `docker`, custom CLIs), stateful background jobs, context added to every message (turn hooks, such as memory), something the user installs or starts with a button (status and actions), OR both agent tools AND a sidebar UI?**
   - Build a **Process Plugin** (`runtime: "process"`). Runs as a compiled binary inside your plugin folder over JSON-RPC 2.0 stdio, and can also attach sandboxed `sidebar` views and `composer_inputs` that talk to your program via `openremote.program.request(name, params)`.
5. **Do you want to plug in a new coding agent CLI as a first-class RMA App?**
   - If the agent already speaks the Agent Client Protocol (ACP): drop an entry in `~/.openremote/acp-harnesses.json` (**ACP Harness** - zero code).
   - If the agent has a custom CLI/TUI/HTTP/RPC wire format: build a **Harness Plugin** (`runtime: "process"` with top-level `harness` block).
6. **Do you want an external program, CI job, custom web/mobile client, or scheduler driving RMA from outside?**
   - Use the **Local Daemon HTTP + SSE API** via `@morewebs/rma-sdk` (`RmaClient.connect()`), **Automations / Webhooks** (`POST /hooks/{id}`), or **Persistent Bots** (`SOUL.md` + `MEMORY.md` + ACL + Safety Guard).
7. **Do you want to distribute a collection of plugins with custom logos and one-click discovery?**
   - Publish a **Marketplace** (`.claude-plugin/marketplace.json`).

## Surface Comparison

| Surface | Sandbox | Runs On | Can Add Agent Tools | Can Add Console UI | Network Access | Cross-Platform Packaging |
|---|---|---|---|---|---|---|
| **JS Plugin** | Sandboxed iframe (`allow-scripts`, opaque origin) | Console | No | Sidebar views + composer buttons | `openremote.fetch` (`network` power; public internet + user-saved URLs) | Plain JS/HTML (universal) |
| **WASM Plugin** | `wasmi` interpreter (no WASI, 64 MiB RAM, 2B fuel) | Daemon | Yes (up to 16) | No | `openremote::http` (`network` power; public internet only) | Single `.wasm` file (universal) |
| **Process Plugin** | Unsandboxed (runs as user, scrubbed env) | Daemon (+ console iframe for pages) | Yes (up to 16) | Sidebar views + composer buttons via `program.request` | Unrestricted OS network (declare `network` honestly) | Per-OS binary inside plugin folder |
| **Harness Plugin** | Unsandboxed (runs as user, inherits full env) | Daemon (1 driver process per chat) | Via MCP handoff (`mcp: true`) | Model/effort/permission pickers + `/` & `@` menus | Unrestricted OS network | Per-OS binary inside plugin folder |
| **ACP Harness** | Unsandboxed child process | Daemon | Via agent's own tools | Standard RMA chat view | Agent's own network | Installed CLI on PATH or path |
| **Content Plugin** | Hooks/MCP run as user; skills/commands are Markdown | Harness CLI (Claude Code `--plugin-dir`) | Via `.mcp.json` | `/` commands & `@` agents | Depends on MCP/hooks | Plain files (universal) |
| **Daemon Client / Bot / Webhook** | Loopback Bearer token or webhook key | External process | Orchestrates chats & tools | External UI / Bots view | External process | Any language (HTTP + SSE) |

## Exact Runtime Naming Reference (RMA vs `openremote`)

RMA rebranded from OpenRemote at the product level while keeping wire identifiers stable so existing plugins and daemons never break:

| Concept | Exact Identifier RMA Reads Today |
|---|---|
| Plugin manifest | `openremote.json` |
| Repo-scoped plugin directory | `.openremote/plugins/<name>/` and `.openremote/plugins.json` |
| Daemon data directory | `~/.openremote` (override: `OPENREMOTE_DATA_DIR`) |
| Daemon port & bearer token files | `<data_dir>/mcp-port`, `<data_dir>/token` |
| JS frame global object | `window.openremote` |
| WASM import module & exports | module `"openremote"`, exports `memory`, `or_alloc`, `or_call` |
| Process plugin env vars | `OPENREMOTE_PLUGIN_ID`, `OPENREMOTE_PLUGIN_ROOT`, `OPENREMOTE_PLUGIN_DATA` |
| Manifest path substitution | `${OPENREMOTE_PLUGIN_ROOT}` |
| Agent MCP tool naming | `mcp__openremote__<plugin-name>__<tool-name>` |
| Marketplace metadata key | `metadata.openremote` (`runtime`, `powers`, `icon`) |
| Webhook header | `X-OpenRemote-Webhook-Key` (or `?key=...`) |
| ACP config file | `<data_dir>/acp-harnesses.json` |
| Turn snapshot git refs | `refs/openremote/snapshots/<chat>/<turn>` |
