# Content Plugins, Cross-App Skills, and Declarative ACP Harnesses

Not every RMA addition needs compiled binaries or custom UI. This guide covers the three zero-boilerplate ways to extend RMA.

---

## 1. Content / Claude Code Plugins (`runtime: "content"`)

A content plugin bundles skills, slash commands, subagents, hooks, and MCP/LSP servers in Claude Code's layout so one folder works in both RMA and Claude Code:

```text
my-team-pack/
  openremote.json                # optional; {"api":1,"name":"...","runtime":"content","powers":[]}
  .claude-plugin/plugin.json     # Claude Code manifest
  skills/<skill-name>/SKILL.md   # Agent Skills
  commands/<name>.md             # Slash commands (<plugin>:<name>)
  agents/<name>.md               # Subagent definitions (@ mentions)
  hooks/hooks.json               # Lifecycle hooks (implies run_programs)
  .mcp.json                      # MCP servers (implies run_programs)
  .lsp.json                      # LSP servers (implies run_programs)
```

Working example: [`examples/06-content-team-pack`](../examples/06-content-team-pack).

Important behaviors:
- **Which Apps load `content` plugins**: RMA passes installed content plugin folders via `--plugin-dir` when spawning **Claude Code** sessions. For skills that reach Codex, OpenCode, Pi, Grok, Antigravity, and Claude Code alike, place `SKILL.md` folders in `.agents/skills/<name>/SKILL.md` (or `~/.agents/skills/`).
- **Automatic powers**: a content plugin with only `skills/`, `commands/`, or `agents/` requires zero powers (`powers: []`). Including `hooks/`, `.mcp.json`, or `.lsp.json` automatically implies `run_programs` on the install review screen.
- **Sibling `.zcode-plugin/` adaptation**: RMA can install `.zcode-plugin/plugin.json` plugins directly. At staging, it rewrites the staged copy into `.claude-plugin/` layout (converting `ZCODE_PLUGIN_*` vars to `CLAUDE_*`, adapting `process` hooks and `timeoutMs`), lists every rewrite under **Adapted**, and lists unsupported features (publisher-OAuth MCP servers, disabled entries, publisher UI panels) under **Left out**.

---

## 2. Cross-App `SKILL.md` Discovery & Slash Commands

RMA's daemon discovers `SKILL.md` files (YAML frontmatter `name` + `description`, <= 256 KiB, max 512 skills, max depth 4) across:
- `{home, project}/.agents/skills/`
- `{home, project}/.claude/skills/`
- `{home, project}/.codex/skills/`

You can inspect and toggle discovered skills via `GET /skills` and `POST /skills/toggle` (or `client.skills.list()` / `client.skills.toggle(id, enabled)`, with the `id` from the list).

RMA also hot-reloads custom `/` commands and `@` agents whenever command/skill folders change (300 ms debounce advancing `commands_rev` in `GET /capabilities`).

---

## 3. Declarative ACP Harnesses (`acp-harnesses.json`)

Any coding agent CLI that speaks the **Agent Client Protocol (ACP)** over JSON-RPC 2.0 stdio (`initialize`, `session/new`, `session/load`, `session/prompt`, `session/cancel`, `session/update`, `session/request_permission`) can be added to RMA declaratively with zero Rust code.

Working example & JSON Schema:
- Example config + minimal Node ACP agent: [`examples/07-acp-custom-agent`](../examples/07-acp-custom-agent)
- JSON Schema: [`schemas/acp-harnesses.schema.json`](../schemas/acp-harnesses.schema.json)

### Setup

Create or edit `<data_dir>/acp-harnesses.json` (default `~/.openremote/acp-harnesses.json`, or `$OPENREMOTE_DATA_DIR/acp-harnesses.json`):

```json
{
  "harnesses": [
    {
      "id": "cursor-agent",
      "label": "Cursor Agent",
      "command": "cursor-agent",
      "args": ["acp"],
      "env": {}
    }
  ]
}
```

Rules:
- `id`: unique lowercase kebab-case <= 64 chars; cannot collide with built-in App IDs (`claude`, `codex`, `grok`, `pi`, `opencode`, `agy`, `muse`, `freehand`).
- `command`: executable name on PATH or absolute path.
- `args` / `env`: optional CLI flags and extra environment variables.
- **Live update via API or UI**: save via **Settings > Apps > Add another App** or `PUT /acp/harnesses` (`client.acp.save(harnesses)`), which writes `<data_dir>/acp-harnesses.json` and reprobes Apps immediately (or edit `<data_dir>/acp-harnesses.json` on disk and restart the daemon).

Validate before saving:
```sh
node cli/rma-sdk.mjs validate-acp ~/.openremote/acp-harnesses.json
```
