/**
 * Strict manifest, marketplace, ACP config, and Agent Skills validators
 * mirroring RMA's actual Rust daemon rules (`plugins.rs`, `manifest.rs`,
 * `marketplace.rs`, `marketplace/icon.rs`, and Agent Skills Standard).
 */

import { existsSync, readFileSync, realpathSync, statSync, readdirSync } from 'node:fs';
import { BlockList, isIP } from 'node:net';
import { join, resolve, sep } from 'node:path';

export const BUILTIN_HARNESS_IDS = new Set(['claude', 'codex', 'grok', 'pi', 'opencode', 'agy']);
export const RESERVED_PLUGIN_NAMES = new Set(['stage', ...BUILTIN_HARNESS_IDS]);
export const VALID_RUNTIMES = new Set(['process', 'wasm', 'js', 'content']);
export const VALID_POWERS = new Set(['run_programs', 'read_chats', 'agent_tools', 'network', 'microphone']);
export const VALID_VIEW_PLACES = new Set(['sidebar', 'machines', 'settings']);
export const VALID_CONTRIBUTION_KEYS = new Set(['tools', 'composer_inputs', 'views', 'settings', 'hooks', 'start', 'actions']);
// The hooks, and the feature word a plugin that declares one requires.
export const HOOK_REQUIRES = {
  turn_start: 'turn_hooks',
  turn_end: 'turn_hooks',
  session_start: 'tool_hooks',
  tool_start: 'tool_hooks',
  tool_end: 'tool_hooks',
  chat_deleted: 'chat_deleted',
  chat_rewound: 'chat_deleted',
  turn_command: 'turn_kinds',
  turn_steer: 'turn_kinds',
  turn_answer: 'turn_kinds',
};
export const VALID_HOOKS = new Set(Object.keys(HOOK_REQUIRES));
export const TURN_KIND_HOOKS = ['turn_command', 'turn_steer', 'turn_answer'];
export const VALID_SETTING_TYPES = new Set(['string', 'secret', 'boolean', 'number', 'enum']);
// Feature words a plugin's "requires" may name. The daemon refuses any other.
export const KNOWN_REQUIRES = new Set([
  'turn_hooks', 'tool_hooks', 'harness_icon', 'chat_deleted', 'turn_kinds',
  'plugin_setup', 'wasm_hooks', 'js_hooks', 'network_hosts',
]);
export const MAX_ACTIONS = 8;
export const MAX_HOSTS = 16;
export const MAX_HARNESS_ICON_BYTES = 128 * 1024;
export const KNOWN_ICONS = new Set([
  'microphone', 'waveform', 'translate', 'sparkle', 'magicwand', 'notepencil',
  'notebook', 'bookopen', 'listchecks', 'chatcircle', 'camera', 'image',
  'paperclip', 'globe', 'code', 'terminal', 'robot', 'lightning', 'clock',
  'calendar', 'chartbar', 'puzzlepiece',
]);

const KEBAB_RE = /^[a-z][a-z0-9-]*$/;
const SNAKE_RE = /^[a-z][a-z0-9_]*$/;
const ICON_RE = /^[A-Za-z][A-Za-z0-9-]*$/;
const ROOT_VAR = '${OPENREMOTE_PLUGIN_ROOT}';

