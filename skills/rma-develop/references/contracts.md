# RMA Wire Contracts, Limits & Gotchas

Single source of truth for exact runtime identifiers and validation bounds checked by the RMA daemon.

## Wire Identifiers (Product = RMA, Wire = `openremote`)

- Manifest: `openremote.json` (`"api": 1`)
- Browser frame bridge: `window.openremote` (`version: 1`)
- Process env vars: `OPENREMOTE_PLUGIN_ID`, `OPENREMOTE_PLUGIN_ROOT`, `OPENREMOTE_PLUGIN_DATA`
- Manifest placeholder: `${OPENREMOTE_PLUGIN_ROOT}`
- WASM module imports: `"openremote"` (`log`, `http`, `take`); required exports: `memory`, `or_alloc`, `or_call`
- Daemon data dir: `~/.openremote` (`OPENREMOTE_DATA_DIR`), files `mcp-port` and `token`
- Repo-scoped plugins: `.openremote/plugins/<name>/` and `.openremote/plugins.json`
- ACP config: `<data_dir>/acp-harnesses.json`
- Webhook header: `X-OpenRemote-Webhook-Key` (or query `?key=<secret>`)

## Requirements & Versions

- `requires` (top level, optional): list of host feature words, today `turn_hooks`, `tool_hooks` and `harness_icon`. An unknown word or a wrong type is refused. Mirrored in a catalog as `metadata.openremote.requires`. Cosmetic features (a harness icon) are not listed.
- `harness.icon` (optional): `.svg` or `.png` inside the plugin folder, <= 128 KiB, PNG <= 1024 x 1024 px. Invalid falls back to the generic mark.
- Updates are offered only when `version` differs: bump it with every shipped change.

## Shipped Binaries

- `bin/windows-x64/<name>.exe`, `bin/linux-x64/<name>`, `bin/macos/<name>` (universal). Fallback `command: "bin/<name>"`; per-system overrides are objects `{ "command": ... }`.
- Build with `--remap-path-prefix` (source, cargo, rustup, target) so no local path ships. Details: `docs/marketplaces-and-testing.md`.

## Naming & Budget Caps

- Plugin `name` and `harness.id`: `^[a-z][a-z0-9-]{0,63}$`. Reserved (refused): `stage`, `claude`, `codex`, `grok`, `pi`, `opencode`, `agy`, `kilo`, `muse`, `freehand`.
- `contributes` keys: ONLY `tools`, `composer_inputs`, `views`, `settings`, `hooks` (`harnesses` is refused; use top-level `harness`).
- Agent tools (`process` and `wasm` only):
  - Max **16 tools** per plugin
  - Tool `name`: `^[a-z][a-z0-9_]{0,47}$`
  - Full MCP name `mcp__openremote__<plugin>__<tool>` **<= 64 chars** (`plugin.len + tool.len <= 45`)
  - `description`: 1..1,024 chars
  - `input_schema`: `"type": "object"`, <= **4,096 bytes** serialized
  - `timeout_secs`: integer `1..=600` (default `120`)
  - Combined schemas > **8 KiB** are auto-compacted into 48-byte stubs (up to 64 total) behind `plugin_tool_info`
- `hooks` (`process` only, needs `entry`): any of `turn_start`, `turn_end`, `session_start`, `tool_start`, `tool_end`, each once. `chat/turn_start` 8s for all plugins, 4,000 chars each, 8,000 together; `chat/turn_end` 60s, reply ignored, `origin` not null when another agent sent the message; transcript sides cut at 100,000 chars.
  - Tool hooks (`requires: ["tool_hooks"]`): `chat/session_start` 8s, answers `{context}`; `chat/tool_start` answers `{deny}`; `chat/tool_end` answers `{output, context}`; `{}` for nothing to say. The two tool requests get 6s for all plugins together, and one tool result takes 4,000 chars of context for all plugins together. Sent only in Claude Code, Codex (not on a ChatGPT plan), Grok (not for some users with a default agent of their own), OpenCode and Pi. `session_start` is only sent when the chat's agent has plugins' tools, and again after a compaction. A late deny lets the call run. Some calls send `tool_start` alone, and `can_replace` is false for more than pictures: see "What differs per App" in `docs/process-plugins.md`.
- `call/cancelled` (notification, `{"id"}` of a `tools/call`): nobody waits for that call any more. Stop the work; a late answer is ignored.
- `composer_inputs`: `id` kebab-case <= 32 chars; `label` 1..40 chars; `entry` required for `process`, optional for `js`.
- `views`: `id` kebab-case <= 32 chars; `title` 1..48 chars; `place` in `sidebar | machines | settings` (only `sidebar` renders in console).
- `settings`: `key` snake_case <= 64 chars; `type` in `string | secret | boolean | number | enum`; `secret` cannot have `default`; `sendTo` allowed only on `secret` and must name a `string` setting; `placeholder` is preserved for text/number inputs.

## Powers

- `run_programs` (auto-implied by `process`, `harness`, Claude hooks/`.mcp.json`/`.lsp.json`)
- `read_chats` (`chats/list`, `chats/read`; auto-implied by `contributes.hooks`)
- `agent_tools` (auto-implied by `contributes.tools`; gates `chats/start`, `chats/prompt`/`steer`, `chats/stop`, harness `openremote` MCP server)
- `network` (WASM `openremote::{http,take}`, JS `openremote.fetch`)
- `microphone` (JS `navigator.mediaDevices.getUserMedia({ audio: true })`)
- `speech_to_text`, `text_to_speech` (`js` and `process` only; the user's voice models, `requires: ["voice_models"]`: JS `openremote.models.*`, process `models/*`)

## Built-In Console Icons (Case & Dashes Ignored)

`microphone`, `waveform`, `translate`, `sparkle`, `magicwand`, `notepencil`, `notebook`, `bookopen`, `listchecks`, `chatcircle`, `camera`, `image`, `paperclip`, `globe`, `code`, `terminal`, `robot`, `lightning`, `clock`, `calendar`, `chartbar`, `puzzlepiece`

## Marketplace Icon Limits

- Path in `metadata.openremote.icon` is relative to the **marketplace root**.
- PNG only, **<= 128 KiB**, **<= 1024 x 1024 px**, **<= 1 MiB** across the entire catalog.
