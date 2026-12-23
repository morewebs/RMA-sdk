/**
 * Live stdio protocol smoke testers for RMA Process plugins and Harness drivers.
 * Spawns the real compiled executable with RMA's environment rules and checks
 * JSON-RPC / NDJSON handshakes and clean exit on EOF / shutdown.
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

import { resolveHarnessDriver, resolveProcessEntry } from './validate.mjs';

const ROOT_VAR = '${OPENREMOTE_PLUGIN_ROOT}';

function buildScrubbedEnv(pluginDir, pluginName) {
  const allow = new Set([
    'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'LC_ALL',
    'LC_CTYPE', 'TZ', 'XDG_RUNTIME_DIR', 'USERPROFILE', 'USERNAME', 'HOMEDRIVE',
    'HOMEPATH', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATHEXT',
    'TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES',
    'PROGRAMFILES(X86)', 'PROGRAMW6432', 'COMMONPROGRAMFILES',
    'COMMONPROGRAMFILES(X86)', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS',
  ]);
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (allow.has(k.toUpperCase()) && v !== undefined) env[k] = v;
  }
  const dataDir = join(tmpdir(), `rma-sdk-smoke-${pluginName}-${Date.now()}`);
  mkdirSync(dataDir, { recursive: true });
  env.OPENREMOTE_PLUGIN_ID = `${pluginName}@local`;
  env.OPENREMOTE_PLUGIN_ROOT = pluginDir;
  env.OPENREMOTE_PLUGIN_DATA = dataDir;
  return { env, dataDir };
}

function resolveBin(pluginDir, raw) {
  const clean = raw.startsWith(ROOT_VAR)
    ? raw.slice(ROOT_VAR.length).replace(/^[/\\]+/, '')
    : raw.replace(/^\.\//, '');
  return join(pluginDir, clean);
}

export async function smokeProcessPlugin(pluginDir, options = {}) {
  const dir = resolve(pluginDir);
  const manifest = JSON.parse(readFileSync(join(dir, 'openremote.json'), 'utf8'));
  const hooks = manifest.contributes?.hooks ?? [];
  for (const [option, hook] of [
    ['turnStart', 'turn_start'], ['turnEnd', 'turn_end'],
    ['sessionStart', 'session_start'], ['toolStart', 'tool_start'], ['toolEnd', 'tool_end'],
  ]) {
    if (options[option] != null && !hooks.includes(hook)) {
      throw new Error(`Manifest does not declare contributes.hooks '${hook}', so RMA would never send it`);
    }
  }
  // RMA adds read_chats to the powers of a plugin that declares a hook.
  const powers = [...new Set([...(manifest.powers ?? []), ...(hooks.length ? ['read_chats'] : [])])];
  const entry = resolveProcessEntry(dir, manifest);
  if (!entry) throw new Error('Manifest has no process entry');
  const bin = resolveBin(dir, entry.command);
  if (!existsSync(bin)) throw new Error(`Compiled process entry not found: ${bin}`);
  const args = entry.args.map((a) => a.replaceAll(ROOT_VAR, dir));
  const { env, dataDir } = buildScrubbedEnv(dir, manifest.name || 'plugin');

  const child = spawn(bin, args, { cwd: dir, env, stdio: ['pipe', 'pipe', 'pipe'] });
  const stderrLines = [];
  child.stderr.on('data', (chunk) => stderrLines.push(chunk.toString('utf8')));

  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map();
  const logs = [];
  const nonJson = [];

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      nonJson.push(trimmed);
      return;
    }
    if (msg.method === 'log') {
      logs.push(msg.params);
      return;
    }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve: res } = pending.get(msg.id);
      pending.delete(msg.id);
      res(msg);
    }
  });

  let nextId = 1;
  const rpc = (method, params, timeoutMs = 10000) =>
    new Promise((res, rej) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        rej(new Error(`Timeout waiting for reply to ${method}`));
      }, timeoutMs);
      pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          res(msg);
        },
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  try {
    const initReply = await rpc('initialize', {
      protocol: 1,
      openremote: '0.6.13',
      plugin: {
        id: env.OPENREMOTE_PLUGIN_ID,
        name: manifest.name,
        version: manifest.version ?? '0.1.0',
        root: dir,
        data: dataDir,
        scope: 'machine',
      },
      powers,
      settings: options.settings ?? {},
      platform: process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux',
    });

    if (initReply.result?.protocol !== 1) {
      throw new Error(`initialize did not answer { protocol: 1 }: ${JSON.stringify(initReply)}`);
    }

    let toolReply = null;
    if (options.tool) {
      toolReply = await rpc('tools/call', {
        name: options.tool,
        arguments: options.arguments ?? {},
        chat: { id: 'smoke-chat', workspace: options.workspace ?? dir, harness: 'claude', model: null },
      });
    }

    let uiReply = null;
    if (options.uiRequest) {
      uiReply = await rpc('ui/request', {
        name: options.uiRequest,
        params: options.uiParams ?? {},
      });
    }

    const chat = { id: 'smoke-chat', workspace: options.workspace ?? dir, harness: 'claude', model: null };
    const userText = options.turnStart ?? 'Hello from rma-sdk smoke test';
    const warnings = [];
    const checkLength = (hook, { context = '' }) => {
      const length = [...context.trim()].length;
      if (length > 4000) warnings.push(`${hook} context is ${length} characters; RMA cuts it at 4,000`);
    };

    let turnStartReply = null;
    if (options.turnStart != null) {
      // RMA gives turn_start 8 seconds before the message goes without it.
      turnStartReply = await rpc('chat/turn_start', { chat, turn: 1, text: userText, origin: null }, 8000);
      const result = turnStartReply.result;
      if (turnStartReply.error || !result || typeof result !== 'object' || Array.isArray(result)) {
        throw new Error(`chat/turn_start must answer {} or { context }: ${JSON.stringify(turnStartReply)}`);
      }
      if (result.context !== undefined && typeof result.context !== 'string') {
        throw new Error(`chat/turn_start 'context' must be a string: ${JSON.stringify(result)}`);
      }
      checkLength('turn_start', result);
    }

    // RMA gives these 6 seconds, then the call goes on as if nothing was said.
    const answered = async (hook, params, keys) => {
      const reply = await rpc(`chat/${hook}`, { chat, ...params }, hook === 'session_start' ? 8000 : 6000);
      const result = reply.result;
      if (reply.error || !result || typeof result !== 'object' || Array.isArray(result)) {
        throw new Error(`chat/${hook} must answer an object: ${JSON.stringify(reply)}`);
      }
      for (const key of keys) {
        if (result[key] !== undefined && typeof result[key] !== 'string') {
          throw new Error(`chat/${hook} '${key}' must be a string: ${JSON.stringify(result)}`);
        }
      }
      checkLength(hook, result);
      return reply;
    };
    const call = {
      turn: 1,
      call: 'smoke-call',
      tool: { name: 'Bash', kind: 'shell', input: { command: options.toolStart ?? 'echo smoke' } },
    };
    const sessionStartReply = options.sessionStart != null
      ? await answered('session_start', { source: options.sessionStart }, ['context'])
      : null;
    const toolStartReply = options.toolStart != null ? await answered('tool_start', call, ['deny']) : null;
    const toolEndReply = options.toolEnd != null
      ? await answered(
        'tool_end',
        { ...call, output: options.toolEnd, is_error: false, can_replace: true },
        ['output', 'context'],
      )
      : null;

    let turnEndReply = null;
    if (options.turnEnd != null) {
      turnEndReply = await rpc(
        'chat/turn_end',
        { chat, turn: 1, outcome: 'completed', origin: null, user: userText, assistant: options.turnEnd },
        60000,
      );
      if (turnEndReply.error) {
        throw new Error(`chat/turn_end failed: ${JSON.stringify(turnEndReply.error)}`);
      }
    }

    child.stdin.end();
    const exitCode = await new Promise((res, rej) => {
      const timer = setTimeout(() => {
        child.kill();
        rej(new Error('Process plugin did not exit within 5s after stdin EOF'));
      }, 5000);
      child.once('exit', (code) => {
        clearTimeout(timer);
        res(code);
      });
    });

    if (nonJson.length > 0) {
      throw new Error(`Process plugin wrote non-JSON lines to stdout: ${nonJson.join(' | ')}`);
    }
    if (exitCode !== 0) {
      throw new Error(`Process plugin exited with code ${exitCode} on stdin EOF`);
    }

    return {
      ok: true,
      initReply,
      toolReply,
      uiReply,
      turnStartReply,
      turnEndReply,
      sessionStartReply,
      toolStartReply,
      toolEndReply,
      warnings,
      logs,
      stderr: stderrLines.join(''),
    };
  } catch (err) {
    child.kill();
    throw err;
  }
}

function runOneShot(bin, args, cwd, timeoutMs = 5000) {
  return new Promise((res, rej) => {
    const child = spawn(bin, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c.toString('utf8'); });
    child.stderr.on('data', (c) => { stderr += c.toString('utf8'); });
    const timer = setTimeout(() => {
      child.kill();
      rej(new Error(`Timed out running ${args.join(' ')}`));
    }, timeoutMs);
    child.once('exit', (code) => {
      clearTimeout(timer);
      res({ code, stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

export async function smokeHarnessPlugin(pluginDir, options = {}) {
  const dir = resolve(pluginDir);
  const manifest = JSON.parse(readFileSync(join(dir, 'openremote.json'), 'utf8'));
  const driverRel = resolveHarnessDriver(manifest);
  if (!driverRel) throw new Error('Manifest has no harness.driver for this OS');
  const bin = resolveBin(dir, driverRel);
  if (!existsSync(bin)) throw new Error(`Compiled harness driver not found: ${bin}`);
  const baseArgs = Array.isArray(manifest.harness?.args) ? manifest.harness.args : [];

  const probeRun = await runOneShot(bin, [...baseArgs, '--probe'], dir, 5000);
  if (probeRun.code !== 0) {
    throw new Error(`--probe exited ${probeRun.code}: ${probeRun.stderr}`);
  }
  const probe = JSON.parse(probeRun.stdout);
  if (typeof probe.available !== 'boolean') {
    throw new Error(`--probe missing boolean 'available': ${probeRun.stdout}`);
  }

  let commands = null;
  if (manifest.harness?.commands) {
    const cmdRun = await runOneShot(bin, [...baseArgs, '--commands', dir], dir, 10000);
    if (cmdRun.code !== 0) throw new Error(`--commands exited ${cmdRun.code}`);
    commands = JSON.parse(cmdRun.stdout);
  }

  // Session round-trip
  const child = spawn(bin, baseArgs, { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] });
  const events = [];
  const nonJson = [];
  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      events.push(JSON.parse(trimmed));
    } catch {
      nonJson.push(trimmed);
    }
  });

  const send = (obj) => child.stdin.write(`${JSON.stringify(obj)}\n`);
  send({
    type: 'spawn',
    cwd: options.cwd ?? dir,
    model: manifest.harness?.default_model ?? null,
    permission_mode: manifest.harness?.default_permission ?? null,
    effort: null,
    resume: null,
    fast: false,
    mcp_servers: [],
    allowed_tools: [],
  });
  send({ type: 'prompt', text: options.prompt ?? 'Hello from rma-sdk smoke test' });
  send({ type: 'shutdown' });
  child.stdin.end();

  const exitCode = await new Promise((res, rej) => {
    const timer = setTimeout(() => {
      child.kill();
      rej(new Error('Harness driver did not exit within 5s after shutdown'));
    }, 5000);
    child.once('exit', (code) => {
      clearTimeout(timer);
      res(code);
    });
  });

  if (nonJson.length > 0) {
    throw new Error(`Harness driver wrote non-JSON to stdout: ${nonJson.join(' | ')}`);
  }
  if (exitCode !== 0) {
    throw new Error(`Harness driver exited with code ${exitCode}`);
  }
  if (!events.some((e) => e.type === 'initialized')) {
    throw new Error('Harness driver never emitted initialized event');
  }
  if (!events.some((e) => e.type === 'turn_completed')) {
    throw new Error('Harness driver never emitted turn_completed event');
  }

  return { ok: true, probe, commands, events };
}
