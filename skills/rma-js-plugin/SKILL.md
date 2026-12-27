---
name: rma-js-plugin
description: Build an RMA JavaScript UI plugin (`runtime: "js"`) - composer buttons (`composer_inputs`), sidebar views (`views`), settings/secrets with `sendTo`, `window.openremote.fetch`, microphone capture, or console chat actions.
---

# Building an RMA JavaScript Plugin

Read [`../rma-develop/references/contracts.md`](../rma-develop/references/contracts.md) for manifest caps, icons, and powers.

## 1. Folder & Manifest (`openremote.json`)

Create a folder containing `openremote.json` and your entry `.js` or `.html` files:
- Set `"api": 1`, `"runtime": "js"`, `"entry": "main.js"` (or `"view.html"`).
- Put composer buttons in `contributes.composer_inputs` (each button may omit `entry` to share top-level `entry`, or declare its own relative `.js`/`.html` file).
- Put panels in `contributes.views` with `"place": "sidebar"` and a relative `"entry"`.
- Declare only needed powers (`network`, `microphone`, `read_chats`, `agent_tools`).

## 2. Obey Sandbox & Frame Constraints

Every JS plugin runs inside `<iframe sandbox="allow-scripts">` with opaque `"null"` origin and `connect-src 'none'`:
- Persist state in `contributes.settings` (`localStorage`, `IndexedDB`, and cookies are unavailable).
- Attach events with `addEventListener` and build DOM nodes with `document.createElement` + `textContent` (inline `onclick` handlers and `eval` are blocked).
- Bundle scripts into a single file or load classic `<script src="...">` tags in order from an `.html` file (opaque frames cannot resolve relative ES module `import` paths).
- Inline CSS `url(...)` assets as `data:` URLs (RMA rewrites local `<link rel="stylesheet">` and `[src]`/`[poster]` automatically, not CSS `url()`).
- Style with RMA's injected dark theme variables (`--bg-app`, `--bg-side`, `--bg-hover`, `--bg-active`, `--line`, `--text-1`, `--text-2`, `--text-3`, `--accent`, `--green`, `--dot-idle`, `--radius`, `--font-sans`, `--text-size`) and disable transitions under both `:root[data-reduce-motion]` and `@media (prefers-reduced-motion: reduce)`.

## 3. Use `window.openremote` Correctly

- **Composer buttons**:
  1. Register `openremote.composer.onClick(async ({ input, composer }) => { ... })` at top level (early clicks before boot are replayed).
  2. Set `openremote.composer.setState(input, { state: 'busy', label: '...' }, { composer })` while working.
  3. Write with `composer.insert(text, { composer })` (<= 100k chars) or `composer.attach(blob, { composer, name })` (PNG/JPEG/GIF/WebP <= 5 MB).
  4. Always call `composer.setState(input, { state: 'idle' }, { composer })` in `finally` (ends the click grant cleanly).
- **HTTP & Secrets (`network` power)**:
  - Use `openremote.fetch(url, { method, headers, body, timeoutMs, signal })`.
  - Pass write-only secrets via header template `{{secret:key}}` (check `secrets.key === 'set'` first).
  - Scope secrets to a URL setting using `"sendTo": "base_url"` in `contributes.settings`.
  - For localhost / private-network APIs (e.g. local Whisper or Ollama), declare a `string` setting for the base URL and tell the user in `help` to save it explicitly (or click **Use default**), since manifest defaults never bypass SSRF protection.
- **Microphone (`microphone` power)**: call `navigator.mediaDevices.getUserMedia({ audio: true })` and call `track.stop()` on every track in `finally`.
- **Phones**: give buttons and fields `min-height: 44px` under `[data-phone]`. Offer choices with `openremote.sheet?.({ title, items })` (a sheet on a phone, a menu elsewhere) instead of drawing a menu, and use `openremote.haptic?.('confirm')` sparingly. For the whole screen, add a viewport meta with `viewport-fit=cover` and pad with `max(var(--safe-bottom), var(--keyboard-height))`. See `docs/js-plugins.md`, On a phone.
- **UI feedback**: use `openremote.ui.toast(text)` (<= 280 chars), `openremote.ui.openView(id)`, and `openremote.ui.openSettings()`.

## 4. Verify Before Finishing

1. Run `node cli/rma-sdk.mjs validate <plugin-dir>` and confirm `[PASS]` with zero errors.
2. Confirm no `fetch(`, `XMLHttpRequest`, `WebSocket`, `localStorage`, inline `onclick=`, or relative ES `import` statements appear in the plugin code.
3. Confirm every `composer.onClick` path resets button state to `'idle'` in `finally`, and every microphone path stops media tracks in `finally`.