function isRelativeInside(p) {
  if (typeof p !== 'string' || p.length === 0 || p.length > 512) return false;
  const trimmed = p.startsWith('./') ? p.slice(2) : p;
  if (!trimmed || trimmed.startsWith('/') || trimmed.includes('\\') || trimmed.includes(':')) return false;
  return trimmed.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

function checkConfinedFile(dir, rawPath, label, errors, { allowMissingBuild = false, warnings = null } = {}) {
  let clean = typeof rawPath === 'string' ? rawPath : '';
  if (clean.startsWith(ROOT_VAR)) {
    clean = clean.slice(ROOT_VAR.length).replace(/^[/\\]+/, '');
  }
  if (!isRelativeInside(clean)) {
    errors.push(`${label} '${rawPath}' must be a relative path inside the plugin folder (forward slashes, no '..')`);
    return null;
  }
  const trimmed = clean.startsWith('./') ? clean.slice(2) : clean;
  const full = join(dir, trimmed);
  if (!existsSync(full)) {
    const msg = `${label} '${rawPath}' does not exist in the plugin folder`;
    if (allowMissingBuild && warnings) warnings.push(`${msg} (run the build script before installing)`);
    else errors.push(msg);
    return null;
  }
  const realRoot = realpathSync(dir);
  const realTarget = realpathSync(full);
  const rootPrefix = realRoot.endsWith(sep) ? realRoot : realRoot + sep;
  if (realTarget !== realRoot && !realTarget.startsWith(rootPrefix)) {
    errors.push(`${label} '${rawPath}' resolves outside the plugin folder`);
    return null;
  }
  if (!statSync(realTarget).isFile()) {
    errors.push(`${label} '${rawPath}' is not a regular file`);
    return null;
  }
  return realTarget;
}

export function currentPlatformKey() {
  if (process.platform === 'win32') return 'windows';
  if (process.platform === 'darwin') return 'macos';
  return 'linux';
}

export function resolveProcessEntry(dir, manifest) {
  const entry = manifest.entry;
  if (!entry) return null;
  if (typeof entry === 'string') {
    return { command: entry, args: [] };
  }
  const osKey = currentPlatformKey();
  const override = entry[osKey];
  if (typeof override === 'string') {
    return { command: override, args: [] };
  }
  if (override && typeof override === 'object') {
    return { command: override.command, args: Array.isArray(override.args) ? override.args : [] };
  }
  return { command: entry.command, args: Array.isArray(entry.args) ? entry.args : [] };
}

export function resolveHarnessDriver(manifest) {
  const driver = manifest?.harness?.driver;
  if (!driver || typeof driver !== 'object') return null;
  if (process.platform === 'win32') return driver.windows ?? driver.win32 ?? driver.default ?? null;
  if (process.platform === 'darwin') return driver.macos ?? driver.darwin ?? driver.default ?? null;
  return driver.linux ?? driver.default ?? null;
}

function checkIcon(icon, label, errors, warnings) {
  if (icon === undefined || icon === null) return;
  if (typeof icon !== 'string' || !ICON_RE.test(icon) || icon.endsWith('-') || icon.length > 48) {
    errors.push(`${label}'s icon '${icon}' must start with a letter, be <= 48 chars, and contain only letters, digits, and dashes`);
    return;
  }
  const normalized = icon.toLowerCase().replace(/[^a-z]/g, '');
  if (!KNOWN_ICONS.has(normalized)) {
    warnings.push(`${label}'s icon '${icon}' is not in RMA's built-in icon set; console will fall back to 'puzzlepiece'`);
  }
}

// `requires` in openremote.json, mirrored as metadata.openremote.requires in a catalog.
function checkRequires(requires, label, errors) {
  if (requires === undefined) return;
  if (!Array.isArray(requires) || requires.some((w) => typeof w !== 'string')) {
    errors.push(`${label}'requires' must be a list of feature words`);
    return;
  }
  const unknown = requires.filter((w) => !KNOWN_REQUIRES.has(w)).map((w) => `'${w}'`);
  if (unknown.length > 0) {
    errors.push(`${label}needs a newer RMA: it requires ${unknown.join(', ')} (known here: ${[...KNOWN_REQUIRES].join(', ')})`);
  }
}

// The words for what the manifest uses. `status`, `shared_data` and
// `plugin/shutdown` need plugin_setup too, but only the program shows those.
function wordsUsed(manifest, runtime) {
  const { hooks, settings, start, actions } = manifest.contributes ?? {};
  const names = Array.isArray(hooks) ? hooks : [];
  const words = new Set(names.map((h) => HOOK_REQUIRES[h]).filter(Boolean));
  if (names.length > 0 && (runtime === 'wasm' || runtime === 'js')) words.add(`${runtime}_hooks`);
  if (
    start !== undefined ||
    (Array.isArray(actions) && actions.length > 0) ||
    (Array.isArray(settings) && settings.some((f) => f?.show_when))
  ) {
    words.add('plugin_setup');
  }
  return words;
}

// Why a value does not fit a setting, in words that follow the setting's name.
function valueProblem(field, value) {
  if (field.type === 'boolean') return typeof value === 'boolean' ? null : 'must be true or false';
  if (field.type === 'number') {
    if (typeof value !== 'number') return 'must be a number';
    return value < (field.min ?? value) || value > (field.max ?? value) ? 'is outside its min and max' : null;
  }
  if (typeof value !== 'string') return 'must be text';
  if (field.type !== 'enum') return null;
  const options = Array.isArray(field.options) ? field.options : [];
  return options.some((o) => (o?.value ?? o) === value) ? null : `'${value}' is not one of its options`;
}

// What shows a setting or an action is one choice or switch that is itself
// always shown, with a value it can have.
function checkShowWhen(when, settings, what, errors) {
  if (when === undefined || when === null) return;
  if (typeof when !== 'object' || typeof when.key !== 'string' || !Array.isArray(when.in)) {
    errors.push(`${what}'s show_when must be {"key": "<setting>", "in": [<values>]}`);
    return;
  }
  const on = settings.find((f) => f?.key === when.key && (f.type === 'enum' || f.type === 'boolean'));
  if (!on) {
    errors.push(`${what}'s show_when names '${when.key}', which is not one of the plugin's enum or boolean settings`);
  } else if (on.show_when) {
    errors.push(`${what}'s show_when names '${when.key}', which has a show_when of its own`);
  } else if (when.in.length === 0) {
    errors.push(`${what}'s show_when lists no value`);
  } else {
    for (const value of when.in) {
      const why = valueProblem(on, value);
      if (why) errors.push(`${what}'s show_when lists a value '${when.key}' can't have: it ${why}`);
    }
  }
}

function checkActions(actions, settings, errors) {
  if (!Array.isArray(actions)) {
    errors.push('contributes.actions must be a list');
    return;
  }
  if (actions.length > MAX_ACTIONS) {
    errors.push(`contributes.actions has ${actions.length} items; at most ${MAX_ACTIONS}`);
  }
  const seen = new Set();
  for (const [idx, action] of actions.entries()) {
    if (!action || typeof action !== 'object') {
      errors.push(`contributes.actions[${idx}] must be an object`);
      continue;
    }
    const { id, label } = action;
    if (typeof id !== 'string' || !SNAKE_RE.test(id) || id.length > 48) {
      errors.push(`Action id '${id}' must be lowercase letters, digits, and underscores (letter first, <= 48 chars)`);
    } else if (seen.has(id)) {
      errors.push(`Duplicate action id '${id}'`);
    }
    seen.add(id);
    if (typeof label !== 'string' || !label.trim() || [...label].length > 40) {
      errors.push(`Action '${id}' needs a label of 1..40 chars`);
    }
    for (const key of ['help', 'confirm']) {
      const text = action[key] ?? '';
      if (typeof text !== 'string' || [...text].length > 300) {
        errors.push(`Action '${id}' ${key} must be text of at most 300 chars`);
      }
    }
    if (action.danger !== undefined && typeof action.danger !== 'boolean') {
      errors.push(`Action '${id}' danger must be true or false`);
    }
    checkShowWhen(action.show_when, settings, `Action '${id}'`, errors);
  }
}

const NOT_PUBLIC = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) {
  NOT_PUBLIC.addSubnet(net, bits, 'ipv4');
}
for (const [net, bits] of [['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) {
  NOT_PUBLIC.addSubnet(net, bits, 'ipv6');
}

// `ip` as URL writes it: an IPv6 address in lowercase hex groups.
function isPublicIp(ip) {
  if (isIP(ip) === 4) return !NOT_PUBLIC.check(ip, 'ipv4');
  const [head, tail] = ip.split('::').map((half) => half.split(':').filter(Boolean).map((g) => parseInt(g, 16)));
  const s = tail ? [...head, ...Array(8 - head.length - tail.length).fill(0), ...tail] : head;
  const v4 = (hi, lo) => isPublicIp([hi >> 8, hi & 255, lo >> 8, lo & 255].join('.'));
  const leadingZeros = s.findIndex((g) => g !== 0);
  // An IPv4 address inside: compatible, mapped, NAT64 and 6to4.
  if (leadingZeros === -1 || leadingZeros >= 6 || (leadingZeros === 5 && s[5] === 0xffff)) return v4(s[6], s[7]);
  if (s[0] === 0x64 && s[1] === 0xff9b) return v4(s[6], s[7]);
  if (s[0] === 0x2002) return v4(s[1], s[2]);
  return !NOT_PUBLIC.check(ip, 'ipv6');
}

function hostProblem(base) {
  const plain = 'must be a plain http or https address, like https://api.example.com/v1, with no wildcard';
  const parts = /^https?:\/\/(\[[^\]/]+\]|[^:/[\]]+)(?::(\d+))?(\/.*)?$/i.exec(base);
  if (!parts || /[*@?#\\\s]/.test(base)) return plain;
  const [, host, port, path = ''] = parts;
  let written;
  try {
    written = new URL(base).hostname;
  } catch {
    return plain;
  }
  if (written !== host) return 'must write its host out in full, in lowercase';
  if (/%2e/i.test(path) || path.split('/').some((part) => part === '.' || part === '..')) {
    return 'must not have . or .. in its path';
  }
  if (['localhost', '127.0.0.1', '[::1]'].includes(host)) {
    return port ? null : 'is on this computer, so it must name its port';
  }
  if (host.endsWith('.localhost') || host === 'localhost.') return 'must be written localhost';
  const ip = host.replace(/^\[|\]$/g, '');
  if (isIP(ip) && !isPublicIp(ip)) {
    return 'is on a private network: only the user can give a plugin such an address, in a text setting';
  }
  return null;
}

function checkHosts(manifest, runtime, errors) {
  const { hosts } = manifest;
  if (hosts === undefined) return;
  if (runtime !== 'wasm' && runtime !== 'js') {
    errors.push("'hosts' limits what a wasm or js plugin's requests reach; no other plugin takes it");
    return;
  }
  // An older RMA ignores the list and says nothing, so the word is what stops it.
  if (!Array.isArray(manifest.requires) || !manifest.requires.includes('network_hosts')) {
    errors.push('\'hosts\' needs "requires": ["network_hosts"]: an RMA without it would ignore the list');
  }
  if (!Array.isArray(hosts) || hosts.some((h) => typeof h !== 'string')) {
    errors.push("'hosts' must be a list of addresses");
    return;
  }
  if (hosts.length > MAX_HOSTS) errors.push(`'hosts' names ${hosts.length} addresses; at most ${MAX_HOSTS}`);
  for (const [idx, host] of hosts.entries()) {
    const why = hostProblem(host);
    if (why) errors.push(`The address '${host}' in 'hosts' ${why}`);
    else if (hosts.indexOf(host) !== idx) errors.push(`'hosts' names '${host}' twice`);
  }
}

// The review compiles a module and looks for what the manifest says it answers.
function checkModuleExports(path, hasTools, hasHooks, errors) {
  let names;
  try {
    names = new Set(WebAssembly.Module.exports(new WebAssembly.Module(readFileSync(path))).map((e) => e.name));
  } catch (e) {
    errors.push(`The wasm module does not compile: ${e.message}`);
    return;
  }
  const needed = ['memory', 'or_alloc'];
  if (hasTools || !hasHooks) needed.push('or_call');
  if (hasHooks) needed.push('or_hook');
  const missing = needed.filter((name) => !names.has(name));
  if (missing.length > 0) errors.push(`The wasm module does not export ${missing.join(', ')}`);
}


const PLAIN_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

// `min_version` in openremote.json, mirrored as metadata.openremote.min_version in a catalog.
function checkMinVersion(min, label, errors) {
  if (min !== undefined && (typeof min !== 'string' || !PLAIN_VERSION.test(min))) {
    errors.push(`${label}'min_version' must be a plain RMA version such as 0.6.22`);
  }
}

// The daemon never refuses a harness over its mark: one it can't use is
// replaced by the generic mark, so everything here is a warning.
function checkHarnessIcon(dir, icon, warnings) {
  if (icon === undefined) return;
  const warn = (why) => warnings.push(`harness.icon ${JSON.stringify(icon)} ${why}; RMA shows the generic mark instead`);
  if (typeof icon !== 'string' || !(icon.endsWith('.svg') || icon.endsWith('.png'))) {
    return warn('must be the path of an .svg or .png file');
  }
  const relative = icon.startsWith('./') ? icon.slice(2) : icon;
  const hidden = relative.split('/').some((part) => part.startsWith('.') || part.endsWith('.') || part.endsWith(' '));
  if (icon.startsWith(ROOT_VAR) || !isRelativeInside(relative) || hidden) {
    return warn('must be a relative path inside the plugin folder, with no hidden parts');
  }
  const path = checkConfinedFile(dir, relative, 'it', []);
  if (!path) return warn('is not a file inside the plugin folder');
  const size = statSync(path).size;
  if (size > MAX_HARNESS_ICON_BYTES) return warn(`is ${size} bytes (max ${MAX_HARNESS_ICON_BYTES})`);
  const bytes = readFileSync(path);
  if (icon.endsWith('.svg')) {
    const text = bytes.toString('utf8').trimStart();
    if (!text.startsWith('<') || !text.includes('<svg')) warn('is not an SVG image');
  } else {
    const dims = readPngDimensions(bytes);
    if (!dims || dims.width < 1 || dims.height < 1 || dims.width > 1024 || dims.height > 1024) {
      warn('is not a PNG of at most 1024x1024');
    }
  }
}

// The daemon's shape for a command entry: a top-level command, and per-system
// overrides that are objects with a command of their own.
function checkCommandEntry(entry, errors) {
  const commandOf = (value, at) => {
    if (typeof value?.command !== 'string' || !value.command.trim()) {
      errors.push(`${at} names no command`);
    } else if (value.args != null && (!Array.isArray(value.args) || value.args.some((a) => typeof a !== 'string'))) {
      errors.push(`${at}'s args must be a list of strings`);
    }
  };
  for (const key of Object.keys(entry)) {
    if (!['command', 'args', 'windows', 'macos', 'linux'].includes(key)) {
      errors.push(`process entry has '${key}'; an entry takes command, args, and per-system windows, macos or linux`);
    }
  }
  commandOf(entry, 'process entry');
  for (const system of ['windows', 'macos', 'linux']) {
    if (entry[system] !== undefined) commandOf(entry[system], `process entry for ${system}`);
  }
}

export function validatePluginDir(pluginDir, options = {}) {
  const dir = resolve(pluginDir);
  const errors = [];
  const warnings = [];
  const info = { dir, name: null, runtime: null, hasOpenRemote: false, hasClaude: false, hasZcode: false };
  const allowMissingBuild = Boolean(options.allowMissingBuild);

  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    return { ok: false, errors: [`Plugin directory does not exist: ${dir}`], warnings, info };
  }

  const orPath = join(dir, 'openremote.json');
  const claudePath = join(dir, '.claude-plugin', 'plugin.json');
  const zcodePath = join(dir, '.zcode-plugin', 'plugin.json');

  info.hasOpenRemote = existsSync(orPath);
  info.hasClaude = existsSync(claudePath);
  info.hasZcode = existsSync(zcodePath);

  if (!info.hasOpenRemote && !info.hasClaude && !info.hasZcode) {
    errors.push('Folder has no openremote.json, .claude-plugin/plugin.json, or .zcode-plugin/plugin.json');
    return { ok: false, errors, warnings, info };
  }

  let claudeManifest = null;
  if (info.hasClaude) {
    try {
      claudeManifest = JSON.parse(readFileSync(claudePath, 'utf8'));
    } catch (e) {
      errors.push(`.claude-plugin/plugin.json is invalid JSON: ${e.message}`);
    }
  }

  if (!info.hasOpenRemote) {
    info.runtime = 'content';
    info.name = claudeManifest?.name ?? null;
    if (!info.name && info.hasZcode) {
      try {
        info.name = JSON.parse(readFileSync(zcodePath, 'utf8'))?.name ?? null;
      } catch (e) {
        errors.push(`.zcode-plugin/plugin.json is invalid JSON: ${e.message}`);
      }
    }
    if (!info.name) {
      errors.push('Plugin manifest is missing a name');
    }
    return { ok: errors.length === 0, errors, warnings, info };
  }

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(orPath, 'utf8'));
  } catch (e) {
    errors.push(`openremote.json is invalid JSON: ${e.message}`);
    return { ok: false, errors, warnings, info };
  }

  if (manifest.api !== 1) {
    errors.push(`openremote.json 'api' must be 1 (got ${JSON.stringify(manifest.api)})`);
  }

  checkRequires(manifest.requires, 'openremote.json ', errors);
  checkMinVersion(manifest.min_version, 'openremote.json ', errors);

  const name = manifest.name ?? claudeManifest?.name ?? null;
  info.name = name;
  if (!name || typeof name !== 'string' || !KEBAB_RE.test(name) || name.length > 64) {
    errors.push(`Plugin 'name' (${JSON.stringify(name)}) must be lowercase letters, digits, and dashes, starting with a letter, <= 64 chars`);
  } else if (RESERVED_PLUGIN_NAMES.has(name)) {
    errors.push(`Plugin name '${name}' is reserved by RMA`);
  }

  if (manifest.displayName !== undefined) {
    warnings.push("openremote.json 'displayName' is ignored by the daemon (RMA formats 'name' in the UI; put displayName in marketplace.json)");
  }

  const runtime = manifest.runtime ?? (manifest.entry ? null : 'content');
  info.runtime = runtime;
  if (!VALID_RUNTIMES.has(runtime)) {
    errors.push(`openremote.json 'runtime' must be one of process, wasm, js, content (got ${JSON.stringify(manifest.runtime)})`);
  }

  if (manifest.powers !== undefined) {
    if (!Array.isArray(manifest.powers)) {
      errors.push("openremote.json 'powers' must be an array");
    } else {
      for (const p of manifest.powers) {
        if (!VALID_POWERS.has(p)) {
          errors.push(`Unknown power '${p}' in powers`);
        }
      }
    }
  }

  const contributes = manifest.contributes ?? {};
  if (manifest.contributes !== undefined) {
    if (typeof contributes !== 'object' || Array.isArray(contributes) || contributes === null) {
      errors.push("openremote.json 'contributes' must be an object");
    } else {
      for (const key of Object.keys(contributes)) {
        if (key === 'harnesses') {
          errors.push("contributes.harnesses is refused: declare a harness in openremote.json's top-level 'harness' block");
        } else if (!VALID_CONTRIBUTION_KEYS.has(key)) {
          errors.push(`Unknown contributes key '${key}' (allowed: ${[...VALID_CONTRIBUTION_KEYS].join(', ')})`);
        }
      }
    }
  }

  // Entry validation
  const hasTools = Array.isArray(contributes.tools) && contributes.tools.length > 0;
  const hasInputs = Array.isArray(contributes.composer_inputs) && contributes.composer_inputs.length > 0;
  const hasViews = Array.isArray(contributes.views) && contributes.views.length > 0;
  const hasHooks = Array.isArray(contributes.hooks) && contributes.hooks.length > 0;
  const hasActions = Array.isArray(contributes.actions) && contributes.actions.length > 0;
  const hasStart = contributes.start !== undefined;
  const needsEntry =
    (runtime === 'process' && (hasTools || hasInputs || hasViews || hasHooks || hasActions || hasStart)) ||
    (runtime === 'wasm' && (hasTools || hasHooks)) ||
    (runtime === 'js' && hasHooks);

  if (manifest.entry == null) {
    if (needsEntry) {
      errors.push(`openremote.json requires 'entry' for runtime '${runtime}' when contributing runnable items`);
    }
  } else if (runtime === 'content') {
    errors.push("A 'content' plugin runs no RMA code of its own and must not declare 'entry'");
  } else if (typeof manifest.entry === 'string') {
    const file = checkConfinedFile(dir, manifest.entry, 'entry', errors, {
      allowMissingBuild: allowMissingBuild && (runtime === 'process' || runtime === 'wasm'),
      warnings,
    });
    if (file && runtime === 'wasm') checkModuleExports(file, hasTools, hasHooks, errors);
  } else if (typeof manifest.entry === 'object' && !Array.isArray(manifest.entry)) {
    if (runtime !== 'process') {
      errors.push("Object form 'entry' is only allowed for runtime 'process'");
    } else {
      const before = errors.length;
      checkCommandEntry(manifest.entry, errors);
      if (errors.length === before) {
        const resolved = resolveProcessEntry(dir, manifest);
        checkConfinedFile(dir, resolved.command, `entry (${currentPlatformKey()})`, errors, {
          allowMissingBuild,
          warnings,
        });
      }
    }
  } else {
    errors.push("openremote.json 'entry' must be a relative path string or process command object");
  }

  // Tools
  if (hasTools) {
    if (runtime !== 'process' && runtime !== 'wasm') {
      errors.push("Only 'process' and 'wasm' plugins may contribute agent 'tools'");
    }
    if (contributes.tools.length > 16) {
      errors.push(`contributes.tools has ${contributes.tools.length} items; install review caps tools at 16 per plugin`);
    }
    const seenTools = new Set();
    let totalSchemaBytes = 0;
    for (const [idx, tool] of contributes.tools.entries()) {
      if (!tool || typeof tool !== 'object') {
        errors.push(`contributes.tools[${idx}] must be an object`);
        continue;
      }
      if (typeof tool.name !== 'string' || !SNAKE_RE.test(tool.name) || tool.name.length > 48) {
        errors.push(`Tool '${tool.name}' must be lowercase letters, digits, and underscores (letter first, <= 48 chars)`);
      } else {
        if (seenTools.has(tool.name)) errors.push(`Duplicate tool name '${tool.name}'`);
        seenTools.add(tool.name);
        if (name) {
          const mcpName = `mcp__openremote__${name}__${tool.name}`;
          if (mcpName.length > 64) {
            errors.push(`Full MCP tool name '${mcpName}' is ${mcpName.length} chars (max 64); shorten plugin or tool name`);
          }
        }
      }
      if (typeof tool.description !== 'string' || !tool.description.trim()) {
        errors.push(`Tool '${tool.name}' requires a non-empty description`);
      } else if ([...tool.description].length > 1024) {
        errors.push(`Tool '${tool.name}' description exceeds 1024 characters`);
      }
      const schema = tool.input_schema ?? tool.inputSchema;
      if (schema !== undefined) {
        if (!schema || typeof schema !== 'object' || schema.type !== 'object') {
          errors.push(`Tool '${tool.name}' input_schema must be a JSON Schema object with "type": "object"`);
        } else {
          const bytes = Buffer.byteLength(JSON.stringify(schema), 'utf8');
          totalSchemaBytes += bytes;
          if (bytes > 4096) {
            errors.push(`Tool '${tool.name}' input_schema is ${bytes} bytes (max 4096 bytes)`);
          }
        }
      }
      if (tool.timeout_secs !== undefined && (!Number.isInteger(tool.timeout_secs) || tool.timeout_secs < 1 || tool.timeout_secs > 600)) {
        errors.push(`Tool '${tool.name}' timeout_secs must be an integer between 1 and 600`);
      }
    }
    if (totalSchemaBytes > 8 * 1024) {
      warnings.push(`Combined tool schemas are ${totalSchemaBytes} bytes (> 8 KiB); RMA will compact definitions behind plugin_tool_info (max 64 compact stubs)`);
    }
  }

  const required = Array.isArray(manifest.requires) ? manifest.requires : [];
  for (const word of wordsUsed(manifest, runtime)) {
    // A host with tool hooks has turn hooks too.
    if (!required.includes(word) && !(word === 'turn_hooks' && required.includes('tool_hooks'))) {
      warnings.push(`openremote.json uses what "requires": ["${word}"] stands for; name it so a catalog can say this needs a newer RMA`);
    }
  }
  checkHosts(manifest, runtime, errors);

  if (manifest.terminal_chats !== undefined) {
    if (typeof manifest.terminal_chats !== 'boolean') {
      errors.push("'terminal_chats' must be true or false");
    } else if (manifest.terminal_chats && !hasHooks && !hasTools) {
      errors.push("'terminal_chats' lets a plugin's hooks and tools reach chats in an App's own terminal, and this plugin has neither");
    }
  }

  const settings = Array.isArray(contributes.settings) ? contributes.settings : [];
  if (hasStart && contributes.start !== 'boot') {
    errors.push('contributes.start takes one word, "boot"');
  }
  if (contributes.actions !== undefined) checkActions(contributes.actions, settings, errors);
  if (runtime !== 'process' && (hasStart || hasActions)) {
    errors.push('only a process plugin takes contributes.start and contributes.actions');
  }

  // Hooks
  if (contributes.hooks !== undefined) {
    const hooks = contributes.hooks;
    if (!Array.isArray(hooks) || hooks.some((h) => typeof h !== 'string')) {
      errors.push('contributes.hooks must be a list of hook names');
    } else {
      if (hooks.length > 0 && runtime === 'content') {
        errors.push("a content plugin runs nothing of its own, so it can't declare contributes.hooks");
      }
      const kind = TURN_KIND_HOOKS.find((h) => hooks.includes(h));
      if (kind && !hooks.includes('turn_start') && !hooks.includes('turn_end')) {
        errors.push(`contributes.hooks names '${kind}', which adds to turn_start and turn_end: name one of them too`);
      }
      const seenHooks = new Set();
      for (const hook of hooks) {
        if (!VALID_HOOKS.has(hook)) {
          errors.push(`contributes.hooks names '${hook}'; it takes ${[...VALID_HOOKS].join(', ')}`);
        } else if (seenHooks.has(hook)) {
          errors.push(`two hooks are named '${hook}'`);
        }
        seenHooks.add(hook);
      }
    }
  }

  // Composer inputs
  if (hasInputs) {
    if (runtime !== 'js' && runtime !== 'process') {
      errors.push("Only 'js' and 'process' plugins may contribute 'composer_inputs'");
    }
    const seenIds = new Set();
    for (const input of contributes.composer_inputs) {
      if (typeof input.id !== 'string' || !KEBAB_RE.test(input.id) || input.id.length > 32) {
        errors.push(`Composer input id '${input.id}' must be lowercase kebab-case <= 32 chars`);
      } else if (seenIds.has(input.id)) {
        errors.push(`Duplicate composer input id '${input.id}'`);
      } else {
        seenIds.add(input.id);
      }
      if (typeof input.label !== 'string' || !input.label.trim() || input.label.length > 40) {
        errors.push(`Composer input '${input.id}' needs a label of 1..40 chars`);
      }
      checkIcon(input.icon, `composer input '${input.id}'`, errors, warnings);
      if (input.entry) {
        checkConfinedFile(dir, input.entry, `composer input '${input.id}' entry`, errors);
      } else if (runtime !== 'js') {
        errors.push(`Composer input '${input.id}' must declare its own 'entry' HTML/JS file on a process plugin`);
      } else if (!manifest.entry) {
        errors.push(`Composer input '${input.id}' needs either its own 'entry' or a top-level plugin 'entry'`);
      }
    }
  }

  // Views
  if (hasViews) {
    const seenIds = new Set();
    for (const view of contributes.views) {
      if (typeof view.id !== 'string' || !KEBAB_RE.test(view.id) || view.id.length > 32) {
        errors.push(`View id '${view.id}' must be lowercase kebab-case <= 32 chars`);
      } else if (seenIds.has(view.id)) {
        errors.push(`Duplicate view id '${view.id}'`);
      } else {
        seenIds.add(view.id);
      }
      if (typeof view.title !== 'string' || !view.title.trim() || view.title.length > 48) {
        errors.push(`View '${view.id}' needs a title of 1..48 chars`);
      }
      if (!VALID_VIEW_PLACES.has(view.place)) {
        errors.push(`View '${view.id}' has invalid place '${view.place}' (allowed: sidebar, machines, settings)`);
      } else if (view.place !== 'sidebar') {
        warnings.push(`View '${view.id}' has place '${view.place}': accepted at review, but only 'sidebar' views currently render in the RMA console`);
      }
      checkIcon(view.icon, `view '${view.id}'`, errors, warnings);
      checkConfinedFile(dir, view.entry, `view '${view.id}' entry`, errors);
    }
  }

  // Settings
  if (Array.isArray(contributes.settings)) {
    const seenKeys = new Set();
    const stringKeys = new Set(
      contributes.settings.filter((f) => f && f.type === 'string' && typeof f.key === 'string').map((f) => f.key),
    );
    for (const field of contributes.settings) {
      if (typeof field.key !== 'string' || !SNAKE_RE.test(field.key) || field.key.length > 64) {
        errors.push(`Setting key '${field.key}' must be lowercase snake_case <= 64 chars`);
      } else if (seenKeys.has(field.key)) {
        errors.push(`Duplicate setting key '${field.key}'`);
      } else {
        seenKeys.add(field.key);
      }
      if (!VALID_SETTING_TYPES.has(field.type)) {
        errors.push(`Setting '${field.key}' has unknown type '${field.type}'`);
      }
      if (typeof field.label !== 'string' || !field.label.trim()) {
        errors.push(`Setting '${field.key}' requires a non-empty label`);
      }
      if (field.type === 'secret' && field.default !== undefined && field.default !== null) {
        errors.push(`Secret setting '${field.key}' must not have a default value`);
      } else if (field.default !== undefined && field.default !== null) {
        const why = valueProblem(field, field.default);
        if (why) errors.push(`Setting '${field.key}' default ${why}`);
      }
      checkShowWhen(field.show_when, settings, `Setting '${field.key}'`, errors);
      if (field.type === 'enum') {
        if (!Array.isArray(field.options) || field.options.length === 0) {
          errors.push(`Enum setting '${field.key}' must declare non-empty options`);
        }
      } else if (Array.isArray(field.options) && field.options.length > 0) {
        errors.push(`Setting '${field.key}' declares options, which only 'enum' supports`);
      }
      if (typeof field.min === 'number' && typeof field.max === 'number' && field.min > field.max) {
        errors.push(`Setting '${field.key}' min (${field.min}) exceeds max (${field.max})`);
      }
      const sendTo = field.sendTo ?? field.send_to;
      if (sendTo !== undefined && sendTo !== null) {
        if (field.type !== 'secret') {
          errors.push(`Setting '${field.key}' declares sendTo, which is only allowed on secret settings`);
        } else if (!stringKeys.has(sendTo)) {
          errors.push(`Secret setting '${field.key}' sendTo '${sendTo}' must name one of the plugin's string settings`);
        }
      }
    }
  }

  // Harness block
  if (manifest.harness !== undefined && manifest.harness !== null) {
    const h = manifest.harness;
    if (runtime !== 'process') {
      errors.push("A plugin with a 'harness' block must use runtime 'process'");
    }
    if (h.api !== 1) {
      errors.push(`harness.api must be 1 (got ${JSON.stringify(h.api)})`);
    }
    if (typeof h.id !== 'string' || !KEBAB_RE.test(h.id) || h.id.length > 64) {
      errors.push(`harness.id '${h.id}' must be lowercase kebab-case <= 64 chars`);
    } else if (RESERVED_PLUGIN_NAMES.has(h.id)) {
      errors.push(`harness.id '${h.id}' collides with a built-in RMA harness`);
    }
    if (typeof h.name !== 'string' || !h.name.trim()) {
      errors.push('harness.name must be a non-empty display name');
    }
    // The host reads a map of system to path and nothing else.
    const driver = h.driver;
    const unreadable =
      driver !== undefined &&
      (driver === null || typeof driver !== 'object' || Array.isArray(driver) || Object.values(driver).some((path) => typeof path !== 'string'));
    const driverRel = unreadable ? null : resolveHarnessDriver(manifest);
    if (unreadable) {
      errors.push('harness.driver must be an object naming a path per system, such as { "default": "bin/my-driver" }');
    } else if (!driverRel) {
      errors.push(`harness.driver has no executable entry for platform '${currentPlatformKey()}'`);
    } else {
      checkConfinedFile(dir, driverRel, `harness.driver (${currentPlatformKey()})`, errors, {
        allowMissingBuild,
        warnings,
      });
    }
    checkHarnessIcon(dir, h.icon, warnings);
    if (h.settings !== undefined && h.settings !== null && h.settings !== 'live') {
      errors.push(`harness.settings must be "live" or omitted (got ${JSON.stringify(h.settings)})`);
    }
    if (h.steers_mid_turn === true && h.one_prompt_at_a_time === true) {
      errors.push('harness cannot set both steers_mid_turn: true and one_prompt_at_a_time: true');
    }
    if (Array.isArray(h.permission_modes)) {
      const words = new Set();
      for (const row of h.permission_modes) {
        const word = typeof row === 'string' ? row : row?.w;
        const label = typeof row === 'string' ? row : row?.l;
        if (!word || !label) {
          errors.push('Each harness.permission_modes entry needs non-empty w and l');
        } else if (words.has(word)) {
          errors.push(`Duplicate harness.permission_modes word '${word}'`);
        } else {
          words.add(word);
        }
      }
      if (h.default_permission && !words.has(h.default_permission)) {
        errors.push(`harness.default_permission '${h.default_permission}' is not in permission_modes`);
      }
    } else if (h.default_permission) {
      errors.push('harness.default_permission requires permission_modes');
    }
  }

  return { ok: errors.length === 0, errors, warnings, info };
}

