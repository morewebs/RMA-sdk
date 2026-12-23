---
name: rma-wasm-plugin
description: Build a sandboxed RMA WebAssembly plugin (`runtime: "wasm"`) - cross-platform agent tools compiled to `wasm32-unknown-unknown` with `or_alloc`/`or_call` and optional public-internet `openremote::http`.
---

# Building an RMA WebAssembly Plugin

Read [`../rma-develop/references/contracts.md`](../rma-develop/references/contracts.md) for tool limits (`<= 16` tools, `plugin.len + tool.len <= 45`, schema `<= 4,096` bytes).

## 1. Set Up the WASM Crate & Manifest

- Create a Rust library with `crate-type = ["cdylib"]` targeting `wasm32-unknown-unknown` (never WASI; RMA rejects any WASI import at install review).
- Use `packages/plugin-rust/crates/rma-wasm-sdk` (`export_wasm_plugin!(handle);`) or manually export `memory`, `or_alloc(len: i32) -> i32`, and `or_call(ptr: i32, len: i32) -> i64` returning `(out_ptr << 32) | out_len`.
- Configure `openremote.json` with `"api": 1`, `"runtime": "wasm"`, `"entry": "tool.wasm"`, `"contributes": { "tools": [...] }`, and `"powers": []` (add `"network"` ONLY if calling `openremote::http`/`take`).
- To hold requests to known addresses, or to reach a server on this computer, list them in top-level `"hosts"` with `"requires": ["network_hosts"]` (the validator refuses one without the other).
- For `contributes.hooks`, add `"requires": ["wasm_hooks"]` and export `or_hook`; `or_call` is then needed only for tools.

## 2. Respect Sandbox & Host Import Rules

Each tool call runs on a fresh `wasmi` instance (no state persists between calls):
- Input JSON shape: `{"tool", "arguments", "settings", "chat": {"id", "workspace", "harness", "model"}}`.
- Output JSON shape: `{"content":[{"type":"text","text":"..."}],"isError":false}`.
- Keep `openremote::http` and `openremote::take` completely unreferenced unless `"powers": ["network"]` is declared - unused WASM imports still cause install rejection.
- Stay inside hard limits: ~2B fuel instructions, 64 MiB linear memory, 32 MiB `.wasm` binary, 16 MiB IO JSON, 16 public-internet HTTP requests/call (30s each; private/loopback IPs blocked; redirects not followed).
- Prefer release size optimization (`opt-level = "s"`, `lto = true`, `strip = true`).

## 3. Build & Verify Before Finishing

1. Ensure target installed (`rustup target add wasm32-unknown-unknown`) and build:
   `cargo build --release --target wasm32-unknown-unknown` (with `--remap-path-prefix` for the source, cargo, rustup and target folders, as the `build.sh` from `rma-sdk init` does)
2. Copy `target/wasm32-unknown-unknown/release/<crate>.wasm` to `tool.wasm` inside the plugin folder, and bump `version` with every shipped change.
3. Run `node cli/rma-sdk.mjs validate <plugin-dir>` and confirm `[PASS]`.
4. Verify the compiled `.wasm` exports `memory`, `or_alloc`, and `or_call` and imports only allowed `"openremote"` functions (and zero `wasi_*` modules).
