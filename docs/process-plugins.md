# Process Plugins (`runtime: "process"`)

Process plugins are native programs shipped inside your plugin folder that RMA runs on demand and talks to over newline-delimited **JSON-RPC 2.0 on stdin/stdout**. They are the powerhouse runtime: one plugin can expose up to 16 MCP agent tools, run full-stack sidebar UI views and composer buttons via `ui/request`, invoke local CLIs or filesystems, and even start/read/steer/stop RMA chats. It can also declare [turn hooks](#turn-hooks) to add context to messages and hear what was said.

Working examples & SDKs:
- Full-stack Rust example: [`examples/03-process-workspace-inspector`](../examples/03-process-workspace-inspector)
- Turn and chat hooks in Rust: [`examples/11-process-turn-memory`](../examples/11-process-turn-memory)
- Status and actions in Rust: [`examples/12-process-setup`](../examples/12-process-setup)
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

- **Lazy start**: one process per installed plugin per machine, started on the first `tools/call`, `ui/request`, hook or action. Nothing starts at install. Only two things start it at boot: [`"start": "boot"`](#setup-status-and-actions), and an [event still waiting for its answer](#delivery).
- **Required settings gate**: if any setting has `"required": true` and is unset, RMA fails the call before starting your binary and tells the user which setting to configure. A setting hidden by its [`show_when`](manifest-reference.md#show_when) is never missing.
- **Scrubbed environment**: RMA clears the daemon environment and passes only a small OS allowlist (`PATH`, `HOME`, `USER`, `TMPDIR`, `LANG`, Windows system paths, etc.) plus:
  - `OPENREMOTE_PLUGIN_ID` (`name@marketplace` or `name@marketplace~<project>`)
  - `OPENREMOTE_PLUGIN_ROOT` (plugin install directory; also the process `cwd`)
  - `OPENREMOTE_PLUGIN_DATA` (private owner-only persistent data directory for your plugin)
  - for a plugin with `contributes.start`: `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` and `NO_PROXY`. A proxy's address can hold a password, so the review says so. Any other plugin makes these a setting.
- **Settings & secrets arrive over JSON-RPC**, never in env vars or argv.
- **Shutdown contract**: **when stdin closes (EOF), exit promptly with code 0.** RMA closes stdin when the plugin is disabled, updated, removed, or the daemon exits. It kills a program that is still there a second later, unless the program accepts [`plugin/shutdown`](#7-pluginshutdown-rma---plugin), which gives it longer.
- **Crash backoff**: if a binary exits within 60s of starting, RMA backs off restarts (1s, 2s, 4s ... up to 60s).
- **Stdout vs stderr**: stdout MUST contain ONLY UTF-8 JSON-RPC lines (max 16 MiB per line, `\n` delimited, no `Content-Length` headers). Anything written to stderr appears in daemon logs prefixed with `plugin <id>:` (truncated at 2,000 chars).

## Wire Protocol (Version 1)

### 1. `initialize` (RMA -> Plugin, 20s timeout)
```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{
  "protocol":1,
  "openremote":"0.6.13",
  "plugin":{"id":"my-plugin@local","name":"my-plugin","version":"0.1.0","root":"...","data":"...","shared_data":"...","scope":"machine"},
  "powers":["run_programs","agent_tools"],
  "settings":{"prefix":"ok","api_key":"secret-value"},
  "platform":"windows"
}}
```
Reply:
```json
{"jsonrpc":"2.0","id":1,"result":{"protocol":1,"accepts":["redelivery","shutdown"]}}
```
- `accepts` is optional. `redelivery`: a `chat/turn_end` may be sent again after it was already written to you, because you tell a repeat by its `event.id`. `shutdown`: you answer [`plugin/shutdown`](#7-pluginshutdown-rma---plugin). Both SDKs accept `shutdown` for you. For `redelivery`, set `acceptsRedelivery: true` in the Node helper, or return `true` from `accepts_redelivery` in Rust.
- `data` is this install's own folder. `shared_data` (feature word `plugin_setup`) is one folder for every install of the plugin on this computer, so a plugin installed for three projects can keep one server there. Several programs may use it at once: lock what must not be shared. It goes only with the last install.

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

### 6. Calling Back Into RMA (`chats/*`, Plugin -> RMA)
Each call is checked against the plugin's approved install record (and project scope if project-installed); missing powers fail with JSON-RPC error `-32003`:

| Method | Required Power | Params | Result |
|---|---|---|---|
| `chats/list` | `read_chats` | `{}` | `{"chats": [{"id","title","harness","model","status","workspace","updated_at"}]}` |
| `chats/read` | `read_chats` | `{"chat": "<id>"}` | `{"text": "..."}` |
| `chats/start` | `agent_tools` | `{"harness","workspace"?,"model"?,"effort"?,"prompt"?}` | `{"chat": "<new-id>"}` |
| `chats/prompt` | `agent_tools` | `{"chat": "<id>", "text": "..."}` | `{"queued": true}` |
| `chats/stop` | `agent_tools` | `{"chat": "<id>"}` | `{"stopped": true}` |

### 7. `plugin/shutdown` (RMA -> Plugin)
Sent before your program is stopped, if its `initialize` answer accepts `shutdown`:
```json
{"jsonrpc":"2.0","id":21,"method":"plugin/shutdown","params":{"reason":"removed","grace_ms":60000,"delete_data":false}}
```

| `reason` | When | `grace_ms` |
|---|---|---|
| `exit` | RMA is exiting. All plugins share this time. | 5,000 |
| `disabled` | The user turned the plugin off. | 15,000 |
| `updated` | Another version, or a restart, replaces this program. | 15,000 |
| `removed` | The user removed the plugin. | 60,000 |

- Answer `{}` once you are done. RMA then closes stdin, and kills the program if it is still there when `grace_ms` is over, exit included.
- `delete_data` is true only with `removed`, when the user chose to delete what the plugin kept. RMA deletes `data` itself, and `shared_data` with the last install. Stop whatever has files open there, and delete what you keep elsewhere.
- A plugin with `contributes.start` that is not running is started to be told of `disabled` and `removed`, since what it started may still run.
- A crash or a power cut sends nothing, so keep what matters on disk as you go.
- Handlers: `onShutdown` in the Node helper, `on_shutdown` in Rust. Without one, the SDK answers `{}`. In Rust it waits for the request being handled.

## Setup: Status and Actions

A plugin that has to be set up, or that looks after something, can say how it is going and offer buttons on its settings page (feature word `plugin_setup`):

```json
"requires": ["plugin_setup"],
"contributes": {
  "start": "boot",
  "actions": [
    { "id": "install", "label": "Install", "show_when": { "key": "server", "in": ["local"] } },
    { "id": "wipe", "label": "Delete memory", "confirm": "Delete it all? This can't be undone.", "danger": true }
  ]
}
```

- `"start": "boot"` starts the program about 5 seconds after RMA, and again when the user saves its settings. The plugin must be on and have its required settings.
- [Manifest rules](manifest-reference.md#contributesstart-and-contributesactions-process-only) for both, and for [`show_when`](manifest-reference.md#show_when).

### `status` (Plugin -> RMA, notification)
```json
{"jsonrpc":"2.0","method":"status","params":{
  "state":"working","title":"Installing","detail":"Python packages","progress":0.4,
  "link":{"url":"https://example.com/device","label":"Sign in","code":"ABCD"},
  "actions":["cancel"]
}}
```
- `state` (`needs_setup`, `working`, `ready`, `error` or `off`) and `title` are required. `title` is cut at 80 characters, `detail` at 300. `progress` is 0 to 1. `link.url` must be https, and `link.code` is a code to type there.
- `actions` are ids from `contributes.actions` that belong to this moment. They show beside the status, whatever their `show_when` says.
- Each one replaces the last. RMA takes at most 4 a second and keeps the newest. It is forgotten when the program stops, and asking for it never starts the program: send one as you start.
- `ctx.status({...})` in the Node helper; `host.status(&status)` in a Rust handler, and `send_status(&status)` from any thread.

### `action/run` (RMA -> Plugin, 60s)
```json
{"jsonrpc":"2.0","id":22,"method":"action/run","params":{"id":"install"}}
```
Sent when the user pressed the button, and confirmed it if it has a `confirm`. Answer `{}` or `{"message":"a line for the user"}`. An error's message is shown as the reason it failed. Long work answers at once, goes on in the background, and tells the rest through `status`. The program is started if it is not running.

Handlers: `actions: { install: (ctx) => ... }` in the Node helper, where an action waits for no tool, and `on_action` in Rust, where it waits for the request being handled.

Try it without RMA, with values for the settings that have no default:
```sh
node cli/rma-sdk.mjs smoke-process ./my-plugin --action install --settings '{"server":"local"}'
```

## Turn Hooks

`chat/turn_start` and `chat/turn_end` are the two requests a turn hook adds to the wire protocol above.

A `process` plugin can hear of a chat's turns, in every App:

```json
"contributes": { "hooks": ["turn_start", "turn_end"] }
```

- Besides `turn_start` and `turn_end` there are the [turn kinds](#turn-kinds), the [chat hooks](#chat-hooks) and the [tool hooks](#tool-hooks). Each name is listed once. `wasm` and `js` plugins can declare hooks too, with the feature words `wasm_hooks` and `js_hooks`. `content` plugins are refused.
- A plugin that declares a hook needs an `entry`, and declaring one implies `read_chats`: the install review says it reads chats. An update that adds a hook is called out like a new power.
- Add `"requires": ["turn_hooks"]` so a catalog can say the plugin [needs a newer RMA](manifest-reference.md#requires).
- An RMA without turn hooks refuses the plugin at review with `contributes.hooks is not something this OpenRemote knows`.

### `chat/turn_start` (RMA -> Plugin, 8s)
Sent before a message that opens a turn goes to the App:
```json
{"jsonrpc":"2.0","id":20,"method":"chat/turn_start","params":{
  "chat":{"id":"uuid","workspace":"/repo","harness":"claude","model":null},
  "turn":3,"text":"what the user wrote","origin":null,
  "kind":"message","can_add_context":true
}}
```
`kind` is `message` unless you also declare a [turn kind](#turn-kinds). `can_add_context` is false when this App cannot take context with this input: what you answer is dropped, so skip the work of finding it. An older RMA sends neither field. `origin` is set when another agent sent the message: `{"kind":"agent","chat":"<id>","title":"..."}`, plus `report` or `note` set to `true` for a worker's report to its lead. `chat.harness` is the App's id.

Reply with text to add, or `{}`:
```json
{"jsonrpc":"2.0","id":20,"result":{"context":"Last week we chose SQLite for this project."}}
```
- RMA appends it to the message the App receives, inside `<rma-plugin-context plugin="name">`. It is never stored or shown in the chat.
- All plugins together get **8 seconds**, including the time to start a program that is not running. A late or failed reply is dropped and the message goes without it. A program that was still starting carries on, ready for the next turn.
- Each plugin gets at most **4,000 characters**, all plugins together 8,000 (4,000 for Apps that take the prompt on the command line).
- Not sent for empty text. A `/` command, a message sent into a running turn and an answer to a question are sent only to a plugin that declares that [turn kind](#turn-kinds).
- Interrupting or stopping while hooks run sends nothing. A chat's messages keep their order, so the next one waits.

### `chat/turn_end` (RMA -> Plugin, 60s)
Sent after a turn closes, without holding anything up:
```json
{"jsonrpc":"2.0","id":21,"method":"chat/turn_end","params":{
  "chat":{"id":"uuid","workspace":"/repo","harness":"claude","model":null},
  "turn":3,"outcome":"completed","origin":null,
  "user":"what the user wrote","assistant":"what the agent replied",
  "event":{"id":"uuid","at":1766500000000,"attempt":1}
}}
```
`event.id` names this one turn end, the same each time it is sent; `at` is when the turn closed, in milliseconds since 1970, which can be long before it arrives; `attempt` counts from 1. An older RMA sends no `event`. `turn` is not unique: a chat that is rewound uses its numbers again. `outcome` is `completed`, `interrupted` or `failed`. `user` and `assistant` are the stored transcript, so RMA's own notes and other plugins' context are not in them; each side is cut at 100,000 characters (as is `text` above). `origin` is `null` when the user wrote the message; when another agent sent it, it is the same object as in `turn_start`, so do not record `user` as the user's words then. `user` is empty for a turn the App began by itself, such as when a background command finished. Turns a `/` command opened are sent only to a plugin that declares `turn_command`, and turns where nothing was said are never sent.

Answer `{}` once you have stored what you need: that answer is what tells RMA not to send it again. See [Delivery](#delivery).

### Turn kinds
Three more names (feature word `turn_kinds`). They are not requests of their own: each adds a kind of input to `chat/turn_start`, `chat/turn_end` or both, whichever you declare beside it. One of those two must be there.

| Hook | `kind` | What it adds |
|---|---|---|
| `turn_command` | `command` | A slash command that carries words for the agent: a skill, a custom command, a built-in such as `/review`. One that only drives the App (`/clear`, `/compact`, `/model`) is never told. |
| `turn_steer` | `steer` | A message sent into a turn that is running. |
| `turn_answer` | `answer` | An answer to a question the agent asked, or a yes or no to its plan. A skipped question and a tool's approval are never told. |

`chat/turn_start` gets one more field for two of them:
```json
{"kind":"command","text":"/review the diff","can_add_context":true,
 "command":{"name":"review","args":"the diff"}}

{"kind":"answer","text":"Which db?\nPostgres","can_add_context":true,
 "question":{"tool":"AskUserQuestion","items":[{"question":"Which db?","answers":["Postgres"]}]}}
```
- An answer the App marks as secret has `"answers":[]` and `"secret":true`, and is not in `text`.
- A steered message waits 2 seconds at most, and an answer does not wait at all. Context that comes later goes with the turn's next tool result, or is dropped when there is none.
- A message sent just as a turn ends opens the next turn instead. It may then be told twice, as `steer` and as `message`.

`chat/turn_end` gets `kind` (`message` or `command`: what opened the turn) and `parts`, what went to the agent in order:
```json
{"kind":"message","parts":[
  {"kind":"message","text":"set up the database","origin":null},
  {"kind":"answer","question":"Which db?","text":"Postgres","origin":null},
  {"kind":"steer","text":"use port 5433","origin":null}
]}
```
Together the parts are cut at 100,000 characters. `user` and `assistant` stay as they are, so answers are in `parts` alone. A secret answer has `"text":""` and `"secret":true`.

Try one without RMA with `--kind command`, `--kind steer` or `--kind answer` beside `--turn-start` or `--turn-end`.

### Where hooks do not run
Hooks run on the machine that runs the chat, only for plugins that apply to that chat. Nothing is sent at the Direct integration level, except [`chat/deleted`](#chat-hooks).

### Chats in an App's own terminal
With `"terminal_chats": true` at the top of `openremote.json`, `chat/turn_start`, `chat/turn_end` and your tools can also reach chats the user has in an App's own terminal. They reach none until the user turns that on for your plugin, and an update never turns it on. No feature word: an older RMA only stays silent about those chats.
- `chat` then holds `"terminal":true`, and `chat.id` starts with `native-` and is no UUID. Take ids as plain text.
- What arrives depends on the App. Grok cannot take context with a prompt there, so `can_add_context` is false.
- Such a chat sends no tool hooks, no `chat/deleted` and no `chat/rewound`.

### Slow work and `turn_end`
The `rma-plugin-sdk` serve loop is **single threaded**: it does not read the next line until the current handler returns. A `turn_end` that takes 20 seconds to save somewhere also delays the next `turn_start` past its 8 seconds, so that message goes without context, and tool calls wait behind it too. Note the turn on disk, return, and do the slow part on your own thread: returning before it is on disk loses the turn if the program stops. [`examples/11-process-turn-memory`](../examples/11-process-turn-memory) only writes a small file, so it does that before it returns. A handler written directly against the wire has the same property if it reads and handles one line at a time.

In the Node helper, hooks, actions and `plugin/shutdown` wait for no tool, `ui/request` or other hook, so they may overlap all of these. They do wait for `onInitialize` and `onSettingsChanged`, so return from those two quickly and start slow work without awaiting it. Tools and ui requests run one at a time, each after the settings that came before it. Settings can change while one runs. Code that blocks the event loop, such as `execFileSync`, still holds up everything.

Try both hooks without RMA:
```sh
node cli/rma-sdk.mjs smoke-process ./my-plugin --turn-start "what did we decide?" --turn-end "We chose SQLite."
```

## Chat Hooks

What to forget (feature word `chat_deleted` for both):

```json
"requires": ["turn_hooks", "chat_deleted"],
"contributes": { "hooks": ["turn_end", "chat_deleted", "chat_rewound"] }
```

### `chat/deleted` (RMA -> Plugin, 60s)
The user deleted a chat your plugin had heard of:
```json
{"jsonrpc":"2.0","id":24,"method":"chat/deleted","params":{
  "chat":{"id":"uuid","workspace":"/repo","harness":"claude","model":null},
  "deleted_at":1766500000000,
  "event":{"id":"uuid","at":1766500000000,"attempt":1}
}}
```
- Answer `{}` once it is done, or safely noted for later. An error, or no answer, has it sent again.
- No `chat/turn_end` of that chat comes after it. Its `workspace` may be gone by now.
- Only a real deletion sends it. Archiving a chat, moving it, or signing out does not. A private chat can only be archived, so it never sends one.

### `chat/rewound` (RMA -> Plugin, 60s)
The user took a chat back to before one of its turns. The same, with `"from_turn":3` in place of `deleted_at`: that turn and every later one are gone. The next turn takes the number, so drop what you kept for turns from `from_turn` on whose `event.at` is before this event's.

Handlers: `onChatDeleted` and `onChatRewound` in the Node helper, `on_chat_deleted` and `on_chat_rewound` in Rust. A throw or an `Err` has it sent again. Without a handler the SDK answers `{}`, and RMA takes that as done.

### Delivery
`chat/turn_end`, `chat/deleted` and `chat/rewound` are written to disk before they are sent. They outlive a crash of your program or of RMA, and a plugin that is turned off for a while. The other hooks are asked once.

| | Sent again | Given up after |
|---|---|---|
| `chat/deleted`, `chat/rewound` | Until answered with a result, at pauses that grow to an hour. Declaring the hook says a repeat does no harm. | 90 days |
| `chat/turn_end` | If it never reached your program. Once it did, only if you accept [`redelivery`](#1-initialize-rma---plugin-20s-timeout). | 8 tries or 14 days |

- One chat's events come in order. Different chats' may come side by side.
- A repeat has the same `event.id` and the next `attempt`. There is no exactly-once: a program that stops between its work and its answer is asked again.
- A turn cut off by a crash of RMA is sent as `interrupted` after the restart.
- The errors `-32601` and `-32602` end a `chat/turn_end`.
- At most 1,000 events wait for one plugin; the oldest go first. Removing the plugin drops them.

Try both without RMA. Each is sent twice:
```sh
node cli/rma-sdk.mjs smoke-process ./my-plugin --turn-end "We chose SQLite." --chat-rewound 1 --chat-deleted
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
