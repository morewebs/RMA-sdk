#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
cargo build --release --manifest-path program/Cargo.toml
out="${CARGO_TARGET_DIR:-program/target}/release"
if [[ "${OS:-}" == "Windows_NT" ]]; then
  mkdir -p bin/windows-x64
  cp "$out/turn-memory.exe" bin/windows-x64/turn-memory.exe
else
  mkdir -p bin
  cp "$out/turn-memory" bin/turn-memory
  chmod +x bin/turn-memory
fi
