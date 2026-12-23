# WebAssembly Plugins (`runtime: "wasm"`)

WASM plugins run **inside the RMA daemon** on the sandboxed `wasmi` interpreter. One compiled `.wasm` binary works on Windows, macOS, and Linux with zero native OS permissions, no filesystem access, no environment variables, and no WASI. Each tool call executes on a fresh instance so nothing leaks across calls or chats.

Working example & Rust crate:
- Example: [`examples/04-wasm-json-tools`](../examples/04-wasm-json-tools)
- Rust helper crate: [`packages/plugin-rust/crates/rma-wasm-sdk`](../packages/plugin-rust/crates/rma-wasm-sdk)

## Manifest (`openremote.json`)

```json
{
  "api": 1,
  "name": "json-tools",
  "version": "0.1.0",
  "description": "Sandboxed JSON formatting and slugify tools.",
  "runtime": "wasm",
  "entry": "tool.wasm",
  "powers": [],
  "contributes": {
    "tools": [
      {
        "name": "json_format",
        "description": "Validate and format a JSON string.",
        "input_schema": {
          "type": "object",
          "properties": { "json": { "type": "string" } },
          "required": ["json"]
        },
        "read_only": true,
        "timeout_secs": 15
      }
    ]
  }
}
```

Add `"powers": ["network"]` ONLY if your module calls `openremote::http` / `openremote::take`. RMA refuses any WASM module at install review that imports functions its powers do not grant (including any WASI import!).

Two more things the manifest can say, each with its word in `requires`:
- [`hosts`](manifest-reference.md#hosts) (`network_hosts`): the addresses `http` may ask. It is the way to reach a server on this computer, such as `http://localhost:8888`, and a short list keeps the secrets your module holds from going elsewhere.
- [`contributes.hooks`](manifest-reference.md#contributeshooks-process-wasm-and-js-with-wasm_hooks-or-js_hooks) (`wasm_hooks`): the module then exports `or_hook`, beside `or_call` if it has tools. `rma-sdk validate` checks a built module for both.

## ABI Contract

### Required Exports
1. `memory` - linear memory
2. `or_alloc(len: i32) -> i32` - allocate `len` bytes and return pointer
3. `or_call(ptr: i32, len: i32) -> i64` - read `len` bytes of UTF-8 JSON from `ptr`, write response JSON into linear memory, and return `(out_ptr << 32) | out_len`

### Input JSON Passed to `or_call`
```json
{
  "tool": "json_format",
  "arguments": { "json": "{\"a\":1}" },
  "settings": { "separator": "-" },
  "chat": {
    "id": "uuid",
    "workspace": "/repo",
    "harness": "claude",
    "model": "claude-sonnet-4-6"
  }
}
```

### Output JSON Returned from `or_call`
Standard MCP tool result (`{"content":[{"type":"text","text":"..."}],"isError":false}`), or a plain JSON string (auto-wrapped as one text item).

### Allowed Host Imports (module `"openremote"`)

| Function | Signature | Required Power | Behavior |
|---|---|---|---|
| `log` | `(ptr: i32, len: i32)` | none | Writes one line (<= 4,096 bytes) to daemon stderr |
| `http` | `(ptr: i32, len: i32) -> i32` | `network` | Performs one public-internet HTTP request; returns response JSON byte length |
| `take` | `(ptr: i32, len: i32) -> i32` | `network` | Copies the previous `http` response JSON into memory at `ptr`; returns bytes copied |

`http` request JSON:
```json
{"method":"GET","url":"https://api.example.com/v1/items","headers":{"accept":"application/json"},"body":null,"content_type":null}
```
`http` response JSON:
```json
{"status":200,"headers":{"content-type":"application/json"},"body":"..."}
```
(Non-UTF-8 bodies arrive in `body_base64`; transport errors arrive in `{"error":"..."}`.)

## Hard Sandbox Limits

- **No WASI**: compile with `--target wasm32-unknown-unknown`, never `wasm32-wasip1`.
- **Fuel**: ~2 billion instructions per call (several seconds of CPU).
- **Memory**: 64 MiB linear memory, 1 instance, max 4 tables / 100,000 table elements.
- **Sizes**: max 32 MiB `.wasm` module; max 16 MiB input or output JSON.
- **Concurrency**: max 4 concurrent calls (additional calls queue within `timeout_secs`).
- **Network (`http`)**: max 16 requests per call, 30s timeout each, **public internet IPs only** (all loopback, private, link-local, metadata, CGNAT, and mapped IPv6 non-public ranges are blocked; DNS pinned; redirects never followed; reserved headers stripped).

## Building with Rust (`rma-wasm-sdk`)

```sh
rustup target add wasm32-unknown-unknown
cargo build --release --target wasm32-unknown-unknown
cp target/wasm32-unknown-unknown/release/<crate_name>.wasm tool.wasm
```

With `rma-wasm-sdk`, `export_wasm_plugin!(handle);` wires `or_alloc` and `or_call` automatically, and `rma_wasm_sdk::http::request(...)` is placed in its own submodule so pure-compute plugins never emit unused `http`/`take` imports.
