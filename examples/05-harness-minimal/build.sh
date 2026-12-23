#!/usr/bin/env bash
# Builds minimal-harness-driver for this system into the place openremote.json names:
#   bin/windows-x64/minimal-harness-driver.exe, bin/linux-x64/minimal-harness-driver, bin/macos/minimal-harness-driver (universal)
# When anything you ship changes, bump "version" in openremote.json: RMA only
# offers an update when the version differs.
set -euo pipefail
cd "$(dirname "$0")"

# Nothing built here may carry this computer's paths.
native() { if command -v cygpath >/dev/null 2>&1; then cygpath -w "$1"; else printf '%s' "$1"; fi; }
flag() { printf -- '--remap-path-prefix=%s=%s' "$(native "$1")" "$2"; }
sep=$(printf '\037')
# Cargo says where it builds: a cargo config file can move it.
target=$(cargo metadata --format-version 1 --no-deps --manifest-path driver/Cargo.toml |
  sed -n 's/.*"target_directory":"\([^"]*\)".*/\1/p' | sed 's/\\\\/\\/g')
[ -n "$target" ] || { echo "cargo did not say where it builds" >&2; exit 1; }
if command -v cygpath >/dev/null 2>&1; then target=$(cygpath -u "$target"); fi
CARGO_ENCODED_RUSTFLAGS="$(flag "$(cd ../.. && pwd)" /rma-sdk)$sep$(flag "${CARGO_HOME:-$HOME/.cargo}" /cargo)$sep$(flag "${RUSTUP_HOME:-$HOME/.rustup}" /rustup)$sep$(flag "$target" /target)"
export CARGO_ENCODED_RUSTFLAGS
# Stripping also keeps the debug-file path out of a Windows .exe.
export CARGO_PROFILE_RELEASE_STRIP=symbols

case "$(uname -s)" in
  MINGW* | MSYS* | CYGWIN*)
    cargo build --release --manifest-path driver/Cargo.toml
    mkdir -p bin/windows-x64
    cp "$target/release/minimal-harness-driver.exe" bin/windows-x64/minimal-harness-driver.exe
    ;;
  Darwin)
    # First: rustup target add aarch64-apple-darwin x86_64-apple-darwin
    for arch in aarch64 x86_64; do
      cargo build --release --manifest-path driver/Cargo.toml --target "$arch-apple-darwin"
    done
    mkdir -p bin/macos
    lipo -create -output bin/macos/minimal-harness-driver "$target/aarch64-apple-darwin/release/minimal-harness-driver" "$target/x86_64-apple-darwin/release/minimal-harness-driver"
    chmod +x bin/macos/minimal-harness-driver
    ;;
  Linux)
    if [ "$(uname -m)" != x86_64 ]; then
      echo "bin/linux-x64 takes an x86_64 build" >&2
      exit 1
    fi
    cargo build --release --manifest-path driver/Cargo.toml
    mkdir -p bin/linux-x64
    cp "$target/release/minimal-harness-driver" bin/linux-x64/minimal-harness-driver
    chmod +x bin/linux-x64/minimal-harness-driver
    ;;
  *)
    echo "unsupported system: $(uname -s)" >&2
    exit 1
    ;;
esac