function readPngDimensions(buf) {
  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIG)) return null;
  if (buf.subarray(12, 16).toString('ascii') !== 'IHDR') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function readNeeds(pluginDir) {
  try {
    const { requires, min_version } = JSON.parse(readFileSync(join(pluginDir, 'openremote.json'), 'utf8'));
    return { requires: Array.isArray(requires) ? requires : [], minVersion: min_version };
  } catch {
    return { requires: [] };
  }
}

export function validateMarketplaceFile(filePath, options = {}) {
  const full = resolve(filePath);
  const errors = [];
  const warnings = [];
  if (!existsSync(full)) {
    return { ok: false, errors: [`Marketplace file not found: ${full}`], warnings };
  }
  let catalog;
  try {
    catalog = JSON.parse(readFileSync(full, 'utf8'));
  } catch (e) {
    return { ok: false, errors: [`Invalid JSON in ${full}: ${e.message}`], warnings };
  }
  const marketRoot = full.endsWith(`${sep}.claude-plugin${sep}marketplace.json`)
    ? resolve(full, '..', '..')
    : resolve(full, '..');

  if (typeof catalog.name !== 'string' || !catalog.name.trim()) {
    errors.push('Marketplace catalog requires a non-empty name');
  }
  if (!Array.isArray(catalog.plugins)) {
    errors.push('Marketplace catalog requires a plugins array');
    return { ok: false, errors, warnings };
  }

  if (catalog.newer_plugins !== undefined && !Array.isArray(catalog.newer_plugins)) {
    errors.push("'newer_plugins' must be an array");
    return { ok: false, errors, warnings };
  }

  let totalIconBytes = 0;
  const listed = ['plugins', 'newer_plugins'].flatMap((list) =>
    (catalog[list] ?? []).map((entry, i) => [`${list}[${i}]`, entry]));
  for (const [at, entry] of listed) {
    if (!entry?.name) errors.push(`${at} missing name`);
    if (!entry?.source) errors.push(`${at} missing source`);
    const requires = entry?.metadata?.openremote?.requires;
    const minVersion = entry?.metadata?.openremote?.min_version;
    checkRequires(requires, `${at} metadata.openremote `, errors);
    checkMinVersion(minVersion, `${at} metadata.openremote `, errors);
    if (at.startsWith('newer_') && minVersion === undefined) {
      errors.push(`${at} needs metadata.openremote.min_version; without one it belongs in 'plugins'`);
    }
    if (!at.startsWith('newer_') && minVersion !== undefined) {
      warnings.push(`${at} names a min_version: RMA up to 0.6.21 ignores it and shows the plugin; list it under 'newer_plugins' to hide it there`);
    }
    const iconRel = entry?.metadata?.openremote?.icon;
    if (iconRel) {
      const iconPath = checkConfinedFile(marketRoot, iconRel, `${at} icon`, errors);
      if (iconPath) {
        const buf = readFileSync(iconPath);
        totalIconBytes += buf.length;
        if (buf.length > 128 * 1024) {
          errors.push(`${at} icon '${iconRel}' is ${buf.length} bytes (max 128 KiB)`);
        }
        const dims = readPngDimensions(buf);
        if (!dims) {
          errors.push(`${at} icon '${iconRel}' is not a valid PNG`);
        } else if (dims.width > 1024 || dims.height > 1024) {
          errors.push(`${at} icon '${iconRel}' is ${dims.width}x${dims.height} (max 1024x1024)`);
        }
      }
    }
    if (typeof entry?.source === 'string' && !entry.source.startsWith('http')) {
      const base = catalog.pluginRoot ? join(marketRoot, catalog.pluginRoot) : marketRoot;
      const pluginDir = join(base, entry.source);
      if (existsSync(pluginDir) && statSync(pluginDir).isDirectory()) {
        const res = validatePluginDir(pluginDir, options);
        for (const err of res.errors) errors.push(`${entry.name}: ${err}`);
        for (const w of res.warnings) warnings.push(`${entry.name}: ${w}`);
        const mirrored = Array.isArray(requires) ? requires : [];
        const needs = readNeeds(pluginDir);
        if (needs.minVersion !== undefined && needs.minVersion !== minVersion) {
          warnings.push(`${entry.name}: the plugin says min_version ${needs.minVersion}; mirror it in metadata.openremote.min_version`);
        }
        const missing = needs.requires.filter((w) => !mirrored.includes(w));
        if (missing.length > 0) {
          warnings.push(`${entry.name}: the plugin requires ${missing.join(', ')}; mirror it in metadata.openremote.requires`);
        }
      } else {
        errors.push(`${at} relative source '${entry.source}' does not exist at ${pluginDir}`);
      }
    }
  }
  if (totalIconBytes > 1024 * 1024) {
    errors.push(`Total marketplace icon bytes (${totalIconBytes}) exceed 1 MiB catalog budget`);
  }

  return { ok: errors.length === 0, errors, warnings };
}

