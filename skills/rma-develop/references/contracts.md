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

- `requires` (top level, optional): list of host feature words, today `turn_hooks`, `tool_hooks`, `harness_icon`, `chat_deleted` (also covers `chat_rewound`), `turn_kinds`, `plugin_setup` (`start`, `actions`, `show_when`, `status`, `shared_data`, `plugin/shutdown`), `wasm_hooks`, `js_hooks` and `network_hosts`. Name every word whose part you use: only `tool_hooks` covers another (`turn_hooks`). An unknown word or a wrong type is refused. Mirrored in a catalog as `metadata.openremote.requires`. Cosmetic features (a harness icon) are not listed.
- `harness.icon` (optional): `.svg` or `.png` inside the plugin folder, <= 128 KiB, PNG <= 1024 x 1024 px. Invalid falls back to the generic mark.
- Updates are offered only when `version` differs: bump it with every shipped change.

## Shipped Binaries

- `bin/windows-x64/<name>.exe`, `bin/linux-x64/<name>`, `bin/macos/<name>` (universal). Fallback `command: "bin/<name>"`; per-system overrides are objects `{ "command": ... }`.
- Build with `--remap-path-prefix` (source, cargo, rustup, target) so no local path ships. Details: `docs/marketplaces-and-testing.md`.

## Naming & Budget Caps

- Plugin `name` and `harness.id`: `^[a-z][a-z0-9-]{0,63}$`. Reserved (refused): `stage`, `claude`, `codex`, `grok`, `pi`, `opencode`, `agy`.
- `hosts` (top level, `wasm` and `js` only, needs `requires: ["network_hosts"]`): <= 16 plain `http(s)` addresses, host in full and lowercase, no wildcard, query or `..`; `localhost`, `127.0.0.1` and `[::1]` name their port; other private addresses refused. `[]` leaves only what the user typed into a `string` setting.
- `terminal_chats` (top level, boolean, no feature word): hooks and tools also reach chats in an App's own terminal once the user allows it. Such a `chat` has `terminal: true` and an id that is no UUID.
- `contributes` keys: ONLY `tools`, `composer_inputs`, `views`, `settings`, `hooks`, `start`, `actions` (`harnesses` is refused; use top-level `harness`).
- Agent tools (`process` and `wasm` only):
  - Max **16 tools** per plugin
  - Tool `name`: `^[a-z][a-z0-9_]{0,47}$`
  - Full MCP name `mcp__openremote__<plugin>__<tool>` **<= 64 chars** (`plugin.len + tool.len <= 45`)
  - `description`: 1..1,024 chars
  - `input_schema`: `"type": "object"`, <= **4,096 bytes** serialized
  - `timeout_secs`: integer `1..=600` (default `120`)
  - Combined schemas > **8 KiB** are auto-compacted into 48-byte stubs (up to 64 total) behind `plugin_tool_info`
- `hooks` (`process`; `wasm` and `js` with `wasm_hooks` or `js_hooks`; needs `entry`): any of `turn_start`, `turn_end`, `session_start`, `tool_start`, `tool_end`, `chat_deleted`, `chat_rewound`, `turn_command`, `turn_steer`, `turn_answer`, each once. `chat/turn_start` 8s for all plugins, 4,000 chars each, 8,000 together, `context` dropped when `can_add_context` is false; `chat/turn_end` 60s, `origin` not null when another agent sent the message; transcript sides cut at 100,000 chars.
  - Delivery: `chat/turn_end`, `chat/deleted` and `chat/rewound` carry `event {id, at, attempt}` and wait on disk until answered. Answer `{}` only once the work is stored. The two chat hooks repeat until answered (90 days), so handle them idempotently. A `turn_end` that reached the program repeats only if `initialize` answered `accepts: ["redelivery"]`; tell a repeat by `event.id`.
  - `chat/rewound {chat, from_turn, event}`: turns from `from_turn` on are gone and their numbers are used again, so drop what you kept for them whose `event.at` is before this event's.
  - Turn kinds (`turn_command`, `turn_steer`, `turn_answer`) add `kind` `command`, `steer` or `answer` to `turn_start`, and `parts` to `turn_end`. They need `turn_start` or `turn_end` beside them.
  - Tool hooks (`requires: ["tool_hooks"]`): `chat/session_start` 8s, answers `{context}`; `chat/tool_start` answers `{deny}`; `chat/tool_end` answers `{output, context}`; `{}` for nothing to say. The two tool requests get 6s for all plugins together, and one tool result takes 4,000 chars of context for all plugins together. Sent only in Claude Code, Codex (not on a ChatGPT plan), Grok (not for some users with a default agent of their own), OpenCode and Pi. `session_start` is only sent when the chat's agent has plugins' tools, and again after a compaction. A late deny lets the call run. Some calls send `tool_start` alone, and `can_replace` is false for more than pictures: see "What differs per App" in `docs/process-plugins.md`.
