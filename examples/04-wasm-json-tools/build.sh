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
target="${CARGO_TARGET_DIR:-$PWD/target}"
CARGO_ENCODED_RUSTFLAGS="$(flag "$(cd ../.. && pwd)" /rma-sdk)$sep$(flag "${CARGO_HOME:-$HOME/.cargo}" /cargo)$sep$(flag "${RUSTUP_HOME:-$HOME/.rustup}" /rustup)$sep$(flag "$target" /target)"
export CARGO_ENCODED_RUSTFLAGS
# Stripping also keeps the debug-file path out of a Windows .exe.
export CARGO_PROFILE_RELEASE_STRIP=symbols

cargo build --release --target wasm32-unknown-unknown
cp "$target/wasm32-unknown-unknown/release/json_tools.wasm" tool.wasm