export function validateAcpConfigFile(filePath) {
  const full = resolve(filePath);
  const errors = [];
  if (!existsSync(full)) {
    return { ok: false, errors: [`ACP config not found: ${full}`] };
  }
  let raw;
  try {
    raw = JSON.parse(readFileSync(full, 'utf8'));
  } catch (e) {
    return { ok: false, errors: [`Invalid JSON: ${e.message}`] };
  }
  const items = Array.isArray(raw) ? raw : Array.isArray(raw?.harnesses) ? raw.harnesses : null;
  if (!items) {
    return { ok: false, errors: ['ACP config must be a JSON array or {"harnesses": [...]}'] };
  }
  const seen = new Set();
  for (const [i, item] of items.entries()) {
    if (!item?.id || !KEBAB_RE.test(item.id) || item.id.length > 64) {
      errors.push(`harnesses[${i}].id must be lowercase kebab-case <= 64 chars`);
    } else if (RESERVED_PLUGIN_NAMES.has(item.id)) {
      errors.push(`harnesses[${i}].id '${item.id}' collides with a built-in RMA harness`);
    } else if (seen.has(item.id)) {
      errors.push(`Duplicate ACP harness id '${item.id}'`);
    } else {
      seen.add(item.id);
    }
    if (!item?.label || typeof item.label !== 'string') {
      errors.push(`harnesses[${i}] requires a non-empty label`);
    }
    if (!item?.command || typeof item.command !== 'string') {
      errors.push(`harnesses[${i}] requires a non-empty command`);
    }
  }
  return { ok: errors.length === 0, errors };
}

