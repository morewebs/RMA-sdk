---
name: rma-process-plugin
description: Build an RMA Process plugin (`runtime: "process"`) - native agent tools (`tools/call`), full-stack sidebar UI or composer buttons (`ui/request` via `openremote.program.request`), local CLI/filesystem wrappers, turn and chat hooks (`chat/turn_start`, `chat/turn_end`, `chat/deleted`) for memory or added context, setup with status and action buttons, or bidirectional `chats/*` orchestration.
---

# Building an RMA Process Plugin

Read [`../rma-develop/references/contracts.md`](../rma-develop/references/contracts.md) for manifest caps, powers, and exact tool-name length budgets (`plugin.len + tool.len <= 45`).

## 1. Choose Implementation & Manifest Layout

Ship a real compiled executable inside the plugin folder (Rust with `packages/plugin-rust/crates/rma-plugin-sdk`, Go, Zig, or a bundled Node SEA binary). Bare PATH commands (`node`, `python3`) are refused at install review.

Configure `openremote.json`:
- `"api": 1`, `"runtime": "process"`.
- `"entry"` with per-OS confined paths: `"command": "bin/<name>"` plus `windows` (`bin/windows-x64/<name>.exe`), `macos` (`bin/macos/<name>`) and `linux` (`bin/linux-x64/<name>`), each an object `{"command": ...}`.
- `"powers"`: include `"run_programs"` and `"agent_tools"` when offering tools; add `"read_chats"` only if calling `chats/list` or `chats/read`; add `"network"` honestly if reaching the internet.
- `"contributes.tools"`: up to 16 tools (`snake_case`, `input_schema` with `"type": "object"`, <= 4,096 bytes, `read_only`, `timeout_secs` 1..600).
- Optional turn hooks: `"contributes.hooks": ["turn_start", "turn_end"]` (needs `entry`, implies `read_chats`), with `"requires": ["turn_hooks"]`. Beside them, `turn_command`, `turn_steer` and `turn_answer` (word `turn_kinds`) add slash commands, messages sent while the agent works, and answers to its questions.
- A plugin that keeps anything about a chat also declares `chat_deleted` and `chat_rewound` (word `chat_deleted`) and forgets it.
- Optional setup (word `plugin_setup`): `"start": "boot"`, up to 8 `contributes.actions` (buttons), and `show_when` on settings and actions. See `docs/process-plugins.md`, Setup, and `examples/12-process-setup`.
- Optional tool hooks: `session_start`, `tool_start` (may answer `{"deny":"why"}`) and `tool_end` (may answer `{"output":"..."}` and `{"context":"..."}`), with `"requires": ["tool_hooks"]`. The agent waits for the tool ones, 6s at most. `context` on a tool result is 4,000 characters for all plugins together, and `output` is ignored when `can_replace` is false (a result with a picture, for one, though Grok hides the pictures of some MCP results). Deny in `tool_start`: a late deny lets the call run, and not every call sends `tool_end`. Match the App's own tools on `tool.kind`, not on names. For one MCP tool, check for kind `mcp`, turn every `-` in `tool.name` into `_` (Codex and Pi already have), then match both `mcp__<server>__<tool>` and `<server>_<tool>` (OpenCode), written with `_` too. Read "What differs per App" in `docs/process-plugins.md` before writing a guard or shortening output. They are sent only in Claude Code, Codex (not on a ChatGPT plan), Grok (not for some users with a default agent of their own), OpenCode and Pi. `tool.input` has `path`, `command`, `url` or `pattern` only when the App's call has one, and `apply_patch` names its files inside the patch. See `docs/process-plugins.md`, Tool Hooks.
- Optional full-stack UI: add `"contributes.views"` (`place: "sidebar"`) and/or `"contributes.composer_inputs"` (each button MUST declare its own relative `entry` HTML/JS file).

## 2. Implement the JSON-RPC 2.0 Stdio Protocol (v1)

