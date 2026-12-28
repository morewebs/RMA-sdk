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

When nobody waits for the call any more (the user pressed Stop, or it timed out), RMA sends a notification with the call's `id`:
```json
{"jsonrpc":"2.0","method":"call/cancelled","params":{"id":7}}
```
Stop the work. An answer that still comes is ignored. A program that does not know the notification can ignore it. It is sent for `tools/call` only.
- The Node helper gives each tool handler an `AbortSignal` as its fourth argument, `(args, params, ctx, signal)`, to pass on to `fetch`, `spawn` and the like. A call cancelled before its handler began is not run.
- `rma-plugin-sdk` handles one request at a time and does not tell a running handler, so keep the work inside `timeout_secs`. A call that waits while a handler is in a `chats/*` call is dropped, not run and not answered, if its cancel arrives in that time. Otherwise a waiting call still runs, because its cancel is read after it.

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

### 6. Calling Back Into RMA (`chats/*` and `models/*`, Plugin -> RMA)
Each call is checked against the plugin's approved install record (and project scope if project-installed); missing powers fail with JSON-RPC error `-32003`:

| Method | Required Power | Params | Result |
|---|---|---|---|
| `chats/list` | `read_chats` | `{}` | `{"chats": [{"id","title","harness","model","status","workspace","updated_at"}]}` |
| `chats/read` | `read_chats` | `{"chat": "<id>"}` | `{"text": "..."}` |
| `chats/start` | `agent_tools` | `{"harness","workspace"?,"model"?,"effort"?,"prompt"?}` | `{"chat": "<new-id>"}` |
| `chats/prompt` | `agent_tools` | `{"chat": "<id>", "text": "..."}` | `{"queued": true}` |
| `chats/stop` | `agent_tools` | `{"chat": "<id>"}` | `{"stopped": true}` |
| `models/transcribe` | `speech_to_text` | `{"audio","mime"?,"language"?,"prompt"?}` | `{"text","model"}` |
| `models/speak` | `text_to_speech` | `{"text","voice"?}` | `{"audio","mime","model"}` |
| `models/chosen` | the kind's | `{"kind": "speech_to_text"}` or `{"kind": "text_to_speech"}` | `{"model"}`: the one a call would use now |

