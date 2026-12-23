# Process Plugins (`runtime: "process"`)

Process plugins are native programs shipped inside your plugin folder that RMA runs on demand and talks to over newline-delimited **JSON-RPC 2.0 on stdin/stdout**. They are the powerhouse runtime: one plugin can expose up to 16 MCP agent tools, run full-stack sidebar UI views and composer buttons via `ui/request`, invoke local CLIs or filesystems, and even start/read/steer/stop RMA chats. It can also declare [turn hooks](#turn-hooks) to add context to messages and hear what was said.

Working examples & SDKs:
- Full-stack Rust example: [`examples/03-process-workspace-inspector`](../examples/03-process-workspace-inspector)
- Turn hooks in Rust: [`examples/11-process-turn-memory`](../examples/11-process-turn-memory)
- Rust crate: [`packages/plugin-rust/crates/rma-plugin-sdk`](../packages/plugin-rust/crates/rma-plugin-sdk)
- Node helper (for prototyping or Node SEA packaging): [`packages/plugin-process-node`](../packages/plugin-process-node)

## Entry Point & Packaging Rules

```json
{
  "api": 1,
  "name": "workspace-inspector",
  "runtime": "process",
  "entry": {
    "command": "bin/workspace-inspector",
    "args": ["--root", "${OPENREMOTE_PLUGIN_ROOT}"],
    "windows": { "command": "bin/windows-x64/workspace-inspector.exe", "args": [] },
    "macos": { "command": "bin/macos/workspace-inspector", "args": [] },
    "linux": { "command": "bin/linux-x64/workspace-inspector", "args": [] }
  },
  "powers": ["run_programs", "agent_tools"]
}
```

- **No bare PATH commands**: `"command": "node"` or `"python3"` is refused at install review. The executable must be a real file inside the plugin folder (checked after resolving symlinks/junctions). Ship compiled Rust/Go/C/Zig binaries, Node SEA single-file executables, or per-OS launchers inside `bin/`.
- **Platform overrides**: optional `windows`, `macos`, and `linux` keys override `command`/`args` on that OS. Each is an object with its own `command` (a bare string is refused), and the top-level `command` is still required as the fallback. The program for the user's current OS must exist at install time.
- **Layout, local paths and versions**: see [Shipping per-platform binaries](marketplaces-and-testing.md#shipping-per-platform-binaries).

## Lifecycle & Scrubbed Environment

- **Lazy start**: one process per installed plugin per machine, started on the first `tools/call`, `ui/request` or turn hook (never at boot or install).
- **Required settings gate**: if any setting has `"required": true` and is unset, RMA fails the call before starting your binary and tells the user which setting to configure.
- **Scrubbed environment**: RMA clears the daemon environment and passes only a small OS allowlist (`PATH`, `HOME`, `USER`, `TMPDIR`, `LANG`, Windows system paths, etc.) plus:
  - `OPENREMOTE_PLUGIN_ID` (`name@marketplace` or `name@marketplace~<project>`)
  - `OPENREMOTE_PLUGIN_ROOT` (plugin install directory; also the process `cwd`)
  - `OPENREMOTE_PLUGIN_DATA` (private owner-only persistent data directory for your plugin)
- **Settings & secrets arrive over JSON-RPC**, never in env vars or argv.
- **Shutdown contract**: **when stdin closes (EOF), exit promptly with code 0.** RMA closes stdin when the plugin is disabled, updated, removed, or the daemon exits.
- **Crash backoff**: if a binary exits within 60s of starting, RMA backs off restarts (1s, 2s, 4s ... up to 60s).
- **Stdout vs stderr**: stdout MUST contain ONLY UTF-8 JSON-RPC lines (max 16 MiB per line, `\n` delimited, no `Content-Length` headers). Anything written to stderr appears in daemon logs prefixed with `plugin <id>:` (truncated at 2,000 chars).

## Wire Protocol (Version 1)

### 1. `initialize` (RMA -> Plugin, 20s timeout)
```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{
  "protocol":1,
  "openremote":"0.6.13",
  "plugin":{"id":"my-plugin@local","name":"my-plugin","version":"0.1.0","root":"...","data":"...","scope":"machine"},
  "powers":["run_programs","agent_tools"],
  "settings":{"prefix":"ok","api_key":"secret-value"},
  "platform":"windows"
}}
```
Reply:
```json
{"jsonrpc":"2.0","id":1,"result":{"protocol":1}}
```

### 2. `settings/changed` (RMA -> Plugin, notification)
```json
{"jsonrpc":"2.0","method":"settings/changed","params":{"settings":{"prefix":"new"}}}
```

### 3. `tools/call` (RMA -> Plugin, `timeout_secs` default 120s / max 600s)
The agent invokes `mcp__openremote__<plugin>__<tool>`; your process receives the short `<tool>` name:
```json
{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{
  "name":"workspace_summary",
  "arguments":{"path":"/repo"},
  "chat":{"id":"uuid","workspace":"/repo","harness":"claude","model":"claude-sonnet-4-6"}
}}
```
Reply with an MCP tool result (`text` and/or base64 `image` content items):
```json
{"jsonrpc":"2.0","id":7,"result":{
  "content":[{"type":"text","text":"3 directories, 12 files"}],
  "isError":false
}}
```
Use `"isError": true` for tool-level errors the agent should recover from, or a JSON-RPC `error` (`-32601`, `-32602`, `-32000`) for protocol/internal failures.

### 4. `ui/request` (RMA -> Plugin, 60s timeout)
Triggered when your sidebar view or composer button calls `window.openremote.program.request(name, params)` (routed through `POST /plugins/{id}/request`):
```json
{"jsonrpc":"2.0","id":12,"method":"ui/request","params":{"name":"inspect","params":{"path":"/repo"}}}
```
Reply with any JSON value in `result`. For work lasting longer than 60 seconds, start a background job in your process, return a job ID immediately, and let the UI poll status.

### 5. `log` (Plugin -> RMA, notification)
```json
{"jsonrpc":"2.0","method":"log","params":{"level":"info","message":"indexed 42 files"}}
```
Never log secrets.

### 6. Calling Back Into RMA (`chats/*`, Plugin -> RMA)
Each call is checked against the plugin's approved install record (and project scope if project-installed); missing powers fail with JSON-RPC error `-32003`:

| Method | Required Power | Params | Result |
|---|---|---|---|
| `chats/list` | `read_chats` | `{}` | `{"chats": [{"id","title","harness","model","status","workspace","updated_at"}]}` |
| `chats/read` | `read_chats` | `{"chat": "<id>"}` | `{"text": "..."}` |
| `chats/start` | `agent_tools` | `{"harness","workspace"?,"model"?,"effort"?,"prompt"?}` | `{"chat": "<new-id>"}` |
| `chats/prompt` | `agent_tools` | `{"chat": "<id>", "text": "..."}` | `{"queued": true}` |
| `chats/stop` | `agent_tools` | `{"chat": "<id>"}` | `{"stopped": true}` |

## Turn Hooks

`chat/turn_start` and `chat/turn_end` are the two requests a turn hook adds to the wire protocol above.

A `process` plugin can hear of a chat's turns, in every App:

```json
"contributes": { "hooks": ["turn_start", "turn_end"] }
```

- The only names are `turn_start` and `turn_end`, each listed once. `wasm`, `js` and `content` plugins are refused.
- A plugin that declares a hook needs an `entry`, and declaring one implies `read_chats`: the install review says it reads chats. An update that adds a hook is called out like a new power.
- Add `"requires": ["turn_hooks"]` so a catalog can say the plugin [needs a newer RMA](manifest-reference.md#requires).
- An RMA without turn hooks refuses the plugin at review with `contributes.hooks is not something this OpenRemote knows`.

### `chat/turn_start` (RMA -> Plugin, 8s)
Sent before a message that opens a turn goes to the App:
```json
{"jsonrpc":"2.0","id":20,"method":"chat/turn_start","params":{
  "chat":{"id":"uuid","workspace":"/repo","harness":"claude","model":null},
  "turn":3,"text":"what the user wrote","origin":null
}}
```
`origin` is set when another agent sent the message: `{"kind":"agent","chat":"<id>","title":"..."}`, plus `report` or `note` set to `true` for a worker's report to its lead. `chat.harness` is the App's id.

Reply with text to add, or `{}`:
```json
{"jsonrpc":"2.0","id":20,"result":{"context":"Last week we chose SQLite for this project."}}
```
- RMA appends it to the message the App receives, inside `<rma-plugin-context plugin="name">`. It is never stored or shown in the chat.
- All plugins together get **8 seconds**, including the time to start a program that is not running. A late or failed reply is dropped and the message goes without it. A program that was still starting carries on, ready for the next turn.
- Each plugin gets at most **4,000 characters**, all plugins together 8,000 (4,000 for Apps that take the prompt on the command line).
- Not sent for `/` commands, empty text, or a message folded into a running turn.
- Interrupting or stopping while hooks run sends nothing. A chat's messages keep their order, so the next one waits.

### `chat/turn_end` (RMA -> Plugin, 60s, reply ignored)
Sent after a turn closes, without holding anything up:
```json
{"jsonrpc":"2.0","id":21,"method":"chat/turn_end","params":{
  "chat":{"id":"uuid","workspace":"/repo","harness":"claude","model":null},
  "turn":3,"outcome":"completed","origin":null,
  "user":"what the user wrote","assistant":"what the agent replied"
}}
```
`outcome` is `completed`, `interrupted` or `failed`. `user` and `assistant` are the stored transcript, so RMA's own notes and other plugins' context are not in them; each side is cut at 100,000 characters (as is `text` above). `origin` is `null` when the user wrote the message; when another agent sent it, it is the same object as in `turn_start`, so do not record `user` as the user's words then. Turns that start with `/`, or where nothing was said, are not sent. Answer `{}`.

### Where hooks do not run
Hooks run on the machine that runs the chat, only for plugins that apply to that chat. They are not sent for chats driven in an App's own terminal, for replies to an agent's questions, or at the Direct integration level.

### Slow work and `turn_end`
The `rma-plugin-sdk` serve loop is **single threaded**: it does not read the next line until the current handler returns. A `turn_end` that takes 20 seconds to save somewhere also delays the next `turn_start` past its 8 seconds, so that message goes without context, and tool calls wait behind it too. Put slow work on your own thread and return at once, as [`examples/11-process-turn-memory`](../examples/11-process-turn-memory) does. A handler written directly against the wire has the same property if it reads and handles one line at a time. The Node helper runs `onTurnStart` and `onTurnEnd` without queueing later messages behind them, so those two may overlap.

Try both hooks without RMA:
```sh
node cli/rma-sdk.mjs smoke-process ./my-plugin --turn-start "what did we decide?" --turn-end "We chose SQLite."
```

## Security Best Practices (Follow Worktrunk & SSH Patterns)

Because process plugins run unsandboxed as the user:
- Never invoke a shell (`sh -c`, `cmd /C`) with agent-supplied arguments. Spawn executables directly with explicit argv arrays.
- Validate user/agent identifiers strictly (reject leading `-` so arguments cannot smuggle CLI flags).
- Keep destructive or trust-granting actions (like approving hooks or trusting SSH host keys) on `ui/request` (human-only), never on `tools/call` (agent-callable).
- Always finish work and kill child subprocesses inside your tool's `timeout_secs`.

## Smoke Testing

```sh
node cli/rma-sdk.mjs validate ./my-plugin
node cli/rma-sdk.mjs smoke-process ./my-plugin --tool workspace_summary --ui status
```
