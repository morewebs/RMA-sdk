# Daemon HTTP/SSE API, `@morewebs/rma-sdk`, Bots & Automations

RMA's local Rust daemon exposes a loopback HTTP + Server-Sent Events API (`127.0.0.1:<port>`) with zero `/api/` prefix, Bearer authentication, idempotent mutating requests, and an OpenAPI 3.1.0 document at `GET /openapi.json`.

Working examples:
- Daemon client & SSE streaming: [`examples/08-daemon-automation-client`](../examples/08-daemon-automation-client)
- Persistent Bot folder: [`examples/09-bot-starter`](../examples/09-bot-starter)
- SDK source: [`packages/daemon-client`](../packages/daemon-client) (synced with `@morewebs/rma-sdk`)

---

## Connecting to the Local Daemon

When RMA runs, the daemon publishes two owner-only files in `<data_dir>` (default `~/.openremote`, override `OPENREMOTE_DATA_DIR`):
- `<data_dir>/mcp-port` - current loopback TCP port
- `<data_dir>/token` - Bearer token (`Authorization: Bearer <token>`)

With `@morewebs/rma-sdk`, auto-discover and connect in one line:

```js
import { RmaClient } from '@morewebs/rma-sdk'

const client = await RmaClient.connect()
const { daemon, harnesses } = await client.capabilities()
```

Environment overrides checked by `RmaClient.connect()` / `discoverDaemon()`:
- `RMA_API_URL` or `OPENREMOTE_API_URL`
- `RMA_TOKEN` or `OPENREMOTE_TOKEN`
- `OPENREMOTE_DATA_DIR`

Only three endpoints skip Bearer auth: `GET /healthz`, `POST /hooks/{id}` (uses per-rule webhook secret), and `GET /cloud/callback`. All other routes (including `GET /openapi.json`) require `Authorization: Bearer <token>`.

---

## Key Route Groups & SDK Methods

### Chats & Streaming SSE (`client.chats`)
- `chats.list()` -> `GET /sessions`
- `chats.create({ app, workspace, model, effort, permissionMode, fast, botId })` -> `POST /sessions` (passing `botId` binds a persistent Bot's `SOUL.md`, `MEMORY.md`, and bot MCP tools to the chat)
- `chats.get(id)` / `chats.delete(id)` -> `GET` / `DELETE /sessions/{id}`
- `chats.send(id, text, { mentionedChats })` -> `POST /sessions/{id}/prompts`
- `chats.queue(id, text)` / `chats.steer(id, text)` -> `POST /sessions/{id}/queue` | `/steer`
- `chats.interrupt(id)` / `chats.stop(id)` / `chats.resume(id)`
- `chats.setSettings(id, { model, effort, fast, permission_mode })` / `chats.rename(id, title)`
- `chats.decisions(id)` / `chats.answerDecision(decisionId, choice)` -> approve/answer pending tool decisions
- `chats.snapshots(id)` -> `GET /sessions/{id}/snapshots` (per-turn shadow git snapshots under `refs/openremote/snapshots/<chat>/<turn>`)
- `chats.revert(id, turnId, { mode: 'files_only' | 'files_and_rewind', force })` -> restore workspace files; returns HTTP 409 `dirty_since_turn` with `modified_paths` if edited externally unless `force: true`
- `chats.fork(id, { beforeMessageId, exclusive })` -> branch a local chat without mutating the original
- `chats.wake(id)` / `chats.recovery(id)` -> wake idle-sleeping sessions or inspect transcript health
- `for await (const ev of client.chats.stream(id, { after: 0, signal }))` -> `GET /sessions/{id}/events?after=0` (SSE stream with monotonic sequence cursors and 15s keep-alives)

### Plugins, Marketplaces, Harnesses, MCP, Projects, Skills & Model Endpoints
- `client.harnesses.models(id)` / `refreshCatalog(id)`
- `client.acp.{list, save}` (`GET` / `PUT /acp/harnesses` - persists `acp-harnesses.json` and reprobes Apps immediately)
- `client.plugins.{list, stage, installStaged, cancelStaged, setEnabled, remove, getSettings, saveSettings, request, readFile}`
- `client.marketplaces.{list, add, catalog, refresh, setEnabled, remove}`
- `client.mcpServers.{list, add, remove, setEnabled, setKey}`
- `client.projects.{list, create, remove}`
- `client.skills.{list, toggle}`
- `client.modelEndpoints.{list, create, remove, setEnabled, setDefault, models}` (custom OpenAI-compatible endpoints; currently wired for live execution on `claude`)
- `client.machines.{list, get, create, remove}`
- `client.pairing.{phones, mintCode, mintWorkspaceCode, cancel, revoke}` (account-free QR guest pairing over the outbound relay)
- `client.receipts.get(requestId)` -> inspect idempotency state for any mutating request
- `client.request(method, path, opts)` -> escape hatch for any route not yet wrapped (such as `/browser/*`, `/github/*`, `/push/*`, `/agents/*`, `/git/places`)

---

## Persistent Bots (`client.bots`)

Bots are local file-backed assistants under `<data_dir>/bots/<bot-id>/` with editable identity, undoable memory, access control, Safety Guard rules, and an immutable JSONL audit log:

```text
my-bot/
  SOUL.md        # System persona, rules, and operating constraints (brief capped at 6,000 bytes)
  MEMORY.md      # Durable memory (brief capped at 8,000 bytes; every PUT saves a snapshot for undo)
  acl.json       # Access-control policy (default_policy, allowed_requesters, allowed_channels)
  guard.json     # SafetyGuard tool/command rules (allow / ask / deny)
```

Import a starter folder via API:
```js
const preview = await client.bots.import({
  source_dir: '/path/to/examples/09-bot-starter',
  bot_id: 'triage-bot',
  harness_id: 'claude',
  dry_run: true,
})
const created = await client.bots.import({
  source_dir: '/path/to/examples/09-bot-starter',
  bot_id: 'triage-bot',
  harness_id: 'claude',
  dry_run: false,
})
```

Note response shapes: `GET /bots` returns `{ bots: [...] }` and `GET /bots/templates` returns `{ templates: [...] }`.
Pass `botId` to `client.chats.create({ app, workspace, botId })` to launch a live chat backed by that bot's `SOUL.md`, `MEMORY.md`, and self-scoped bot MCP tools. External chat connector pollers (Telegram/Slack/Discord/GitHub/Linear) remain staged daemon modules.

---

## Scheduled Automations & Webhooks (`client.automations`)

Automations run recurring or webhook-triggered prompts on a chosen App and workspace:
- Manage rules via `client.automations.{list, create, remove, setEnabled, run}`.
- Trigger webhook-backed rules locally without a daemon Bearer token:
  ```js
  await client.automations.triggerWebhook(ruleId, webhookSecret, { event: 'ci_failed', sha: 'abc123' })
  ```
  RMA deduplicates identical raw payloads and returns HTTP 200 `{ fired: true | false }`.

---

## Self-Hosted Relay & Custom Peer Clients

For multi-machine E2EE sync or custom web/mobile clients:
- RMA's zero-knowledge Noise KK relay (`openremote-relay`) can be self-hosted (see `RMA-app/docs/self-hosting-relay.md`) with `/v1/openremote/relay` and `/v1/openremote/g/{room}` endpoints.
- Peer devices reach only allowlisted daemon routes (`PEER_ROUTES`, listed in `RMA-app/docs/cloud-trust-model.md`) across 4 trust tiers (`Sync`, `Machine`, `Chat`, `Read`) over Noise KK + binary stream framing (`openremote-webpeer`).
