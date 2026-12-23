/**
 * Project scaffolder for every RMA extension surface.
 * Generates clean, valid, install-ready folders with zero guesswork.
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const TEMPLATES = [
  'js-composer',
  'js-view',
  'process-tools',
  'process-fullstack',
  'process-hooks',
  'process-setup',
  'wasm-tools',
  'harness',
  'content',
  'acp',
  'bot',
  'daemon-client',
  'marketplace',
];

// A shipped binary must not carry the builder's paths (user folder, checkout,
// cargo, rustup, target folder). The last matching remap wins.
function remapBlock(source, alias, manifest) {
  // Raw, so the sed program reaches the script as written.
  const askCargo = String.raw`# Cargo says where it builds: a cargo config file can move it.
target=$(cargo metadata --format-version 1 --no-deps --manifest-path ${manifest} |
  sed -n 's/.*"target_directory":"\([^"]*\)".*/\1/p' | sed 's/\\\\/\\/g')
[ -n "$target" ] || { echo "cargo did not say where it builds" >&2; exit 1; }
if command -v cygpath >/dev/null 2>&1; then target=$(cygpath -u "$target"); fi
`;
  return `# Nothing built here may carry this computer's paths.
native() { if command -v cygpath >/dev/null 2>&1; then cygpath -w "$1"; else printf '%s' "$1"; fi; }
flag() { printf -- '--remap-path-prefix=%s=%s' "$(native "$1")" "$2"; }
sep=$(printf '\\037')
${askCargo}CARGO_ENCODED_RUSTFLAGS="$(flag "${source}" ${alias})$sep$(flag "\${CARGO_HOME:-$HOME/.cargo}" /cargo)$sep$(flag "\${RUSTUP_HOME:-$HOME/.rustup}" /rustup)$sep$(flag "$target" /target)"
export CARGO_ENCODED_RUSTFLAGS
# Stripping also keeps the debug-file path out of a Windows .exe.
export CARGO_PROFILE_RELEASE_STRIP=symbols
`;
}

const VERSION_NOTE = `# When anything you ship changes, bump "version" in openremote.json: RMA only
# offers an update when the version differs.`;

// build.sh for a native program: `dir` holds its Cargo.toml, `bin` is its name.
export function nativeBuildScript(dir, bin, { source = '$PWD', alias = '/plugin' } = {}) {
  const build = `cargo build --release --manifest-path ${dir}/Cargo.toml`;
  return `#!/usr/bin/env bash
# Builds ${bin} for this system into the place openremote.json names:
#   bin/windows-x64/${bin}.exe, bin/linux-x64/${bin}, bin/macos/${bin} (universal)
${VERSION_NOTE}
set -euo pipefail
cd "$(dirname "$0")"

${remapBlock(source, alias, `${dir}/Cargo.toml`)}
case "$(uname -s)" in
  MINGW* | MSYS* | CYGWIN*)
    ${build}
    mkdir -p bin/windows-x64
    cp "$target/release/${bin}.exe" bin/windows-x64/${bin}.exe
    ;;
  Darwin)
    # First: rustup target add aarch64-apple-darwin x86_64-apple-darwin
    for arch in aarch64 x86_64; do
      ${build} --target "$arch-apple-darwin"
    done
    mkdir -p bin/macos
    lipo -create -output bin/macos/${bin} "$target/aarch64-apple-darwin/release/${bin}" "$target/x86_64-apple-darwin/release/${bin}"
    chmod +x bin/macos/${bin}
    ;;
  Linux)
    if [ "$(uname -m)" != x86_64 ]; then
      echo "bin/linux-x64 takes an x86_64 build" >&2
      exit 1
    fi
    ${build}
    mkdir -p bin/linux-x64
    cp "$target/release/${bin}" bin/linux-x64/${bin}
    chmod +x bin/linux-x64/${bin}
    ;;
  *)
    echo "unsupported system: $(uname -s)" >&2
    exit 1
    ;;
esac
`;
}