`models/*` use the voice model the user chose in Models. `audio` is base64, up to 10 MB before encoding, because a line holds at most 16 MiB. `mime` is `audio/webm` when left out. A call can take 300 seconds. List `voice_models` in [`requires`](manifest-reference.md#requires).

## Turn Hooks

`chat/turn_start` and `chat/turn_end` are the two requests a turn hook adds to the wire protocol above.

A `process` plugin can hear of a chat's turns, in every App:

```json
"contributes": { "hooks": ["turn_start", "turn_end"] }
```

- Besides `turn_start` and `turn_end` there are the [tool hooks](#tool-hooks). Each name is listed once. `wasm`, `js` and `content` plugins are refused.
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
The `rma-plugin-sdk` serve loop is **single threaded**: it does not read the next line until the current handler returns. A `turn_end` that takes 20 seconds to save somewhere also delays the next `turn_start` past its 8 seconds, so that message goes without context, and tool calls wait behind it too. Put slow work on your own thread and return at once, as [`examples/11-process-turn-memory`](../examples/11-process-turn-memory) does. A handler written directly against the wire has the same property if it reads and handles one line at a time.

In the Node helper, hooks wait for no tool, `ui/request` or other hook, so they may overlap all of these. They do wait for `onInitialize` and `onSettingsChanged`, so return from those two quickly and start slow work without awaiting it. Tools and ui requests run one at a time, each after the settings that came before it. Settings can change while one runs. Code that blocks the event loop, such as `execFileSync`, still holds up everything.

Try both hooks without RMA:
```sh
node cli/rma-sdk.mjs smoke-process ./my-plugin --turn-start "what did we decide?" --turn-end "We chose SQLite."
```

## Tool Hooks

A `process` plugin can also hear of each tool the agent uses, stop a call, and change what the agent reads of a result:

```json
"requires": ["tool_hooks"],
"contributes": { "hooks": ["session_start", "tool_start", "tool_end"] }
```

All three are sent only in Claude Code, Codex (not on a ChatGPT plan), Grok, OpenCode and Pi (0.99 or later). No other App sends them, `session_start` included. Some Grok chats send none of them either: see [What differs per App](#what-differs-per-app). Declaring one implies `read_chats`. A chat that is already open gets them with its next message.

A hook can only stop a call. It can never approve one: a call you say nothing about still asks the user whatever it would have asked.

### `chat/session_start` (RMA -> Plugin, 8s)
Sent once per conversation, before the message that is first to go to it, and again after a compaction. It is only sent when the chat's agent really has plugins' tools:
```json
{"jsonrpc":"2.0","id":30,"method":"chat/session_start","params":{
  "chat":{"id":"uuid","workspace":"/repo","harness":"claude","model":null},"source":"startup"
}}
```
`source` is `startup`, `resume` (the chat was there before the plugin, or before RMA restarted), `clear` or `compact`. Reply `{"context":"..."}` or `{}`. The text travels with that message as `turn_start` context does, with the same limits.
- It counts as delivered once the App took the message. If the user stops it first, you are asked again with the next one.
- A message your plugin sends itself (`chats/start`, `chats/prompt`) does not ask it. You are asked with the next message you did not send.
- After a compaction in the middle of a turn, the text goes with the next tool result when a plugin on the chat declares `tool_end`, and otherwise with the next message. It never goes into a subagent's result.

### `chat/tool_start` (RMA -> Plugin, 6s)
```json
{"jsonrpc":"2.0","id":31,"method":"chat/tool_start","params":{
  "chat":{"id":"uuid","workspace":"/repo","harness":"codex","model":null},
  "turn":3,"call":"call_1",
  "tool":{"name":"exec_command","kind":"shell","input":{"command":"npm test"}}
}}
```
`name` is the App's own. `kind` is the same in every App: `shell`, `read`, `search`, `fetch`, `edit`, `mcp` or `other`. `input` is what the App sent, with `command`, `path`, `url` and `pattern` under those names. A field is there only when the App's call has one: `path` for a `read` or `edit` that names one file, `command` for `shell`, and so on. `apply_patch` names its files inside the patch text, so a rule on `path` alone misses them. `tool.agent` (`{"id","type"}`) is set for a subagent's call in every App that says so. Reply `{"deny":"why"}` to stop the call, and the agent reads your reason, or `{}`.

### `chat/tool_end` (RMA -> Plugin, 6s)
The same, with `"output":"..."`, `"is_error":false` and `"can_replace":true`. `output` is always a string, `""` when the App gave none. `can_replace` is `false` for a result with anything other than text, such as a picture (Grok [hides some](#what-differs-per-app)), and `output` then holds only its text parts, and for a result whose text RMA does not find, which comes as JSON. Some Apps have [more such cases](#what-differs-per-app). Reply with any of:
- `{"output":"..."}`: the agent reads this in the output's place. Ignored when `can_replace` is `false`.
- `{"context":"..."}`: the agent reads this after the result, as a text of its own. It works when `can_replace` is `false` too. One result takes **4,000 characters** for all plugins together, `session_start` text delivered there included.

The chat still shows the user the tool's own output, never your replacement or your note.

With several plugins, each reads the output the one before it left.

- All plugins together get **6 seconds** a call. The agent waits, so answer fast. A late or failed reply is dropped and the call goes on as it was.
- Do not shorten an `other` tool's output unless you know the tool: skills and tool lookups are instructions the agent needs whole.

### What differs per App

For a plugin that guards calls, in every App:
- Deny in `tool_start`. Every call that sends hooks sends that one, but not every call sends `tool_end`.
- A deny that comes after the 6 seconds, or an error in its place, lets the call run. With `rma-plugin-sdk` a running tool or `ui/request` [holds up the hooks](#slow-work-and-turn_end), so keep those short. In the Node helper only a slow `onInitialize` or `onSettingsChanged` does, or code that blocks the event loop.
- For the App's own tools, go by `tool.kind` and `tool.input`, not by `tool.name`. To pick out one MCP tool, check for kind `mcp`, turn every `-` in `tool.name` into `_`, then match both forms the table lists, `mcp__<server>__<tool>` and `<server>_<tool>`, written with `_` too. Codex and Pi have already turned them, so a rule for `mcp__my-server__drop-table` never matches there.
- In Grok, all three hooks and your plugin's own tools need the agent file RMA writes for the chat. RMA cannot write it for some users who have a default agent of their own. In their Grok chats no call is checked and nothing can be denied.

| App | MCP call's `name` | Calls without `tool_end` | `can_replace` is also `false` for | How the agent calls your own tool |
|---|---|---|---|---|
| Claude Code | `mcp__<server>__<tool>` | none | failed calls; output longer than 8 MB, of which you get the head; Glob and the default Grep, whose files come one name per line | `mcp__openremote__<plugin>__<tool>` |
| Codex | `mcp__<server>__<tool>`, with `_` for `-` | none | calls made by the agent's own script, whose `call` starts with `exec-` | as in Claude Code, with `_` for `-` |
| Grok | `mcp__<server>__<tool>`, with the inner arguments as `input` | none | nothing more, but see the note on pictures below | `openremote__<plugin>-<tool>` through `use_tool` |
| OpenCode | `<server>_<tool>` | calls made inside an `execute` script | failed calls, where a `context` goes at the end of the error's text | `tools.openremote["<plugin>__<tool>"]` inside `execute` |
| Pi | `mcp__<server>__<tool>`, with `_` for `-` | calls made inside a codemode script | nothing more | as in Claude Code, with `_` for `-` |

- **Codex:** a replacement would make the agent's script fail, so there only a `context` reaches the agent. Most current Codex models work only through such scripts, so their output is not shortened. An empty replacement becomes `(no output)`.
- **OpenCode:** the agent calls MCP tools from an `execute` script, which is itself a call of kind `other` with a `tool_end` of its own.
- **Grok, pictures:** Grok takes the pictures off some MCP results before RMA sees them. `can_replace` is then `true`, and a replacement drops the pictures.
- **Grok, your own tools:** a Grok chat cannot ask the user, so a tool that is not marked `read_only` runs only in the auto and bypass permission modes. In the others RMA refuses the call with a reason the agent reads, and sends no `chat/tool_start` for it.
- **`session_start`:** a Pi without MCP gets none.

Try them without RMA:
```sh
node cli/rma-sdk.mjs smoke-process ./my-plugin --session-start startup --tool-start "npm test" --tool-end "ok 1"
```

## Security Best Practices (Follow Worktrunk & SSH Patterns)

Because process plugins run unsandboxed as the user:
- Never invoke a shell (`sh -c`, `cmd /C`) with agent-supplied arguments. Spawn executables directly with explicit argv arrays.
- Validate user/agent identifiers strictly (reject leading `-` so arguments cannot smuggle CLI flags).
- Keep destructive or trust-granting actions (like approving hooks or trusting SSH host keys) on `ui/request` (human-only), never on `tools/call` (agent-callable).
- Always finish work and kill child subprocesses inside your tool's `timeout_secs`, and stop on [`call/cancelled`](#3-toolscall-rma---plugin-timeout_secs-default-120s--max-600s) when your program can read it.

## Smoke Testing

```sh
node cli/rma-sdk.mjs validate ./my-plugin
node cli/rma-sdk.mjs smoke-process ./my-plugin --tool workspace_summary --ui status
```
