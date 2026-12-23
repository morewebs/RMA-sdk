#!/usr/bin/env bash
# Builds tool.wasm.
# When anything you ship changes, bump "version" in openremote.json: RMA only
# offers an update when the version differs.
set -euo pipefail
cd "$(dirname "$0")"

# Nothing built here may carry this computer's paths.
native() { if command -v cygpath >/dev/null 2>&1; then cygpath -w "$1"; else printf '%s' "$1"; fi; }
flag() { printf -- '--remap-path-prefix=%s=%s' "$(native "$1")" "$2"; }
sep=$(printf '\037')
# Cargo says where it builds: a cargo config file can move it.
target=$(cargo metadata --format-version 1 --no-deps --manifest-path Cargo.toml |
  sed -n 's/.*"target_directory":"\([^"]*\)".*/\1/p' | sed 's/\\\\/\\/g')
[ -n "$target" ] || { echo "cargo did not say where it builds" >&2; exit 1; }
if command -v cygpath >/dev/null 2>&1; then target=$(cygpath -u "$target"); fi
CARGO_ENCODED_RUSTFLAGS="$(flag "$(cd ../.. && pwd)" /rma-sdk)$sep$(flag "${CARGO_HOME:-$HOME/.cargo}" /cargo)$sep$(flag "${RUSTUP_HOME:-$HOME/.rustup}" /rustup)$sep$(flag "$target" /target)"
export CARGO_ENCODED_RUSTFLAGS
# Stripping also keeps the debug-file path out of a Windows .exe.
export CARGO_PROFILE_RELEASE_STRIP=symbols

cargo build --release --target wasm32-unknown-unknown
cp "$target/wasm32-unknown-unknown/release/json_tools.wasm" tool.wasm
