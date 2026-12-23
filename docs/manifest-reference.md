# Manifest, Powers, and Install Scopes Reference

Every RMA plugin is a directory containing `openremote.json`, `.claude-plugin/plugin.json`, or both (a single folder can serve both RMA and Claude Code). RMA also adapts `.zcode-plugin/plugin.json` folders automatically at install staging.

Machine-readable JSON Schema: [`schemas/openremote.schema.json`](../schemas/openremote.schema.json).

## `openremote.json` Top-Level Fields

| Field | Required | Rules |
|---|---|---|
| `api` | Yes | Must be integer `1`. |
| `name` | Yes (here or in `.claude-plugin/plugin.json`) | Lowercase kebab-case (`^[a-z][a-z0-9-]{0,63}$`). Cannot be `stage` or a built-in harness id (`claude`, `codex`, `grok`, `pi`, `opencode`, `agy`). |
| `version` | No, but ship one | Shown during install review. RMA offers an update only when the version differs, so [bump it with every shipped change](marketplaces-and-testing.md#bump-the-version-on-every-shipped-change). |
| `min_version` | No | The oldest RMA the plugin works in, as a plain `X.Y.Z` (see [`min_version`](#min_version)). |
| `requires` | No | List of host feature words the plugin cannot run without (see [`requires`](#requires)). |
| `description` | No | One-line summary shown at install review. |
| `runtime` | Yes | `"process"`, `"wasm"`, `"js"`, or `"content"`. |
| `entry` | When plugin runs code | Confined relative path inside the plugin folder (or `{ command, args, windows, macos, linux }` for `process`, where each per-system value is itself `{ command, args }`). Bare PATH binaries (`node`, `python3`, `/bin/sh`) are refused. |
| `powers` | No | Array of declared powers (below). |
| `harness` | No | Top-level custom harness declaration (see [harness-plugins.md](harness-plugins.md)). `contributes.harnesses` is refused. |
| `hosts` | No | The addresses a `wasm` or `js` plugin's requests may go to (see [`hosts`](#hosts)). |
| `terminal_chats` | No | `true` to ask that hooks and tools also reach [chats in an App's own terminal](process-plugins.md#chats-in-an-apps-own-terminal). Off until the user turns it on for the plugin. Needs a hook or a tool. |
| `contributes` | No | Object with any subset of `tools`, `composer_inputs`, `views`, `settings`, `hooks`, `start`, `actions`. Unknown keys are refused so nothing hides from install review. |

> **Tip:** Do not put `displayName` inside `openremote.json` - the daemon ignores it and formats `name` in sentence case (`prompt-templates` -> "Prompt templates"). Put `displayName` in `.claude-plugin/marketplace.json` for catalog cards.

## `min_version`

```json
"min_version": "0.6.22"
```

- It is the app's version, the one RMA shows. An older RMA refuses the plugin, names the version it needs, and does not list it in Discover.
- A nightly counts as the release it leads to: `0.6.22-nightly.…` is taken as 0.6.22. Name what an early nightly may lack in [`requires`](#requires) as well.
- RMA up to 0.6.21 ignores the field. To hide the plugin there too, a marketplace lists it under [`newer_plugins`](marketplaces-and-testing.md#min_version-in-a-catalog).

## `requires`

```json
"requires": ["turn_hooks"]
```

| Word | The host can |
|---|---|
| `turn_hooks` | Send `chat/turn_start` and `chat/turn_end` to a plugin with `contributes.hooks` |
| `tool_hooks` | Send `chat/session_start`, `chat/tool_start` and `chat/tool_end` as well |
| `harness_icon` | Show a harness's own [`icon`](harness-plugins.md#icon) |
| `chat_deleted` | Send [`chat/deleted` and `chat/rewound`](process-plugins.md#chat-hooks), and keep them until they are answered |
| `turn_kinds` | Tell of slash commands, messages sent while the agent works, and answers ([turn kinds](process-plugins.md#turn-kinds)) |
| `plugin_setup` | [`start`, `actions`](#contributesstart-and-contributesactions-process-only), [`show_when`](#show_when), and the program's `status`, `shared_data` and `plugin/shutdown` |
| `wasm_hooks` | Hooks and storage in a `wasm` plugin |
| `js_hooks` | Hooks and storage in a `js` plugin |
| `network_hosts` | Hold a plugin's requests to its [`hosts`](#hosts) |

- A word the host does not know means the plugin is refused at review, with a sentence saying it needs a newer RMA and naming the word.
- No field means no requirement. Anything that is not a list of strings is refused.
- List only what the plugin cannot work without. An icon is cosmetic: a plugin that only has one does not list `harness_icon`.
- A marketplace mirrors the list as [`metadata.openremote.requires`](marketplaces-and-testing.md#requires-in-a-catalog).
- An RMA from before `requires` existed ignores the field, so it is not a guard against those.
- `rma-sdk validate` warns when the manifest uses something whose word is missing. For `network_hosts` it is an error. It cannot see that your program uses `status`, `shared_data` or `plugin/shutdown`. Those do no harm in an older RMA: a `status` is ignored there, `shared_data` is absent and the request never comes.

## `hosts`

```json
"requires": ["network_hosts"],
"hosts": ["https://api.example.com/v1", "http://localhost:8888"]
```

- For `wasm` and `js` plugins. A process plugin reaches what it likes, so it can't name `hosts`.
- With a list, a request goes only to an address in it or under it, or to one the user typed into one of the plugin's `string` settings. `[]` leaves only those. Without the field, requests reach the public internet.
- At most 16 `http` or `https` addresses, each once, with the host in full and in lowercase: no wildcard, name and password, query, or `..`.
- `localhost`, `127.0.0.1` and `[::1]` must name their port. Any other private address is refused.
- An RMA without `network_hosts` would ignore the list and say nothing, so the word is required beside it.
- A non-empty list implies the `network` power. An update that adds an address or drops the list waits for a review.

## Powers & Install-Record Pinning

RMA enforces a **review-and-pin trust model**:

1. During staging (`POST /plugins/stage`), RMA validates the folder, computes its content hash, and displays every explicit and implied power plus every contribution.
2. When approved, RMA writes the approved `powers` and `contributes` into its private install record.
3. Every runtime check reads the install record, never the live `openremote.json` on disk. Editing `openremote.json` after install grants nothing until a fresh install/update review.

| Power | Review Label | Implied Automatically By | What RMA Gates |
|---|---|---|---|
| `run_programs` | Run programs on this computer | `runtime: "process"`, `harness` block, Claude hooks / `.mcp.json` / `.lsp.json` | Spawning a process plugin or harness driver |
| `read_chats` | Read chats and project files | Non-empty `contributes.hooks` | `chats/list`, `chats/read`, turn hooks, harness `mcp__openremote__agents_*` read tools |
| `agent_tools` | Give agents tools, and start, steer and stop chats | Non-empty `contributes.tools` | Exposing MCP tools, `chats/start`, `chats/prompt`/`steer`, `chats/stop`, harness `openremote` MCP server |
| `network` | Reach the internet | Non-empty `hosts` | WASM `openremote::{http,take}`, JS `openremote.fetch` |
| `microphone` | Use the microphone | - | Adding `allow="microphone *"` to JS plugin iframes |

## `contributes` Validation Rules & Hard Limits

### `contributes.tools` (`process` and `wasm` only)
- Max **16 tools** per plugin at install review.
- `name`: lowercase `snake_case`, letter first, <= 48 chars.
- Full MCP name `mcp__openremote__<plugin>__<tool>` must be **<= 64 characters** (OpenAI/Anthropic function name limit).
- `description`: non-empty, <= **1,024 characters**.
- `input_schema` (or `inputSchema`): JSON Schema with `"type": "object"`, <= **4,096 bytes** serialized.
- `read_only`: boolean (forwarded as MCP `readOnlyHint`). In Grok and Pi such a tool runs without a question, so mark only a tool that changes nothing. Elsewhere the chat asks as it always does.
- `timeout_secs`: integer `1..=600` (default `120`).
- When a chat's combined plugin schemas exceed **8 KiB**, RMA compacts up to **64** tool definitions into 48-byte stubs behind `plugin_tool_info` so per-turn prompt budgets stay bounded.

### `contributes.composer_inputs` (`js` and `process` only)
- `id`: unique lowercase kebab-case, <= 32 chars.
- `label`: 1..40 chars.
- `icon`: optional icon name (letters, digits, optional dashes, <= 48 chars). Built-in set: `microphone`, `waveform`, `translate`, `sparkle`, `magicwand`, `notepencil`, `notebook`, `bookopen`, `listchecks`, `chatcircle`, `camera`, `image`, `paperclip`, `globe`, `code`, `terminal`, `robot`, `lightning`, `clock`, `calendar`, `chartbar`, `puzzlepiece` (case and dashes ignored; unknown names fall back to `puzzlepiece`).
- `entry`: relative JS or HTML page inside the plugin folder. Optional on `js` plugins (defaults to top-level `entry`), **required** on `process` plugins. Each distinct entry page runs in its own hidden background iframe once first clicked.

### `contributes.views` (`js` and `process` only)
- `id`: unique lowercase kebab-case, <= 32 chars.
- `title`: 1..48 chars.
- `place`: `"sidebar"`, `"machines"`, or `"settings"`. **Only `"sidebar"` currently renders in the RMA console** (as a tile under Plugins in the sidebar).
- `icon`: same icon rules as `composer_inputs`.
- `entry`: required relative HTML or JS file inside the plugin folder.

### `contributes.hooks` (`process`; `wasm` and `js` with `wasm_hooks` or `js_hooks`)
- A list of any of `"turn_start"`, `"turn_end"`, `"session_start"`, `"tool_start"`, `"tool_end"`, `"chat_deleted"`, `"chat_rewound"`, `"turn_command"`, `"turn_steer"` and `"turn_answer"`, each once. Any other name is refused.
- `"turn_command"`, `"turn_steer"` and `"turn_answer"` need `"turn_start"` or `"turn_end"` beside them.
- A non-empty list requires `entry` and implies `read_chats`. A `wasm` module exports `or_hook` for them.
- Protocol and limits: [Turn Hooks](process-plugins.md#turn-hooks), [Chat Hooks](process-plugins.md#chat-hooks) and [Tool Hooks](process-plugins.md#tool-hooks).

### `contributes.start` and `contributes.actions` (`process` only)
- `start`: the one word `"boot"`. The program starts with RMA, and again when the user saves its settings. The review says so.
- `actions`: at most **8** buttons on the plugin's settings page, answered by [`action/run`](process-plugins.md#setup-status-and-actions).
  - `id`: unique lowercase `snake_case`, letter first, <= 48 chars.
  - `label`: 1..40 chars.
  - `help` (a line beside the button) and `confirm` (what the user is asked before it runs): <= 300 chars each.
  - `danger`: boolean, for one that destroys something.
  - `show_when`: [below](#show_when).
- Either one requires `entry`. An update that adds `start` or an action waits for a review.

### `contributes.settings` (all runtimes)
- `key`: unique lowercase `snake_case`, <= 64 chars.
- `type`: `"string"`, `"secret"`, `"boolean"`, `"number"`, or `"enum"`.
- `label`: required non-empty label.
- `help`: optional description shown below the label.
- `placeholder`: optional hint shown in empty text/number inputs when no `default` is displayed.
- `default`: must match `type`; **forbidden on `secret`**. Text/number fields display `default` as a placeholder and offer a **Use default** button to save it explicitly.
- `options`: required non-empty array for `enum` (`"eu"` or `{ "value": "eu", "label": "Europe" }`); forbidden on other types.
- `min`, `max`: numeric bounds (`min <= max`).
- `required`: enforced before starting `process` and `wasm` plugins (a missing required setting fails the call and names the setting). JS plugins check their own settings (except a `required` secret with `sendTo`).
- `sendTo` (or `send_to`): allowed only on `secret` settings; must reference one of the plugin's `string` settings. Restricts `{{secret:key}}` interpolation in `openremote.fetch` to the exact URL (and subpaths) explicitly saved by the user in that `string` setting.

#### `show_when`

```json
{ "key": "api_key", "type": "secret", "label": "API key", "required": true,
  "show_when": { "key": "server", "in": ["existing", "cloud"] } }
```

- For a setting or an action: shown only while the setting `key` has one of the values `in` lists. Its default counts until the user picks.
- `key` names an `enum` or `boolean` setting of the plugin that has no `show_when` itself. `in` is not empty, and each value is one the setting can have.
- A hidden setting is never missing, even when `required`. It keeps its value, and the plugin still gets it.

## Install Scopes

| Scope | Plugin ID Shape | Behavior |
|---|---|---|
| `global` | `name@marketplace` | Synced across Cloud account devices as a deterministic `.tar.gz`, **never auto-installed** - each device shows a Review button and verifies bytes before approving. Settings & secrets stay local per machine. |
| `machine` | `name@marketplace` | Installed only on this computer (`<data_dir>/plugins/<marketplace>/<name>/`). Required for command-built marketplace plugins. |
| `project_local` | `name@marketplace~<project>` | Scoped strictly to one project's chats, views, and composers; files stay in RMA's private data folder. |
| `project` | `name@marketplace~<project>` | Copied into `<repo>/.openremote/plugins/<name>/` (tracked in `.openremote/plugins.json`). Runs from a **private reviewed snapshot** - if the repo copy changes on disk, execution halts until re-reviewed. |

Harness plugins (`harness` block) can only be installed at `global` or `machine` scope, never project scope. Two active plugins with the same `name` cannot expose tools to the same chat.