// build.sh for a WASM tool module.
export function wasmBuildScript(crate, { source = '$PWD', alias = '/plugin' } = {}) {
  return `#!/usr/bin/env bash
# Builds tool.wasm.
${VERSION_NOTE}
set -euo pipefail
cd "$(dirname "$0")"

${remapBlock(source, alias, 'Cargo.toml')}
cargo build --release --target wasm32-unknown-unknown
cp "$target/wasm32-unknown-unknown/release/${crate}.wasm" tool.wasm
`;
}

// The per-system entry of a process plugin whose program is named `bin`.
function programEntry(bin) {
  return {
    command: `bin/${bin}`,
    args: [],
    windows: { command: `bin/windows-x64/${bin}.exe`, args: [] },
    macos: { command: `bin/macos/${bin}`, args: [] },
    linux: { command: `bin/linux-x64/${bin}`, args: [] },
  };
}

function writeFiles(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
}

function toTitle(kebab) {
  return kebab
    .split('-')
    .map((p) => (p ? p[0].toUpperCase() + p.slice(1) : ''))
    .join(' ');
}

function toSnake(kebab) {
  return kebab.replace(/-/g, '_');
}

export function scaffoldProject(template, name, targetBase = process.cwd()) {
  if (!TEMPLATES.includes(template)) {
    throw new Error(`Unknown template '${template}'. Choose one of: ${TEMPLATES.join(', ')}`);
  }
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(name)) {
    throw new Error(`Invalid name '${name}': use lowercase letters, digits, and dashes (letter first, <= 64 chars)`);
  }

  const outDir = resolve(targetBase, name);
  if (existsSync(outDir)) {
    throw new Error(`Target directory already exists: ${outDir}`);
  }

  const title = toTitle(name);
  const snake = toSnake(name);

  if (template === 'js-composer') {
    writeFiles(outDir, {
      'openremote.json': JSON.stringify(
        {
          api: 1,
          name,
          version: '0.1.0',
          description: `${title} composer action for RMA.`,
          runtime: 'js',
          entry: 'main.js',
          powers: [],
          contributes: {
            composer_inputs: [{ id: 'insert', label: title.slice(0, 40), icon: 'sparkle' }],
            settings: [
              {
                key: 'snippet',
                type: 'string',
                label: 'Snippet text',
                help: 'Text inserted into the composer when clicked.',
                default: 'Review this diff for edge cases and missing tests.',
              },
            ],
          },
        },
        null,
        2,
      ) + '\n',
      'main.js': `'use strict'
const or = window.openremote

or.composer.onClick(async ({ input, composer }) => {
  if (input !== 'insert') return
  await or.composer.setState('insert', { state: 'busy', label: 'Inserting' }, { composer })
  try {
    const { values } = await or.settings.get()
    const snippet = values.snippet || 'Review this diff for edge cases and missing tests.'
    await or.composer.insert(snippet, { composer })
  } catch (err) {
    await or.ui.toast(err.message || String(err))
  } finally {
    await or.composer.setState('insert', { state: 'idle' }, { composer })
  }
})
`,
      'README.md': `# ${title}\n\nInstall in RMA via **Plugins > Install from a file or link > Folder** and select this folder.\n`,
    });
  } else if (template === 'js-view') {
    writeFiles(outDir, {
      'openremote.json': JSON.stringify(
        {
          api: 1,
          name,
          version: '0.1.0',
          description: `${title} sidebar view for RMA.`,
          runtime: 'js',
          entry: 'view.html',
          powers: ['read_chats'],
          contributes: {
            views: [
              {
                id: 'main',
                title: title.slice(0, 48),
                place: 'sidebar',
                icon: 'notebook',
                entry: 'view.html',
              },
            ],
            settings: [
              {
                key: 'note',
                type: 'string',
                label: 'Banner note',
                default: 'Connected to RMA',
              },
            ],
          },
        },
        null,
        2,
      ) + '\n',
      'view.html': `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${title}</title>
  <style>
    body { padding: 16px; }
    header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; }
    h1 { margin: 0; font-size: 16px; font-weight: 600; }
    button { background: var(--bg-side); color: var(--text-1); border: 1px solid var(--line); border-radius: var(--radius, 6px); padding: 6px 10px; cursor: pointer; }
    button:hover { background: var(--bg-hover); }
    .card { border: 1px solid var(--line); border-radius: var(--radius, 6px); padding: 10px 12px; margin-bottom: 8px; background: var(--bg-side); }
    .meta { color: var(--text-3); font-size: 12px; }
  </style>
</head>
<body>
  <header>
    <h1>${title}</h1>
    <div>
      <button id="refresh" type="button">Refresh</button>
      <button id="settings" type="button">Settings</button>
    </div>
  </header>
  <p id="note" class="meta"></p>
  <div id="list"></div>
  <script>
    'use strict'
    const or = window.openremote
    const listEl = document.getElementById('list')
    const noteEl = document.getElementById('note')

    async function render() {
      const { values } = await or.settings.get()
      noteEl.textContent = values.note || ''
      const { chats } = await or.chats.list()
      listEl.replaceChildren()
      if (!chats.length) {
        const empty = document.createElement('p')
        empty.className = 'meta'
        empty.textContent = 'No chats yet.'
        listEl.append(empty)
        return
      }
      for (const chat of chats) {
        const card = document.createElement('div')
        card.className = 'card'
        const name = document.createElement('div')
        name.textContent = chat.title || chat.id
        const meta = document.createElement('div')
        meta.className = 'meta'
        meta.textContent = [chat.harness, chat.status, chat.workspace].filter(Boolean).join(' · ')
        card.append(name, meta)
        listEl.append(card)
      }
    }

    document.getElementById('refresh').addEventListener('click', () => render().catch((e) => or.ui.toast(e.message)))
    document.getElementById('settings').addEventListener('click', () => or.ui.openSettings())
    or.settings.onChange(() => render().catch(() => {}))
    render().catch((e) => or.ui.toast(e.message))
  </script>
</body>
</html>
`,
      'README.md': `# ${title}\n\nInstall in RMA via **Plugins > Install from a file or link > Folder**.\n`,
    });
  } else if (template === 'process-tools' || template === 'process-fullstack') {
    const fullstack = template === 'process-fullstack';
    const manifest = {
      api: 1,
      name,
      version: '0.1.0',
      description: `${title} process plugin for RMA.`,
      runtime: 'process',
      entry: programEntry(name),
      powers: ['run_programs', 'agent_tools'],
      contributes: {
        tools: [
          {
            name: 'echo',
            description: `Echo text back from the ${name} plugin.`,
            input_schema: {
              type: 'object',
              properties: { text: { type: 'string', description: 'Message to echo' } },
              required: ['text'],
            },
            read_only: true,
            timeout_secs: 30,
          },
        ],
        ...(fullstack
          ? {
              views: [
                {
                  id: 'panel',
                  title: title.slice(0, 48),
                  place: 'sidebar',
                  icon: 'terminal',
                  entry: 'ui/view.html',
                },
              ],
              composer_inputs: [
                {
                  id: 'open',
                  label: title.slice(0, 40),
                  icon: 'terminal',
                  entry: 'ui/composer.js',
                },
              ],
            }
          : {}),
        settings: [
          {
            key: 'prefix',
            type: 'string',
            label: 'Reply prefix',
            default: `${name}:`,
          },
        ],
      },
    };
    const files = {
      'openremote.json': JSON.stringify(manifest, null, 2) + '\n',
      'build.sh': nativeBuildScript('program', name),
      'program/Cargo.toml': `[package]
name = "${name}"
version = "0.1.0"
edition = "2021"

[dependencies]
serde = { version = "1", features = ["derive"] }
serde_json = "1"
`,
      'program/src/main.rs': `use std::io::{self, BufRead, Write};
use serde_json::{Value, json};

fn main() {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = stdout.lock();
    let mut prefix = String::from("${name}:");

    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let trimmed = line.trim();
        if trimmed.is_empty() { continue; }
        let Ok(msg) = serde_json::from_str::<Value>(trimmed) else { continue };
        let Some(method) = msg.get("method").and_then(Value::as_str) else { continue };
        let params = msg.get("params").cloned().unwrap_or(Value::Null);

        if method == "settings/changed" {
            if let Some(p) = params.pointer("/settings/prefix").and_then(Value::as_str) {
                prefix = p.to_string();
            }
            continue;
        }
        let Some(id) = msg.get("id").cloned() else { continue };

        let reply = match method {
            "initialize" => {
                if let Some(p) = params.pointer("/settings/prefix").and_then(Value::as_str) {
                    prefix = p.to_string();
                }
                json!({ "jsonrpc": "2.0", "id": id, "result": { "protocol": 1 } })
            }
            "tools/call" => {
                let text = params.pointer("/arguments/text").and_then(Value::as_str).unwrap_or("");
                json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "content": [{ "type": "text", "text": format!("{prefix} {text}") }],
                        "isError": false
                    }
                })
            }
            "ui/request" => json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": { "ok": true, "prefix": prefix, "request": params.get("name") }
            }),
            _ => json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32601, "message": format!("unknown method {method}") }
            }),
        };
        let _ = writeln!(out, "{reply}");
        let _ = out.flush();
    }
}
`,
      'README.md': `# ${title}\n\nBuild the binary with \`./build.sh\`, then install this folder in RMA. Bump \`version\` in \`openremote.json\` with every change you ship.\n`,
    };
    if (fullstack) {
      files['ui/composer.js'] = `'use strict'
const or = window.openremote
or.composer.onClick(async () => {
  await or.ui.openView('panel')
})
`;
      files['ui/view.html'] = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${title}</title>
  <style>
    body { padding: 16px; }
    button { background: var(--bg-side); color: var(--text-1); border: 1px solid var(--line); border-radius: var(--radius, 6px); padding: 6px 10px; cursor: pointer; }
    pre { background: var(--bg-side); border: 1px solid var(--line); border-radius: var(--radius, 6px); padding: 12px; overflow: auto; }
  </style>
</head>
<body>
  <h1>${title}</h1>
  <button id="ping" type="button">Ping program</button>
  <pre id="out">Click Ping program...</pre>
  <script>
    'use strict'
    const or = window.openremote
    document.getElementById('ping').addEventListener('click', async () => {
      try {
        const res = await or.program.request('state', {})
        document.getElementById('out').textContent = JSON.stringify(res, null, 2)
      } catch (err) {
        document.getElementById('out').textContent = err.message
      }
    })
  </script>
</body>
</html>
`;
    }
    writeFiles(outDir, files);
  } else if (template === 'process-hooks') {
    writeFiles(outDir, {
      'openremote.json': JSON.stringify(
        {
          api: 1,
          name,
          version: '0.1.0',
          description: `${title} turn hooks for RMA.`,
          runtime: 'process',
          entry: programEntry(name),
          powers: ['run_programs', 'read_chats'],
          requires: ['turn_hooks'],
          contributes: {
            hooks: ['turn_start', 'turn_end'],
            settings: [
              {
                key: 'note',
                type: 'string',
                label: 'Note added to each message',
                default: 'Keep the answer short.',
              },
            ],
          },
        },
        null,
        2,
      ) + '\n',
      'build.sh': nativeBuildScript('program', name),
      'program/Cargo.toml': `[package]
name = "${name}"
version = "0.1.0"
edition = "2021"

[dependencies]
serde_json = "1"
`,
      'program/src/main.rs': `use std::io::{self, BufRead, Write};
use serde_json::{Value, json};

// Requests are answered one at a time: a slow turn_end delays the next
// turn_start, which RMA waits 8 seconds for. Move slow work to a thread.
fn main() {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = stdout.lock();
    let mut note = String::from("Keep the answer short.");

    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let Ok(msg) = serde_json::from_str::<Value>(line.trim()) else { continue };
        let Some(method) = msg.get("method").and_then(Value::as_str) else { continue };
        let params = msg.get("params").cloned().unwrap_or(Value::Null);
        if let Some(n) = params.pointer("/settings/note").and_then(Value::as_str) {
            note = n.to_string();
        }
        let Some(id) = msg.get("id").cloned() else { continue };

        let reply = match method {
            "initialize" => json!({ "jsonrpc": "2.0", "id": id, "result": { "protocol": 1 } }),
            "chat/turn_start" => {
                json!({ "jsonrpc": "2.0", "id": id, "result": { "context": note } })
            }
            "chat/turn_end" => {
                let outcome = params.get("outcome").and_then(Value::as_str).unwrap_or("");
                eprintln!("turn ended: {outcome}");
                json!({ "jsonrpc": "2.0", "id": id, "result": {} })
            }
            _ => json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32601, "message": format!("unknown method {method}") }
            }),
        };
        let _ = writeln!(out, "{reply}");
        let _ = out.flush();
    }
}
`,
      'README.md': `# ${title}\n\nBuild the binary with \`./build.sh\`, check it with \`rma-sdk smoke-process . --turn-start "hello" --turn-end "hi"\`, then install this folder in RMA.\n`,
    });
  } else if (template === 'process-setup') {
    writeFiles(outDir, {
      'openremote.json': JSON.stringify(
        {
          api: 1,
          name,
          version: '0.1.0',
          description: `${title} for RMA, set up from its settings page.`,
          runtime: 'process',
          entry: programEntry(name),
          powers: ['run_programs'],
          requires: ['plugin_setup'],
          contributes: {
            start: 'boot',
            actions: [
              { id: 'install', label: 'Install', show_when: { key: 'server', in: ['local'] } },
              {
                id: 'remove',
                label: 'Remove',
                confirm: 'Remove what was installed?',
                danger: true,
                show_when: { key: 'server', in: ['local'] },
              },
            ],
            settings: [
              {
                key: 'server',
                type: 'enum',
                label: 'Server',
                options: [
                  { value: 'local', label: 'On this computer' },
                  { value: 'existing', label: 'One I already run' },
                ],
                default: 'local',
              },
              {
                key: 'address',
                type: 'string',
                label: 'Address',
                placeholder: 'http://localhost:8888',
                required: true,
                show_when: { key: 'server', in: ['existing'] },
              },
            ],
          },
        },
        null,
        2,
      ) + '\n',
      'build.sh': nativeBuildScript('program', name),
      'program/Cargo.toml': `[package]
name = "${name}"
version = "0.1.0"
edition = "2021"

[dependencies]
serde_json = "1"
`,
      'program/src/main.rs': `use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::{fs, thread, time::Duration};
use serde_json::{Value, json};

// One write a line, so the lines of two threads never mix.
fn send(message: Value) {
    let mut out = io::stdout().lock();
    let _ = out.write_all(format!("{message}\\n").as_bytes());
    let _ = out.flush();
}

fn status(params: Value) {
    send(json!({ "jsonrpc": "2.0", "method": "status", "params": params }));
}

// Replace the steps with your own work. RMA takes at most 4 statuses a second.
fn install(done: &Path) {
    for step in 0..4 {
        status(json!({ "state": "working", "title": "Installing", "progress": f64::from(step) / 4.0 }));
        thread::sleep(Duration::from_millis(500));
    }
    match fs::write(done, "") {
        Ok(()) => status(json!({ "state": "ready", "title": "Installed" })),
        Err(e) => status(json!({ "state": "error", "title": "Could not install", "detail": e.to_string() })),
    }
}

fn report(settings: &Value, done: &Path) {
    if settings["server"] == "existing" {
        status(json!({ "state": "ready", "title": "Using your server", "detail": settings["address"] }));
    } else if done.exists() {
        status(json!({ "state": "ready", "title": "Installed" }));
    } else {
        status(json!({ "state": "needs_setup", "title": "Not installed", "actions": ["install"] }));
    }
}

fn main() {
    let mut done = PathBuf::new();
    let mut job: Option<thread::JoinHandle<()>> = None;

    for line in io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let Ok(msg) = serde_json::from_str::<Value>(line.trim()) else { continue };
        let Some(method) = msg["method"].as_str() else { continue };
        let params = &msg["params"];
        let busy = job.as_ref().is_some_and(|job| !job.is_finished());

        if method == "settings/changed" && !busy {
            report(&params["settings"], &done);
        }
        let Some(id) = msg.get("id") else { continue };

        let result = match (method, params["id"].as_str()) {
            ("initialize", _) => {
                let data = params["plugin"]["data"].as_str().unwrap_or_default();
                done = Path::new(data).join("installed");
                report(&params["settings"], &done);
                Ok(json!({ "protocol": 1, "accepts": ["shutdown"] }))
            }
            // An action answers at once. Its thread tells the rest by status.
            ("action/run", Some(_)) if busy => Ok(json!({ "message": "Still installing." })),
            ("action/run", Some("install")) => {
                let done = done.clone();
                job = Some(thread::spawn(move || install(&done)));
                Ok(json!({}))
            }
            ("action/run", Some("remove")) => {
                let _ = fs::remove_file(&done);
                status(json!({ "state": "needs_setup", "title": "Not installed", "actions": ["install"] }));
                Ok(json!({ "message": "Removed." }))
            }
            // Stop what you started and save what matters, then answer.
            ("plugin/shutdown", _) => {
                if let Some(job) = job.take() {
                    let _ = job.join();
                }
                Ok(json!({}))
            }
            _ => Err(json!({ "code": -32601, "message": format!("unknown method {method}") })),
        };
        send(match result {
            Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
            Err(error) => json!({ "jsonrpc": "2.0", "id": id, "error": error }),
        });
    }
}
`,
      'README.md': `# ${title}\n\nBuild the binary with \`./build.sh\`, check it with \`rma-sdk smoke-process . --action install\`, then install this folder in RMA. Its settings page shows the status and the buttons.\n`,
    });
  } else if (template === 'wasm-tools') {
    writeFiles(outDir, {
      'openremote.json': JSON.stringify(
        {
          api: 1,
          name,
          version: '0.1.0',
          description: `${title} sandboxed WebAssembly tools for RMA.`,
          runtime: 'wasm',
          entry: 'tool.wasm',
          powers: [],
          contributes: {
            tools: [
              {
                name: 'word_stats',
                description: 'Count words, lines, and bytes in UTF-8 text.',
                input_schema: {
                  type: 'object',
                  properties: { text: { type: 'string' } },
                  required: ['text'],
                },
                read_only: true,
                timeout_secs: 30,
              },
            ],
          },
        },
        null,
        2,
      ) + '\n',
      'Cargo.toml': `[package]
name = "${snake}"
version = "0.1.0"
edition = "2021"

[lib]
crate-type = ["cdylib"]

[dependencies]
serde = { version = "1", features = ["derive"] }
serde_json = "1"

[profile.release]
opt-level = "s"
lto = true
strip = true
`,
      'src/lib.rs': `use serde_json::{Value, json};

#[no_mangle]
pub extern "C" fn or_alloc(len: i32) -> i32 {
    if len <= 0 { return 0; }
    let mut buf = Vec::<u8>::with_capacity(len as usize);
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr as i32
}

#[no_mangle]
pub extern "C" fn or_call(ptr: i32, len: i32) -> i64 {
    let slice = unsafe { std::slice::from_raw_parts(ptr as *const u8, len.max(0) as usize) };
    let input: Value = serde_json::from_slice(slice).unwrap_or(Value::Null);
    let text = input.pointer("/arguments/text").and_then(Value::as_str).unwrap_or("");
    let words = text.split_whitespace().count();
    let lines = if text.is_empty() { 0 } else { text.lines().count() };
    let out = json!({
        "content": [{ "type": "text", "text": format!("{words} words, {lines} lines, {} bytes", text.len()) }],
        "isError": false
    });
    let bytes = serde_json::to_vec(&out).unwrap_or_default();
    let out_len = bytes.len() as u64;
    let out_ptr = bytes.as_ptr() as usize as u64;
    std::mem::forget(bytes);
    ((out_ptr << 32) | (out_len & 0xffff_ffff)) as i64
}
`,
      'build.sh': wasmBuildScript(snake),
      'README.md': `# ${title}\n\nRequires \`rustup target add wasm32-unknown-unknown\`. Run \`./build.sh\` to produce \`tool.wasm\`, then install this folder in RMA.\n`,
    });
  } else if (template === 'harness') {
    writeFiles(outDir, {
      'openremote.json': JSON.stringify(
        {
          api: 1,
          name,
          version: '0.1.0',
          description: `${title} custom harness plugin for RMA.`,
          runtime: 'process',
          powers: ['run_programs'],
          harness: {
            api: 1,
            id: name,
            name: title,
            icon: 'icon.svg',
            driver: {
              windows: `bin/windows-x64/${name}-driver.exe`,
              macos: `bin/macos/${name}-driver`,
              linux: `bin/linux-x64/${name}-driver`,
              default: `bin/${name}-driver`,
            },
            args: [],
            models: [
              { model: 'default', display_name: `${title} Default`, is_default: true },
            ],
            default_model: 'default',
            settings: 'live',
            permission_modes: [
              { w: 'ask', l: 'Ask first' },
              { w: 'auto', l: 'Run without asking' },
            ],
            default_permission: 'ask',
            fast: false,
            mcp: false,
            commands: true,
            one_prompt_at_a_time: true,
            steers_mid_turn: false,
          },
        },
        null,
        2,
      ) + '\n',
      'driver/Cargo.toml': `[package]
name = "${name}-driver"
version = "0.1.0"
edition = "2021"

[dependencies]
serde_json = "1"
`,
      'driver/src/main.rs': `use std::io::{self, BufRead, Write};
use serde_json::{Value, json};

fn emit(out: &mut impl Write, v: &Value) {
    let _ = writeln!(out, "{v}");
    let _ = out.flush();
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let stdout = io::stdout();
    let mut out = stdout.lock();

    if args.iter().any(|a| a == "--probe") {
        emit(&mut out, &json!({ "available": true, "version": "0.1.0", "signed_in": true, "reason": null }));
        return;
    }
    if args.iter().any(|a| a == "--commands") {
        emit(&mut out, &json!({ "commands": [{ "name": "ping", "description": "Check harness responsiveness" }], "agents": [] }));
        return;
    }

    let mut current_model = String::from("default");
    for line in io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let Ok(cmd) = serde_json::from_str::<Value>(line.trim()) else { continue };
        match cmd.get("type").and_then(Value::as_str).unwrap_or("") {
            "spawn" => {
                if let Some(m) = cmd.get("model").and_then(Value::as_str) {
                    current_model = m.to_string();
                }
                emit(&mut out, &json!({
                    "type": "initialized",
                    "session_ref": "session-1",
                    "model": current_model,
                    "permission_mode": cmd.get("permission_mode").cloned().unwrap_or(Value::Null)
                }));
            }
            "prompt" => {
                let text = cmd.get("text").and_then(Value::as_str).unwrap_or("");
                emit(&mut out, &json!({ "type": "text_delta", "text": format!("[{current_model}] ") }));
                emit(&mut out, &json!({ "type": "text_delta", "text": text }));
                emit(&mut out, &json!({ "type": "turn_completed", "subtype": "success", "coarse": "completed", "is_error": false }));
            }
            "settings" => {
                if let Some(m) = cmd.get("model").and_then(Value::as_str) {
                    current_model = m.to_string();
                    emit(&mut out, &json!({ "type": "model_reported", "model": current_model }));
                }
            }
            "interrupt" => emit(&mut out, &json!({ "type": "turn_completed", "subtype": "interrupted", "coarse": "interrupted", "is_error": false })),
            "shutdown" => {
                emit(&mut out, &json!({ "type": "closed" }));
                break;
            }
            _ => {}
        }
    }
}
`,
      'build.sh': nativeBuildScript('driver', `${name}-driver`),
      'icon.svg': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#8a8f98" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 7l5 5-5 5M12 17h7"/></svg>
`,
      'README.md': `# ${title} Harness Plugin\n\nBuild the driver with \`./build.sh\`, verify with \`rma-sdk smoke-harness .\`, then install in RMA.\n`,
    });
  } else if (template === 'content') {
    writeFiles(outDir, {
      'openremote.json': JSON.stringify(
        {
          api: 1,
          name,
          version: '0.1.0',
          description: `${title} skills, commands, and workflows for RMA & Claude Code.`,
          runtime: 'content',
          powers: [],
        },
        null,
        2,
      ) + '\n',
      '.claude-plugin/plugin.json': JSON.stringify(
        {
          name,
          version: '0.1.0',
          description: `${title} skills and commands.`,
        },
        null,
        2,
      ) + '\n',
      [`skills/${name}-helper/SKILL.md`]: `---
name: ${name}-helper
description: Guide for running ${title} workflows. Use when the user asks for ${name} tasks.
---

# ${title} Helper

1. Inspect the repository layout before changing files.
2. Run the project's existing test command and verify output before reporting completion.
`,
      [`commands/${name}.md`]: `---
description: Run the ${title} checklist on the current workspace
---

Inspect the current git diff, highlight risks, and suggest minimal fixes.
`,
    });
  } else if (template === 'acp') {
    writeFiles(outDir, {
      'acp-harnesses.json': JSON.stringify(
        {
          harnesses: [
            {
              id: name,
              label: title,
              command: `${name}-acp`,
              args: ['--acp'],
              env: {},
            },
          ],
        },
        null,
        2,
      ) + '\n',
      'README.md': `# ${title} ACP Harness Config\n\nCopy or merge \`acp-harnesses.json\` into \`~/.openremote/acp-harnesses.json\` (or \`$OPENREMOTE_DATA_DIR/acp-harnesses.json\`) and restart the RMA daemon.\n`,
    });
  } else if (template === 'bot') {
    writeFiles(outDir, {
      'SOUL.md': `# ${title}\n\nYou are ${title}, a focused persistent RMA bot.\n\n## Operating Rules\n- Be concise, accurate, and cite exact file paths.\n- Ask before taking destructive or externally visible actions.\n`,
      'MEMORY.md': `# Memory\n\n- Initialized ${title} workspace.\n`,
      'acl.json': JSON.stringify(
        { default_policy: 'deny', allowed_requesters: [], allowed_channels: [] },
        null,
        2,
      ) + '\n',
      'guard.json': JSON.stringify(
        [
          {
            id: 'block-force-push',
            tool: 'shell',
            pattern: 'git push --force',
            action: 'deny',
            reason: 'Never force-push without explicit owner approval.',
          },
        ],
        null,
        2,
      ) + '\n',
      'README.md': `# ${title} Bot\n\nImport via \`POST /bots/import\` (with \`source_dir\` pointing here) or via \`client.bots.import({ source_dir: ... })\`.\n`,
    });
  } else if (template === 'daemon-client') {
    writeFiles(outDir, {
      'package.json': JSON.stringify(
        {
          name,
          version: '0.1.0',
          type: 'module',
          dependencies: { '@morewebs/rma-sdk': '^0.2.0' },
        },
        null,
        2,
      ) + '\n',
      'index.mjs': `import { RmaClient } from '@morewebs/rma-sdk'

const client = await RmaClient.connect()
const caps = await client.capabilities()
console.log('Connected to RMA daemon', caps.daemon)
console.log('Available Apps:', caps.harnesses.filter((h) => h.available).map((h) => h.id))

const chat = await client.chats.create({ app: 'claude', workspace: process.cwd() })
console.log('Created chat:', chat.id)
await client.chats.send(chat.id, 'Summarize this repository in 3 bullets.')

const ac = new AbortController()
for await (const ev of client.chats.stream(chat.id, { after: 0, signal: ac.signal })) {
  if (ev.data?.type === 'text_delta') process.stdout.write(ev.data.text)
  if (ev.data?.type === 'turn_completed') ac.abort()
}
console.log()
`,
      'README.md': `# ${title}\n\nRuns against your local RMA daemon using \`@morewebs/rma-sdk\`.\n`,
    });
  } else if (template === 'marketplace') {
    writeFiles(outDir, {
      '.claude-plugin/marketplace.json': JSON.stringify(
        {
          name,
          owner: { name: 'Your Name', url: 'https://example.com' },
          metadata: {
            description: `${title} plugins for RMA.`,
            version: '0.1.0',
          },
          plugins: [],
        },
        null,
        2,
      ) + '\n',
      'README.md': `# ${title} Marketplace\n\nAdd plugin folders beside \`.claude-plugin/marketplace.json\`, register them in \`plugins\`, validate with \`rma-sdk validate-marketplace .claude-plugin/marketplace.json\`, push to GitHub, and add the repo URL in RMA under **Plugins > Marketplaces**.\n`,
    });
  }

  return { outDir, template, name };
}
