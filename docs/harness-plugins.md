# Custom Harness Plugins (`harness` Block)

A harness plugin adds any coding agent CLI, API agent, or custom runtime to RMA as a first-class App - complete with model picker, reasoning effort, permission modes, fast toggle, live model switching, streaming reasoning/text deltas, tool call cards, approval dialogs, slash commands, and MCP server handoff - without changing a single line of RMA core.

Working example & Rust crate:
- Example: [`examples/05-harness-minimal`](../examples/05-harness-minimal)
- Rust helper crate: [`packages/plugin-rust/crates/rma-harness-sdk`](../packages/plugin-rust/crates/rma-harness-sdk)
- Real-world reference in `RMA-plugins`: `freebuff` (PTY/TUI scraper with `--catalog` model discovery)

> **Want zero code?** If the agent already speaks the Agent Client Protocol (ACP), configure it declaratively in `acp-harnesses.json` instead (see [content-and-acp.md](content-and-acp.md)).

## Manifest (`openremote.json`)

Declare the harness in the top-level `harness` block (`contributes.harnesses` is refused). Harness plugins must use `runtime: "process"`, imply `run_programs`, and can only be installed at `global` or `machine` scope.

```json
{
  "api": 1,
  "name": "my-agent",
  "version": "0.1.0",
  "description": "My Agent CLI inside RMA.",
  "runtime": "process",
  "powers": ["run_programs", "network", "agent_tools"],
  "harness": {
    "api": 1,
    "id": "my-agent",
    "name": "My Agent",
    "icon": "icon.svg",
    "driver": {
      "windows": "bin/windows-x64/my-agent-driver.exe",
      "macos": "bin/macos/my-agent-driver",
      "linux": "bin/linux-x64/my-agent-driver",
      "default": "bin/my-agent-driver"
    },
    "args": [],
    "models": [
      { "model": "fast", "display_name": "Fast", "reasoning_efforts": ["low", "high"], "is_default": true, "detail": "1x", "note": "Optional hover notice" }
    ],
    "default_model": "fast",
    "models_file": "models.json",
    "settings": "live",
    "permission_modes": [
      { "w": "ask", "l": "Ask first" },
      { "w": "auto", "l": "Run without asking" }
    ],
    "default_permission": "ask",
    "fast": true,
    "mcp": true,
    "commands": true,
    "one_prompt_at_a_time": true,
    "steers_mid_turn": false,
    "accounts": {
      "home_env": "MY_AGENT_HOME",
      "remove_env": ["MY_AGENT_API_KEY"],
      "login": ["--login"],
      "status": ["--status"],
      "logout": ["--logout"],
      "sign_in": "page"
    }
  }
}
```

