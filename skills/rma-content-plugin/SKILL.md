---
name: rma-content-plugin
description: Build an RMA / Claude Code content plugin (`runtime: "content"` - skills, slash commands, subagents, hooks, `.mcp.json`) or publish a community plugin Marketplace (`.claude-plugin/marketplace.json` with PNG icons).
---

# Building Content Plugins & Marketplaces for RMA

Read [`../rma-develop/references/contracts.md`](../rma-develop/references/contracts.md) for icon budgets and reserved names.

## 1. Content / Claude Code Plugins (`runtime: "content"`)

Create a folder compatible with both RMA and Claude Code:
- `openremote.json`: `{"api":1,"name":"<kebab>","version":"0.1.0","description":"...","runtime":"content","powers":[]}` (omit `entry`; content plugins run no RMA code).
- `.claude-plugin/plugin.json`: `{"name":"<kebab>","version":"0.1.0","description":"..."}`.
- Add any combination of:
  - `skills/<skill-name>/SKILL.md` (kebab-case folder, YAML frontmatter `name` + `description`, <= 256 KiB)
  - `commands/<name>.md` (exposed as `<plugin>:<name>` in `/` menus)
  - `agents/<name>.md` (exposed in `@` mentions)
  - `hooks/hooks.json`, `.mcp.json`, or `.lsp.json` (note: these automatically imply `run_programs` power at install review)

Scope caveat: RMA passes installed `content` plugins via `--plugin-dir` to **Claude Code**. If the user wants skills available across Codex, OpenCode, Pi, Grok, Antigravity, and Claude Code, also ship or install them under `.agents/skills/<skill-name>/SKILL.md`.

## 2. Publishing a Marketplace (`.claude-plugin/marketplace.json`)

Create a Git repository with `.claude-plugin/marketplace.json` matching `schemas/marketplace.schema.json`:
- Pick a non-reserved marketplace `name` (not `local`, `openremote`, `zcode-plugins-official`, or Anthropic official names).
- For each entry in `plugins[]`, include `name`, `displayName`, `description`, `version`, `source`, and `metadata.openremote`:
  - `runtime`: `js | wasm | process | content`
  - `powers`: preview of powers for Discover cards
  - `requires`: the plugin's own `requires` list, mirrored, so a host that lacks a word lists it as not installable
  - `icon`: optional PNG path relative to the **marketplace root** (`<= 128 KiB`, `<= 1024x1024 px`, total catalog icons `<= 1 MiB`; never external URLs)
- Supported `source` types: relative `"./plugin-dir"`, `github`, `git`, `git-subdir`, `npm`, `archive`/`url` zip (HTTPS + 64-hex `sha256` required), or `command` (`machine` scope only). You may also add an optional 64-hex `"content_sha256"` pin on any catalog entry to verify the fetched plugin tree before staging.
- For `process` and `harness` plugins in a marketplace, include prebuilt binaries at `bin/windows-x64/<name>.exe`, `bin/linux-x64/<name>` and `bin/macos/<name>` (or pin per-platform release archives with `sha256`), with no local paths in them.
- Bump `version` (manifest and catalog entry) with every shipped change: RMA offers an update only when the version differs.

## 3. Verify Before Finishing

1. For content plugins: run `node cli/rma-sdk.mjs validate <plugin-dir>` and `node cli/rma-sdk.mjs validate-skills <plugin-dir>/skills` (if skills exist) and confirm `[PASS]`.
2. For marketplaces: run `node cli/rma-sdk.mjs validate-marketplace <path/to/marketplace.json>` and confirm `[PASS]` (validates catalog JSON, PNG headers/size/dimensions/1 MiB budget, and every relative plugin folder).
