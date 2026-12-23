---
name: rma-develop
description: Architect and route any build on top of RMA (OpenRemote) - plugins, composer buttons, sidebar views, WASM tools, process tools, custom harnesses, ACP configs, content packs, bots, webhooks, marketplaces, or daemon API clients.
---

# Developing on Top of RMA

Route any RMA extension idea to the narrowest runtime that fits, then follow that surface's specialist skill. Read [`references/contracts.md`](references/contracts.md) whenever you need exact wire identifiers, validation caps, powers, or icon names.

## 1. Pick the Right Extension Surface

Match the user's goal to the minimal-power surface:

| What they want to build | Surface | Specialist skill |
|---|---|---|
| Composer button, sidebar view, web API widget, dictation/mic UI | JS Plugin (`runtime: "js"`) | `rma-js-plugin` |
| Sandboxed agent tools (parsing, math, transforms, public HTTP APIs) | WASM Plugin (`runtime: "wasm"`) | `rma-wasm-plugin` |
| Local CLI wrapper, filesystem tools, turn hooks (memory, added context), something set up with buttons and a status (a local server), or full-stack agent tools + sidebar UI | Process Plugin (`runtime: "process"`) | `rma-process-plugin` |
| Add a new coding-agent CLI as a first-class RMA App | Harness Plugin (`harness` block) or ACP (`acp-harnesses.json`) | `rma-harness-plugin` |
| Share skills, `/` commands, `@` agents, hooks, MCP servers, or a marketplace | Content Plugin (`runtime: "content"`) / Marketplace | `rma-content-plugin` |
| External script, dashboard, CI runner, persistent Bot, or webhook automation | Daemon HTTP/SSE API (`@morewebs/rma-sdk`) | `rma-daemon-client` |

A single folder may combine Claude Code content (`skills/`, `commands/`, `agents/`, `.mcp.json`) with `openremote.json`, and a single `process` plugin may carry both a `harness` block and `contributes.tools` + `views`.

## 2. Core Contracts Every RMA Extension Obeys

- **Wire identifiers still say `openremote`**: manifest is `openremote.json`, browser global is `window.openremote`, WASM import module is `"openremote"`, env vars are `OPENREMOTE_PLUGIN_{ID,ROOT,DATA}`, daemon dir is `~/.openremote`, and MCP tool names are `mcp__openremote__<plugin>__<tool>`.
- **Review-and-pin trust**: RMA approves `powers` and `contributes` once at install review and reads the pinned install record forever. Declare only powers you genuinely use.
- **Confined files**: every path in `openremote.json` (`entry`, `harness.driver`, view/button `entry`) must resolve to a regular file inside the plugin folder. Bare PATH binaries (`node`, `python3`) are refused.
- **Only `sidebar` views render today**: set `views[].place` to `"sidebar"`.

## 3. Standard Build & Verification Loop

1. Scaffold with `node cli/rma-sdk.mjs init <template> <name>` (or create files matching `schemas/openremote.schema.json`).
2. Implement the runtime using the matching specialist skill.
3. Validate statically: `node cli/rma-sdk.mjs validate <plugin-dir>` (must report `[PASS]` with zero errors).
4. For `process` or `harness` plugins, compile the binary for the target OS and pass `smoke-process` or `smoke-harness`.
5. For user handoff, provide the exact install path: **Plugins > Install from a file or link > Folder** (or `acp-harnesses.json` / `POST /bots/import` / marketplace repo URL).

**Done when:** the manifest validates cleanly, compiled artifacts (if any) pass protocol smoke tests, and every power requested is minimal and accurate.
