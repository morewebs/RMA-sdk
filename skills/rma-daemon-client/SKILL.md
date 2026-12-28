---
name: rma-daemon-client
description: Build external apps, CLIs, automations, webhooks, or persistent Bots talking to the local RMA daemon HTTP + SSE API using `@morewebs/rma-sdk` (`RmaClient`).
---

# Building on the RMA Daemon HTTP/SSE API, Bots & Webhooks

## 1. Connect to the Local Daemon

RMA's loopback daemon binds `127.0.0.1:<port>` with **no `/api/` prefix** and publishes `<data_dir>/mcp-port` + `<data_dir>/token` (default `~/.openremote`, override `OPENREMOTE_DATA_DIR`).

Use `@morewebs/rma-sdk` (`packages/daemon-client/index.mjs`):
```js
import { RmaClient } from '@morewebs/rma-sdk'
const client = await RmaClient.connect()
```
- Never log or serialize the Bearer token (`RmaClient` keeps it in a private `#token` field).
- Every route except `GET /healthz`, `POST /hooks/{id}`, and `GET /cloud/callback` requires `Authorization: Bearer <token>` (including `GET /openapi.json`).
- Pass/reuse `requestId` on mutating endpoints when retrying (`client.receipts.get(requestId)` checks idempotency status).

## 2. Core Automation Patterns

- **Discover available Apps**: read `const { harnesses } = await client.capabilities()` (there is no `GET /harnesses` route). Fetch models via `client.harnesses.models(id)`.
- **Drive chats & stream SSE**:
  - `const chat = await client.chats.create({ app, workspace, model, effort, permissionMode, botId })` (pass `botId` to bind a persistent Bot's soul, memory, and bot MCP tools)
  - Manage declarative ACP harnesses live via `client.acp.list()` and `client.acp.save(harnesses)` (`GET` / `PUT /acp/harnesses`).
  - `await client.chats.send(chat.id, prompt)` (use `queue()` or `steer()` during an active turn)
  - Iterate `for await (const ev of client.chats.stream(chat.id, { after: 0, signal }))` and stop cleanly with `AbortController` on `turn.completed` (the answer arrives as `message.delta`).
  - Handle approvals via `client.chats.decisions(chat.id)` and `client.chats.answerDecision(decisionId, choice)`.
- **Safe experimentation with snapshots & fork**:
  - Inspect per-turn git snapshots via `client.chats.snapshots(chat.id)`.
  - Restore files with `client.chats.revert(chat.id, turnId, { mode: 'files_only' | 'files_and_rewind' })` (handle HTTP 409 `dirty_since_turn`).
  - Branch a conversation with `client.chats.fork(chat.id, { beforeMessageId })`.
- **Manage plugins, marketplaces, MCP servers, skills, projects, model endpoints, pairing**: use the matching namespaces (`client.plugins`, `client.marketplaces`, `client.mcpServers`, `client.skills`, `client.projects`, `client.modelEndpoints`, `client.pairing`) or `client.request(method, path, opts)` for any other route (`/browser/*`, `/github/*`, `/push/*`, `/agents/*`).
- **Webhooks**: trigger webhook-backed automation rules via `client.automations.triggerWebhook(hookId, key, payload)` (`POST /hooks/{id}?key=...` + `X-OpenRemote-Webhook-Key`; returns `{ fired: true | false }`).

## 3. Build & Import Persistent Bots

Create a bot folder with:
- `SOUL.md` (persona and rules; brief capped at 6,000 bytes)
- `MEMORY.md` (durable context; brief capped at 8,000 bytes; every `PUT /bots/{id}/memory` snapshots prior versions for `undoMemory()`)
- `acl.json` (requester/channel allowlist)
- `guard.json` (SafetyGuard `allow | ask | deny` rules)

Preview and import with `client.bots.import({ source_dir, bot_id, harness_id, dry_run: true })`, then `dry_run: false`. Remember `client.bots.list()` returns `{ bots: [...] }` and `client.bots.templates()` returns `{ templates: [...] }`. Note that external connector pollers (Telegram/Slack/Discord/GitHub/Linear) are staged modules not yet running live loops.

## 4. Verify Before Finishing

1. Run your client script or unit tests against mocked `fetch` (or a live daemon with `client.health()` + `client.capabilities()`).
2. Confirm Bearer tokens are never printed, logged, or hardcoded.
3. Confirm SSE streams pass an `AbortSignal` so processes exit cleanly instead of hanging on keep-alives.