Key manifest rules:
- `harness.id` cannot collide with built-in IDs (`claude`, `codex`, `grok`, `pi`, `opencode`, `agy`, `kilo`, `muse`, `freehand`) or `stage`.
- `harness.driver` supports `windows`/`win32`, `macos`/`darwin`, `linux`, `default` - all confined relative paths inside the plugin folder.
- Ship the drivers in the [per-platform layout](marketplaces-and-testing.md#shipping-per-platform-binaries).
- Unlike `process` tool plugins, a harness driver **inherits the user's full environment** (no daemon token or Cloud secrets).
- `settings`: only `"live"` is valid (any other non-null value is refused at install). Without `"live"`, RMA stores model/effort changes and restarts an idle driver onto them.
- `steers_mid_turn: true` implies `one_prompt_at_a_time: false`; setting both to `true` is refused.
- `mcp: true` forwards user MCP servers in `spawn.mcp_servers` and `spawn.allowed_tools`. Adding top-level `powers: ["agent_tools"]` also hands the driver RMA's per-chat `openremote` MCP server (browser, team, plugin tools); adding `"read_chats"` adds pre-approved `mcp__openremote__agents_*` read tools.
- `attachments: true` says the driver takes pictures. Without it, `prompt` never carries `images`.
- `prompt_on_command_line: true` says the agent gets the message on its command line. RMA then keeps messages shorter.
- One plugin may carry BOTH a `harness` block AND an `entry` + `contributes.tools`!

## Icon

`harness.icon` is the plugin's own mark, shown wherever the console shows the harness mark.

- A relative path inside the plugin folder to an `.svg` or `.png` file (lowercase extension), with no hidden or `..` parts.
- At most **128 KiB**. A PNG is at most **1024 x 1024 px**.
- Shown as an image, never as inline markup, so a script inside an SVG cannot run. Draw it so it reads on both light and dark backgrounds: the image cannot pick up the console's text color.
- A missing or invalid icon falls back to the generic mark. It never breaks the harness, so `rma-sdk validate` only warns about it.
- It is cosmetic: do not add `harness_icon` to [`requires`](manifest-reference.md#requires) just to have one.

## Accounts

`harness.accounts` lets a person add several accounts to the harness, beside the sign-in it already has. RMA gives each account a private folder and never looks into it: the driver signs in, answers who is signed in, and signs out. Without the block the harness runs on its own sign-in only.

| Key | Meaning |
|---|---|
| `home_env` | The variable that holds the account's folder. Set for `login`, `status`, `logout` and every chat on the account. Keep the harness's login and state there. When it is not set, run on the harness's own sign-in as always. |
| `remove_env` | Optional. Variables that would point the harness at another credential, such as an API key. Removed wherever `home_env` is set. |
| `login` | Driver arguments. Signs in and exits, 0 when it worked. Print the address of the sign-in page, which the console shows, and never a token. |
| `status` | Driver arguments. Prints one line, `{"signed_in": true, "identity": "user-1"}`, and exits 0. Any other exit code means "no answer", not "signed out". Asked before a chat starts (20s limit), so answer from files where you can. |
| `logout` | Driver arguments. Removes the login wherever the harness keeps it, the system's credential store included, and leaves the chats. Exits 0 when no login is left, also when there was none (50s limit). |
| `sign_in` | `"page"` when the person only signs in on the page, or `"paste"` when the page may show a code, which `login` reads as a line from stdin. |
| `identity` | Optional, default `true`. `false` says `status` cannot tell whose login it is. RMA then says that a reconnect cannot be checked. |

- `identity` in the answer of `status` is any word that always stands for the same account, best its ID at the provider. RMA keeps it on this machine to check a reconnect, and never shows it.
- Variable names are letters, digits and underscores, not starting with a digit. `RMA_*`, `OPENREMOTE_*` and the system's own names (`PATH`, `HOME`, `USERPROFILE`, `TEMP` and others) are refused at install.
- Bring the person's own setup into a new account's folder if it should apply there. Never copy a login.
- A harness that keeps one login per computer, whatever its folder, cannot have accounts.
- `--probe`, `--catalog` and `--commands` run without an account.
- An RMA without this feature ignores the block, so the plugin needs no `requires` or `min_version` for it.

The Rust and Node helpers answer `--login`, `--status` and `--logout`. [`examples/05-harness-minimal`](../examples/05-harness-minimal) shows a driver with accounts.

## CLI Invocation Modes

| Invocation | Timeout | Required JSON on Stdout |
|---|---|---|
| `<driver> --probe` | 5s | `{"available": true, "version": "1.2.3", "signed_in": true, "reason": null}` (use `signed_in: null` if unknown; never start a chat) |
| `<driver> --catalog` | 60s | Triggered by `POST /harnesses/{id}/catalog/refresh`: writes `models_file` (`{"captured_at": <ms>, "default": "...", "models": [...]}`) and prints JSON |
| `<driver> --commands <folder>` | 20s | Required when `"commands": true`: `{"commands": [{"name","description"?,"argument_hint"?,"aliases"?}], "agents": [{"name","description"?}]}` (or `{"reason":"..."}`) |

## Per-Chat NDJSON Session Protocol

RMA spawns one driver process per chat and exchanges newline-delimited JSON on stdin/stdout. Keep stdout strictly JSON; write diagnostics to stderr (forwarded to the chat).

### Commands (RMA -> Driver)

| `type` | Fields | Meaning |
|---|---|---|
| `spawn` | `cwd`, `model`, `permission_mode`, `effort`, `resume`, `fast`, `mcp_servers`, `allowed_tools` | Start or resume (`resume` = prior `session_ref`) the underlying agent |
| `prompt` | `text`, `images` | Deliver a user prompt. `images` (`[{mime, data}]`, base64) is sent only when the harness block says `attachments: true` |
| `interrupt` | - | Cancel the active turn (forward Esc/Ctrl-C; after <= 5s emit `turn_completed` with `coarse: "interrupted"`) |
| `answer` | `harness_ref`, `choice` | Reply to an `approval_requested` event |
| `settings` | `model`, `effort`, `fast` | Live change (only when `settings: "live"`). Emit `model_reported` or `settings_refused`. Note: `permission_mode` is not sent in live `settings` |
| `shutdown` | - | Stop the agent, emit `closed`, and exit (daemon force-kills after 3s) |

### Events (Driver -> RMA)

| `type` | Fields | Notes |
|---|---|---|
| `initialized` | `session_ref`, `model`, `permission_mode` | Required response to `spawn` (`session_ref` may be `""`) |
| `model_reported` | `model` | Updates the console model chip |
| `title` | `title` | What the CLI itself calls the conversation. Replaces the start of the first message as the chat's name, never a name the user typed |
| `settings_refused` | `message` | Shown as a one-line chat note |
| `commands_listed` | `names` | Invalidates cached `/` menu if new commands appeared |
| `text_delta` | `text` | Assistant answer chunks |
| `text` | `text` | The full block. Send it after its chunks: RMA keeps this one |
| `reasoning` / `reasoning_delta` | `text` | Thinking / reasoning stream |
| `thinking_tokens` | `tokens` | How much it thought, once a turn, before `turn_completed` |
| `tool_started` | `tool_use_id`, `name`, `input` | Opens a tool card in the chat |
| `tool_result` | `tool_use_id`, `name`, `text`, `is_error`, `images` | Closes the tool card |
| `approval_requested` | `harness_ref`, `request`, `kind` (`"approval"` or `"question"`), `options` (`[{id,label}]`), `tool_name`, `summary`, `interrupts_turn`, `session_grant` | Opens an interactive decision card; `interrupts_turn` lists choices that terminate the turn; `session_grant` lists choices that approve `tool_name` for the rest of the chat |
| `decision_closed` | `harness_ref` | The request no longer needs an answer |
| `turn_completed` | `subtype`, `coarse` (`"completed" \| "interrupted" \| "failed"`), `is_error`, `error_message` | Never synthesize a successful `turn_completed`; only `"interrupted"` may be synthesized after `interrupt` |
| `context_used` | `used`, `window` | Drives the context meter ring |
| `turn_cost` | `cost_usd` | Drives the cost readout |
| `compacted` | - | Signals the harness compacted its conversation history |
| `stderr` | `line` | Diagnostic line shown in chat stderr stream |
| `closed` | - | Clean shutdown notice |

## Smoke Testing

```sh
node cli/rma-sdk.mjs validate ./examples/05-harness-minimal
node cli/rma-sdk.mjs smoke-harness ./examples/05-harness-minimal
```
