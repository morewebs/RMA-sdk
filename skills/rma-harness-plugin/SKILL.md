---
name: rma-harness-plugin
description: Integrate a new coding agent CLI into RMA either as a custom Harness Plugin (`harness` block in `openremote.json`) or declaratively via Agent Client Protocol (`acp-harnesses.json`).
---

# Adding a Custom Harness or ACP Agent to RMA

Read [`../rma-develop/references/contracts.md`](../rma-develop/references/contracts.md) for reserved harness IDs (`claude`, `codex`, `grok`, `pi`, `opencode`, `agy`, `kilo`, `muse`, `freehand`, `stage`).

## 1. Choose Declarative ACP vs Custom Harness Plugin

- **Already speaks Agent Client Protocol (ACP)?** Skip writing a driver. Save entries via `PUT /acp/harnesses` (`client.acp.save(harnesses)`) or `<data_dir>/acp-harnesses.json` matching `schemas/acp-harnesses.schema.json`, and validate with `node cli/rma-sdk.mjs validate-acp <file>`.
- **Custom CLI, TUI, API, or proprietary RPC?** Build a Harness Plugin (`runtime: "process"` with a top-level `harness` block).

## 2. Configure the Harness Manifest (`openremote.json`)

- Set `"api": 1`, `"runtime": "process"`, `"powers": ["run_programs", ...]` (add `"agent_tools"` and `"read_chats"` only when `"mcp": true` hands RMA's MCP servers to the agent).
- Declare the top-level `"harness"` object (`contributes.harnesses` is refused):
  - `"api": 1`, unique kebab-case `"id"`, human `"name"`, confined per-OS `"driver"` map (`windows`, `macos`, `linux`, `default`).
  - Optional `"icon"`: an `.svg` or `.png` inside the plugin folder (<= 128 KiB). Cosmetic, so no `requires` entry.
  - Optional `"models"`, `"default_model"`, `"models_file"` (populated by `--catalog`).
  - Optional `"settings": "live"` (only `"live"` is valid; omit for restart-on-change).
  - Optional `"permission_modes"` (`[{"w":"ask","l":"Ask first"}]`) and `"default_permission"` (must appear in `permission_modes`).
  - Optional booleans: `"fast"`, `"mcp"`, `"commands"`, `"one_prompt_at_a_time"`, `"steers_mid_turn"` (never set both `steers_mid_turn: true` and `one_prompt_at_a_time: true`).
  - Optional `"accounts"`: how the harness runs on several accounts (`home_env`, `remove_env`, `login`, `status`, `logout`, `sign_in`, `identity`). See [Accounts](../../docs/harness-plugins.md#accounts).
- Note: harness plugins install only at `global` or `machine` scope, and their driver inherits the user's full environment.

## 3. Implement the Driver Binary (`rma-harness-sdk`)

Use `packages/plugin-rust/crates/rma-harness-sdk` (or `packages/plugin-process-node` bundled as a standalone binary):
1. **`--probe`** (<= 5s, never start a chat): print one JSON line `{"available": bool, "version": str|null, "signed_in": bool|null, "reason": str|null}` and exit 0. Use `signed_in: null` when unsure.
2. **`--catalog`** (if `models_file` is set, <= 60s): probe live models, write `models_file` (`{"captured_at": ms, "default": str|null, "models": [...]}`), print JSON, exit 0.
3. **`--commands <workspace>`** (if `commands: true`, <= 20s): print `{"commands": [...], "agents": [...]}` and exit 0.
4. **`login`, `status`, `logout`** (if `accounts` is set): work only in the folder `home_env` names. `login` prints the sign-in page and never a token, `status` prints `{"signed_in": bool, "identity": str|null}`, and `logout` removes the login wherever it is kept.
5. **Session NDJSON loop on stdin/stdout** (stdout strictly JSON; diagnostics to stderr):
   - Handle `spawn` -> emit `initialized` (`session_ref`, `model`, `permission_mode`).
   - Handle `prompt` -> emit `reasoning_delta`/`text_delta`/`tool_started`/`tool_result`/`approval_requested`/`context_used`/`turn_cost`/`compacted`, ending with real `turn_completed` (`coarse`: `completed | interrupted | failed`). Never fabricate a successful `turn_completed`.
   - Handle `answer` -> resume turn according to `interrupts_turn` / `session_grant` declared in `approval_requested`.
   - Handle `settings` (`model`, `effort`, `fast`) -> emit `model_reported` or `settings_refused`.
   - Handle `interrupt` -> cancel underlying run; after <= 5s emit `turn_completed` with `coarse: "interrupted"`.
   - Handle `shutdown` -> terminate child agent, emit `closed`, and exit within 3s.

## 4. Build & Verify Before Finishing

1. Compile and stage the driver into `bin/windows-x64/`, `bin/linux-x64/` or `bin/macos/` as declared in `harness.driver`, with a `build.sh` that remaps local paths. Bump `version` with every shipped change.
2. Run `node cli/rma-sdk.mjs validate <plugin-dir>` and confirm `[PASS]`.
3. Run `node cli/rma-sdk.mjs smoke-harness <plugin-dir>` and confirm `[PASS]` (`--probe`, `--commands`, `initialized` -> `turn_completed` -> clean exit).
