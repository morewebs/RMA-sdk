# Marketplaces, Distribution, Testing & Debugging

## Publishing a Marketplace

Any Git repository (or HTTPS JSON endpoint) carrying `.claude-plugin/marketplace.json` (or top-level `marketplace.json`) works as an RMA plugin marketplace.

Working example & JSON Schema:
- Starter marketplace: [`examples/10-marketplace-starter`](../examples/10-marketplace-starter)
- JSON Schema: [`schemas/marketplace.schema.json`](../schemas/marketplace.schema.json)

### Example `.claude-plugin/marketplace.json`

```json
{
  "name": "my-team-plugins",
  "owner": { "name": "My Team", "url": "https://example.com" },
  "metadata": {
    "description": "Internal RMA plugins.",
    "version": "0.1.0"
  },
  "plugins": [
    {
      "name": "quick-note",
      "displayName": "Quick Note",
      "description": "Insert a timestamped heading into the composer.",
      "version": "0.1.0",
      "license": "MIT",
      "category": "productivity",
      "keywords": ["notes", "composer"],
      "source": "./quick-note",
      "metadata": {
        "openremote": {
          "runtime": "js",
          "powers": [],
          "icon": "./quick-note/icon.png"
        }
      }
    }
  ]
}
```

### Catalog Rules & Limits
- **Reserved marketplace names**: you cannot name a marketplace `local`, `openremote`, `zcode-plugins-official`, or Anthropic's reserved official names.
- **Custom PNG logos (`metadata.openremote.icon`)**:
  - Path is relative to the **marketplace root** (not the plugin folder or `pluginRoot`).
  - Must be a valid PNG, **<= 128 KiB**, **<= 1024 x 1024 px**, within a **1 MiB total icon budget** across the entire catalog.
  - RMA reads logos only from the cached repository checkout (never external URLs; bare JSON-URL marketplaces cannot supply icons).
- **Discover `NEW!` section**: adding `"new"` to `keywords` on the official RMA marketplace features the plugin in Discover's `NEW!` strip.
- **Supported entry `source` shapes**:
  - Relative folder path: `"./my-plugin"` (prepended with top-level `pluginRoot` if present)
  - GitHub: `{"source":"github","repo":"owner/repo","path":"sub","ref":"v1.0.0"}`
  - Git / git-subdir: `{"source":"git","url":"https://...","path":"sub","sha":"..."}`
  - Archive / URL zip: `{"source":"url","type":"zip","url":"https://...","sha256":"<64 hex>","path":"sub"}` (`sha256` required; HTTPS only except loopback)
  - npm: `{"source":"npm","package":"...","version":"..."}`
  - Command: `{"source":"command","command":"...","timeout":60}` (`machine` scope only; never auto-updated if powers grow)
- **Truth at install & supply-chain pins**: catalog metadata is only for Discover cards. When a user clicks Install, RMA always reads and validates the plugin's real `openremote.json`. Optionally add `"content_sha256": "<64-hex-sha256>"` on a catalog entry to pin the fetched plugin tree's content hash; RMA refuses staging if the tree hash differs.
- **Shipping compiled binaries**: see [Shipping per-platform binaries](#shipping-per-platform-binaries).

### `requires` in a catalog

Mirror the plugin's [`requires`](manifest-reference.md#requires) on its entry:

```json
"metadata": { "openremote": { "runtime": "process", "requires": ["turn_hooks"] } }
```

- An entry that needs something this host lacks is listed as not installable, with that reason.
- An update that needs something this host lacks is not offered as installable. The installed copy keeps working, and the user is told the update needs a newer RMA.
- `rma-sdk validate-marketplace` warns when a plugin folder requires a word its entry does not mirror.

### `min_version` in a catalog

Mirror the plugin's [`min_version`](manifest-reference.md#min_version), and put its entry under `newer_plugins` instead of `plugins`:

```json
{
  "name": "acme",
  "plugins": [],
  "newer_plugins": [
    {
      "name": "memory",
      "source": "./memory",
      "metadata": { "openremote": { "runtime": "process", "min_version": "0.6.22" } }
    }
  ]
}
```

- RMA up to 0.6.21 reads `plugins` only, so it never shows a newer plugin. A later RMA reads both and leaves out what it is too old for.
- An installed plugin stays listed: the user is told which RMA its update needs, and the installed copy keeps working.
- The same name may be in both lists: the newer entry is used where it fits, the older one everywhere else.

## Shipping a Plugin

### Shipping per-platform binaries

A marketplace installs a plugin folder as it is, without building it. A `process` or `harness` plugin ships its programs in this layout:

| System | Path |
|---|---|
| Windows | `bin/windows-x64/<name>.exe` |
| Linux | `bin/linux-x64/<name>` |
| macOS | `bin/macos/<name>` (universal: Apple silicon and Intel, joined with `lipo`) |

The manifest keeps `"command": "bin/<name>"` as the fallback and names each system's program:

```json
"entry": {
  "command": "bin/my-plugin",
  "windows": { "command": "bin/windows-x64/my-plugin.exe" },
  "macos": { "command": "bin/macos/my-plugin" },
  "linux": { "command": "bin/linux-x64/my-plugin" }
}
```

A harness names the same paths in `harness.driver`, with `default` as the fallback. The `build.sh` that `rma-sdk init` writes builds into this layout for the system it runs on, so run it once per system and keep every result. Mark the Linux and macOS programs executable in Git (`git update-index --chmod=+x <path>`), which a commit made on Windows does not do by itself. You can also publish per-platform archives with SHA-256 hashes.

### Keeping local paths out of binaries

A Rust release build records source paths for its panic messages, including your user folder. Check before you publish:

```sh
grep -a -E 'Users|/home/' bin/*/* tool.wasm
```

The `build.sh` in every example and scaffold prevents this with `--remap-path-prefix` for the source folder, the cargo home, the rustup home and the target folder (passed in `CARGO_ENCODED_RUSTFLAGS`, so paths with spaces work), and strips symbols so a Windows `.exe` names no debug file. A crate that compiles C code needs its own compiler's path trimming as well. Other languages have their own switch, such as `go build -trimpath`.

### Bump the version on every shipped change

RMA offers an update only when the version differs. A rebuilt binary, an edited page or a changed manifest under the same version never reaches anyone who already installed the plugin. Change `version` in `openremote.json` (and in `.claude-plugin/plugin.json` and the catalog entry, where you have them) in the same commit as the change.

---

## Testing & Debugging Workflow

### 1. Static Validation (Zero Daemon Needed)
```sh
node cli/rma-sdk.mjs validate ./my-plugin
node cli/rma-sdk.mjs validate-marketplace ./.claude-plugin/marketplace.json
node cli/rma-sdk.mjs validate-acp ./acp-harnesses.json
node cli/rma-sdk.mjs validate-skills ./skills
```
`rma-sdk validate` mirrors the daemon's Rust validation checks (manifest version, reserved names, path confinement, OS entry presence, 64-char MCP tool name cap, 16-tool / 1,024-char description / 4,096-byte schema caps, icon names, `sendTo` targets, hooks, `start`, `actions`, `show_when`, `hosts`, a built WASM module's exports, and harness flag conflicts).