- `call/cancelled` (notification, `{"id"}` of a `tools/call`): nobody waits for that call any more. Stop the work; a late answer is ignored.
- `start` (`process` only): `"boot"`, starts the program with RMA and after a settings save.
- `actions` (`process` only, <= 8): `id` snake_case <= 48 chars; `label` 1..40; `help` and `confirm` <= 300; `danger` boolean; `show_when`. RMA sends `action/run {"id"}` (60s), answered `{}` or `{"message"}`.
- `status` (notification from the plugin): `state` (`needs_setup | working | ready | error | off`) and `title` (80 chars) required; `detail` (300), `progress` 0..1, `link {url (https), label, code}`, `actions` (declared ids). At most 4 a second.
- `plugin/shutdown {reason, grace_ms, delete_data}` only after `accepts: ["shutdown"]`: `exit` 5s, `disabled` and `updated` 15s, `removed` 60s. Without it: stdin closes, 1s, kill.
- `composer_inputs`: `id` kebab-case <= 32 chars; `label` 1..40 chars; `entry` required for `process`, optional for `js`.
- `views`: `id` kebab-case <= 32 chars; `title` 1..48 chars; `place` in `sidebar | machines | settings` (only `sidebar` renders in console).
- `settings`: `key` snake_case <= 64 chars; `type` in `string | secret | boolean | number | enum`; `secret` cannot have `default`; `sendTo` allowed only on `secret` and must name a `string` setting; `placeholder` is preserved for text/number inputs; `show_when {"key", "in": [values]}` names an `enum` or `boolean` setting with no `show_when` of its own, and a hidden setting is never missing.

## Powers

- `run_programs` (auto-implied by `process`, `harness`, Claude hooks/`.mcp.json`/`.lsp.json`)
- `read_chats` (`chats/list`, `chats/read`; auto-implied by `contributes.hooks`)
- `agent_tools` (auto-implied by `contributes.tools`; gates `chats/start`, `chats/prompt`/`steer`, `chats/stop`, harness `openremote` MCP server)
- `network` (auto-implied by a non-empty `hosts`; WASM `openremote::{http,take}`, JS `openremote.fetch`)
- `microphone` (JS `navigator.mediaDevices.getUserMedia({ audio: true })`)

## Built-In Console Icons (Case & Dashes Ignored)

`microphone`, `waveform`, `translate`, `sparkle`, `magicwand`, `notepencil`, `notebook`, `bookopen`, `listchecks`, `chatcircle`, `camera`, `image`, `paperclip`, `globe`, `code`, `terminal`, `robot`, `lightning`, `clock`, `calendar`, `chartbar`, `puzzlepiece`

## Marketplace Icon Limits

- Path in `metadata.openremote.icon` is relative to the **marketplace root**.
- PNG only, **<= 128 KiB**, **<= 1024 x 1024 px**, **<= 1 MiB** across the entire catalog.