Speak newline-delimited UTF-8 JSON on stdin/stdout (no `Content-Length` headers; max 16 MiB/line; write diagnostics only to stderr or `log` notifications):
1. **`initialize`** (within 20s): store `plugin.root`, `plugin.data`, `powers`, and `settings` (includes raw secrets), then reply `{"jsonrpc":"2.0","id":<id>,"result":{"protocol":1}}`, with `"accepts":["shutdown"]` if you answer `plugin/shutdown` (both SDKs do), and `"redelivery"` in it if you tell a repeated `chat/turn_end` by its `event.id`. `plugin.shared_data` is one folder for all installs of the plugin.
2. **`settings/changed`** (notification): replace in-memory settings immediately.
3. **`tools/call`**: dispatch on `params.name` (short tool name without `<plugin>__` prefix), read `params.arguments` and `params.chat` (`id`, `workspace`, `harness`, `model`), return `{"content":[{"type":"text","text":"..."}],"isError":false}`. Use `"isError": true` for recoverable agent errors. RMA sends the notification `call/cancelled` with `{"id":<the call's id>}` when the user pressed Stop or the call timed out: stop the work, any answer is ignored. In the Node helper it aborts the `signal` a tool handler gets as its fourth argument; `rma-plugin-sdk` does not tell a running handler, so keep the work inside `timeout_secs`.
4. **`ui/request`** (60s timeout): handle `window.openremote.program.request(name, params)` from your sidebar view or composer button. Return JSON immediately for long jobs and let the UI poll.
5. **Host callbacks** (optional): send JSON-RPC requests (`chats/list`, `chats/read`, `chats/start`, `chats/prompt`, `chats/stop`) and handle `-32003` gracefully if power or project scope refuses the call.
6. **Turn hooks** (only if declared): `chat/turn_start` gets `chat`, `turn`, `text`, `origin`; answer `{"context":"..."}` or `{}` within 8s (4,000 chars per plugin, added for the App only, never shown in the chat). `chat/turn_end` gets `chat`, `turn`, `outcome`, `origin` (not null when another agent sent what `user` holds), `user`, `assistant`, `event`; answer `{}` once it is stored, which tells RMA not to send it again. `chat/deleted` and `chat/rewound` (`from_turn`) repeat until answered, so doing one twice must do no harm. Skip finding context when `can_add_context` is false. With `rma-plugin-sdk`, implement `on_turn_start`/`on_turn_end`; its serve loop is single threaded, so a slow `on_turn_end` delays the next `turn_start` past its 8s, and a running tool or `ui/request` holds up every hook, denies included. Note the work on disk and hand the slow part to a thread. In the Node helper hooks wait for neither, only for `onInitialize` and `onSettingsChanged`: return from those quickly. See `docs/process-plugins.md` and `examples/11-process-turn-memory`.
7. **Setup** (only if declared): answer `action/run` (`{"id"}`) at once with `{}` or `{"message":"..."}`, do long work in the background, and tell of it with the notification `status` (`state`, `title`, `detail`, `progress`, `link`, `actions`), at most 4 a second. Send one as the program starts, or the settings page has nothing to show.
8. **`plugin/shutdown`** (`reason`, `grace_ms`, `delete_data`): stop what you started, let go of files in the data folders, answer `{}`. RMA deletes the data folders itself.
9. **Stdin EOF**: exit cleanly with status `0` as soon as stdin closes.

## 3. Harden Subprocess & Security Boundaries

Process plugins run unsandboxed as the user under a scrubbed environment (`OPENREMOTE_PLUGIN_ID`, `OPENREMOTE_PLUGIN_ROOT`, `OPENREMOTE_PLUGIN_DATA`, plus minimal OS vars):
- Spawn external binaries directly with argv arrays - never pass agent input through a shell.
- Reject leading `-` on identifiers (branch names, host names, flag values) to prevent option injection.
- Keep trust-granting or destructive approvals (approving hooks, trusting keys, installing tools) on `ui/request` only, never exposed as an agent `tools/call`.
- Terminate child processes inside `timeout_secs`, and never log secrets to stderr or `log`.
- Remember: UI pages of a process plugin call `openremote.program.request(name, params)` and cannot call `openremote.fetch` or `openremote.chats.*` directly.

## 4. Build & Verify Before Finishing

1. Compile and stage the OS binary into the path declared in `openremote.json` with a `build.sh` that remaps local paths (as `rma-sdk init` writes it); check with `grep -a` that no user path is in the binary. Bump `version` with every shipped change, or nobody is offered the update.
2. Run `node cli/rma-sdk.mjs validate <plugin-dir>` and confirm `[PASS]`.
3. Run `node cli/rma-sdk.mjs smoke-process <plugin-dir> --tool <tool_name> [--args '<json>'] [--ui <req_name>] [--turn-start <message>] [--turn-end <reply>] [--kind command|steer|answer] [--chat-rewound <turn>] [--chat-deleted] [--action <id>] [--settings '<json>']` and confirm `[PASS]` (verifies scrubbed env, `initialize`, stdout JSON hygiene, tool/UI replies, and clean exit on stdin EOF).