export function validateSkillsDir(targetPath) {
  const root = resolve(targetPath);
  const results = [];
  if (!existsSync(root)) {
    return { ok: false, results: [{ name: targetPath, ok: false, errors: [`Path not found: ${root}`] }] };
  }
  const dirs = existsSync(join(root, 'SKILL.md'))
    ? [root]
    : readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
        .map((d) => join(root, d.name));

  for (const dir of dirs) {
    const folderName = dir.split(sep).pop();
    const errors = [];
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(folderName)) {
      errors.push(`Folder '${folderName}' must be lowercase kebab-case`);
    }
    const skillMd = join(dir, 'SKILL.md');
    if (!existsSync(skillMd)) {
      errors.push('Missing SKILL.md');
    } else {
      const content = readFileSync(skillMd, 'utf8');
      const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
      if (!match) {
        errors.push('SKILL.md must begin with valid YAML frontmatter (--- ... ---)');
      } else {
        const fm = match[1];
        const nameMatch = fm.match(/^name:\s*(.+)$/m);
        const descMatch = fm.match(/^description:\s*(.+)$/m);
        const name = nameMatch ? nameMatch[1].trim().replace(/^['"]|['"]$/g, '') : '';
        const desc = descMatch ? descMatch[1].trim().replace(/^['"]|['"]$/g, '') : '';
        if (!name) errors.push("Frontmatter missing 'name'");
        else if (name !== folderName) errors.push(`Frontmatter name '${name}' != directory '${folderName}'`);
        if (!desc) errors.push("Frontmatter missing 'description'");
        if (Buffer.byteLength(content, 'utf8') > 256 * 1024) {
          errors.push('SKILL.md exceeds RMA 256 KiB limit');
        }
      }
    }
    results.push({ name: folderName, ok: errors.length === 0, errors });
  }
  return { ok: results.every((r) => r.ok) && results.length > 0, results };
}