### 2. Live Protocol Smoke Tests
```sh
# Test a process plugin under RMA's exact scrubbed env + stdin EOF shutdown check
node cli/rma-sdk.mjs smoke-process ./my-plugin --tool my_tool --args '{"text":"hi"}' --ui state

# Press one of its actions, and send what a deleted chat sends
node cli/rma-sdk.mjs smoke-process ./my-plugin --action install --chat-deleted

# Test a harness driver's --probe, --commands, and spawn -> prompt -> shutdown loop
node cli/rma-sdk.mjs smoke-harness ./my-harness --prompt "hello"
```

### 3. Live Folder Install in RMA
1. Open RMA -> **Plugins** -> **Install from a file or link** -> **Folder**.
2. Inspect the staged review screen: verify powers, tools, views, composer buttons, and settings match your intent.
3. For `process` plugins, watch the daemon's stderr for `plugin <id>:` and `plugin <id> [<level>]:` log lines.
4. For `js` plugins and process plugin views, inspect console DevTools warnings prefixed `[plugin <name>]`.

---

## Common Pitfalls & Gotchas

| Symptom | Cause | Fix |
|---|---|---|
| Install refused: "must be a path inside the plugin's folder" | `"entry": "node"` or symlink pointing outside folder | Ship a compiled binary or launcher file inside the plugin folder |
| Tool refused at review: "longer than 64 characters" | `mcp__openremote__<plugin>__<tool>` exceeds 64 chars | Shorten either the plugin `name` or tool `name` (budget: `plugin.len + tool.len <= 45`) |
| `openremote.fetch` refuses `http://127.0.0.1:...` | Manifest `default` on a `string` setting does NOT unlock private IPs | User must explicitly save the URL in Settings > Plugins (typing it or clicking **Use default**) |
| `{{secret:api_key}}` header missing or refused | Secret has `sendTo: "base_url"` and user has not saved `base_url`, or request URL is outside `base_url` | Guide user to save `base_url` (or click **Use default**) and target URLs at or under it |
| JS plugin view shows blank / module import error | Sandboxed opaque iframe cannot resolve relative ES `import` statements | Bundle JS into one file, or load classic `<script src="...">` tags in order from an `.html` file |
| View accepted at review but doesn't appear | `view.place` set to `"machines"` or `"settings"` | Use `"place": "sidebar"` (the only view surface rendered in the console today) |
| Process plugin hangs or stays alive after disable | Binary ignored stdin EOF | Exit cleanly with code 0 as soon as stdin returns EOF. For work that takes longer than a second to stop, accept [`plugin/shutdown`](process-plugins.md#7-pluginshutdown-rma---plugin) |
| Windows update/remove refused on harness plugin | Running chat holds `.exe` file handle open | Stop the chat running that harness first, then update or remove |
| `GET /openapi.json` returns 401 | Daemon mounts `/openapi.json` behind Bearer auth | Send `Authorization: Bearer <token>` (handled automatically by `@morewebs/rma-sdk` >= 0.2.0) |
