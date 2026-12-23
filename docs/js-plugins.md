# JavaScript Plugins (`runtime: "js"`)

JavaScript plugins run inside the RMA console in a tightly sandboxed iframe (`sandbox="allow-scripts"`, opaque `"null"` origin). They require zero native binaries, work identically on every OS, and can add composer buttons, sidebar views, settings, microphone capture, chat orchestration, and daemon-proxied HTTP calls.

Working examples:
- [`examples/01-js-prompt-templates`](../examples/01-js-prompt-templates) - composer button + sidebar view + settings + theme tokens
- [`examples/02-js-api-fetcher`](../examples/02-js-api-fetcher) - `openremote.fetch` + write-only `secret` + `sendTo` + localhost pattern
- TypeScript declarations & DOM helpers: [`packages/plugin-js`](../packages/plugin-js)

## Sandbox & Page Boot Rules

Every JS plugin page (and every Process plugin UI page) runs under strict isolation:

- **Opaque origin**: no access to parent DOM, `localStorage`, `sessionStorage`, `IndexedDB`, or cookies. Persist user configuration in `contributes.settings`.
- **No direct network**: CSP sets `connect-src 'none'`, `frame-src 'none'`, `form-action 'none'`. `fetch()`, `XMLHttpRequest`, and `WebSocket` are blocked; use `window.openremote.fetch()` instead.
- **No inline event handlers or `eval`**: `onclick="..."` and `javascript:` links do not run. Attach handlers with `addEventListener`.
- **Local assets only**:
  - `.html` entries inline local `<link rel="stylesheet">` files and convert local `[src]` / `video[poster]` assets into `data:` URLs. CSS `url(...)` references are not rewritten - inline them as `data:` URLs.
  - `.js` / `.mjs` entries run as a single blob script. Bare ES module `import` statements across multiple files cannot resolve inside the opaque frame - bundle into one file or load classic `<script src="...">` tags in order from an `.html` entry.
- **Lazy startup**: composer buttons spawn no hidden iframe until the user clicks a button for the first time.
- **Built-in RMA dark theme**: RMA injects CSS variables on `:root` (`--bg-app`, `--bg-side`, `--bg-hover`, `--bg-active`, `--line`, `--text-1`, `--text-2`, `--text-3`, `--accent`, `--green`, `--dot-idle`, `--radius`, `--font-sans`) and sets `<html data-reduce-motion>` when the user enables Reduce Motion. Always disable animations under both `:root[data-reduce-motion]` and `@media (prefers-reduced-motion: reduce)`.

## Complete `window.openremote` API (`version: 1`)

Every method returns a Promise and rejects with a plain-English `Error` if a power is missing or a grant expired.

### Metadata
- `openremote.version` -> `1`
- `openremote.plugin` -> `{ id, name, version, powers }` (from the approved install record)
- `openremote.place` -> `'background'` (composer button frame) or `'view'` (sidebar view)
- `openremote.view` -> view `id` when `place === 'view'`, else `null`

### Composer (`contributes.composer_inputs`)
Writing to a composer requires an active **click grant** created when the user clicks your button in that composer. The grant ends when you call `setState(..., { state: 'idle' })`, the composer closes or switches chats, 5 minutes elapse, or the plugin is disabled. Plugins can never send messages automatically.

- `openremote.composer.onClick(handler)` -> `handler({ input, composer })`; returns unsubscribe function. Clicks that fired before your script finished booting are queued and replayed to your first handler.
- `openremote.composer.insert(text, { composer })` -> inserts up to 100,000 chars at cursor/selection with smart word spacing.
- `openremote.composer.attach(file, { composer, name, type })` -> attaches PNG, JPEG, GIF, or WebP up to 5 MB (`Blob`, `File`, `ArrayBuffer`, or typed array).
- `openremote.composer.setState(inputId, { state, label, title }, { composer })` -> `state`: `'idle' | 'active' | 'busy'`; `label` <= 40 chars; `title` <= 120 chars. Calling `'idle'` ends the grant.

### Chats (`read_chats` / `agent_tools` powers; JS plugins only)
- `openremote.chats.list()` (`read_chats`) -> `{ chats: [{ id, title, harness, model, status, workspace, updated_at }] }`
- `openremote.chats.read(id)` (`read_chats`) -> `{ text }`
- `openremote.chats.start({ harness, text, workspace, model })` (`agent_tools`) -> `{ chat }`
- `openremote.chats.steer(id, text)` (`agent_tools`) -> `{ queued: true }`
- `openremote.chats.stop(id)` (`agent_tools`) -> `{ stopped: true }`

### Network (`network` power; JS plugins only)
- `openremote.fetch(url, init)` -> returns a standard `Response`.
  - Methods: `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`.
  - Body: string, `ArrayBuffer`/view, `Blob`, `URLSearchParams`, or `FormData` (not `ReadableStream`), up to 48 MiB.
  - `timeoutMs`: default 120,000 ms, max 300,000 ms. Supports `AbortSignal`.
  - **SSRF & localhost rule**: only public internet `http`/`https` hosts are reachable by default (loopback, RFC1918, link-local, metadata `169.254.169.254`, IPv6 ULA/loopback are refused, DNS is pinned, redirects are never auto-followed). To allow a local server (e.g. local Whisper or Ollama at `http://127.0.0.1:8080/v1`), declare a `string` setting for the address and instruct the user to save it (typing it or clicking **Use default**) - manifest defaults alone never unlock private IPs.
  - **Named addresses**: with [`hosts`](manifest-reference.md#hosts) in the manifest (`"requires": ["network_hosts"]`), requests go only to those addresses and to ones the user typed into a `string` setting. A listed `http://localhost:<port>` is reachable without a setting.
  - **Write-only secrets**: reference a declared secret in any header value as `{{secret:key}}`. The daemon injects the real secret outbound. If the secret is unset, that header is omitted. With `sendTo: "base_url"`, the daemon refuses to send the secret to any URL outside the user-saved `base_url`.

### Microphone (`microphone` power)
- Call `navigator.mediaDevices.getUserMedia({ audio: true })` directly inside your frame.
- Always stop every track (`stream.getTracks().forEach((t) => t.stop())`) immediately when recording ends so the OS mic indicator turns off.

### Settings, Files & Console UI
- `openremote.settings.get()` -> `{ values, secrets }` (every secret is `'set'` or `'unset'`, never its raw value)
- `openremote.settings.onChange(handler)` -> notified whenever the user saves plugin settings
- `openremote.files.read(path, { as: 'text' | 'arraybuffer' | 'blob' | 'dataurl' })` -> reads files confined to your plugin folder
- `openremote.ui.toast(text)` -> notification toast (<= 280 chars) attributed to your plugin
- `openremote.ui.openView(viewId?)` -> opens your sidebar view (first view if omitted)
- `openremote.ui.openSettings()` -> opens Settings scrolled to your plugin

### Process Plugin UI Pages
When a `process` plugin contributes `views` or `composer_inputs`, those pages run in this exact same sandboxed frame with one difference: `openremote.chats.*` and `openremote.fetch` are refused in the frame, and instead the page calls its native backend via:
- `openremote.program.request(name, params)` (`name` <= 100 chars, 60s timeout) -> arrives at the process binary as JSON-RPC method `ui/request`.

### Keyboard Forwarding
When your sidebar view has focus and the user presses a Ctrl/Cmd/Alt navigation chord outside text inputs that you did not `preventDefault()`, RMA forwards allowlisted navigation shortcuts (new chat, command palette, search, sidebar toggle, pane focus 1-4, main views) back to the app. Destructive chat actions are never forwarded.
