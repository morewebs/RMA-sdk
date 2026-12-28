import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

import {
  validateAcpConfigFile,
  validateMarketplaceFile,
  validatePluginDir,
  validateSkillsDir,
  resolveProcessEntry,
} from '../cli/validate.mjs';
import { scaffoldProject, TEMPLATES } from '../cli/scaffold.mjs';
import { smokeHarnessPlugin, smokeProcessPlugin } from '../cli/smoke.mjs';
import { startProcessPlugin, runHarnessDriver, textResult } from '../packages/plugin-process-node/index.mjs';

const ROOT = resolve(import.meta.dirname, '..');

test('all JSON schemas parse cleanly', () => {
  for (const name of ['openremote.schema.json', 'marketplace.schema.json', 'acp-harnesses.schema.json']) {
    const doc = JSON.parse(readFileSync(join(ROOT, 'schemas', name), 'utf8'));
    assert.ok(doc.$schema);
    assert.ok(doc.title);
  }
});

test('all 7 Agent Skills pass Agent Skills Standard validation', () => {
  const res = validateSkillsDir(join(ROOT, 'skills'));
  assert.equal(res.ok, true, JSON.stringify(res, null, 2));
  assert.equal(res.results.length, 7);
});

test('all plugin, marketplace, and ACP examples pass strict validation', () => {
  const pluginExamples = [
    '01-js-prompt-templates',
    '02-js-api-fetcher',
    '03-process-workspace-inspector',
    '04-wasm-json-tools',
    '05-harness-minimal',
    '06-content-team-pack',
    '11-process-turn-memory',
  ];
  for (const ex of pluginExamples) {
    const res = validatePluginDir(join(ROOT, 'examples', ex));
    assert.equal(res.ok, true, `${ex} failed: ${JSON.stringify(res.errors)}`);
  }

  const mkt = validateMarketplaceFile(join(ROOT, 'examples', '10-marketplace-starter', '.claude-plugin', 'marketplace.json'));
  assert.equal(mkt.ok, true, JSON.stringify(mkt.errors));

  const acp = validateAcpConfigFile(join(ROOT, 'examples', '07-acp-custom-agent', 'acp-harnesses.json'));
  assert.equal(acp.ok, true, JSON.stringify(acp.errors));
});

test('validator catches real daemon-rejected mistakes', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'rma-sdk-val-'));
  try {
    const { outDir } = scaffoldProject('js-composer', 'bad-test', tmp);
    const okRes = validatePluginDir(outDir);
    assert.equal(okRes.ok, true);

    // Reject reserved name, unknown contributes key, secret default, and >64-char MCP tool name
    const badDir = mkdtempSync(join(tmpdir(), 'rma-sdk-bad-'));
    try {
      writeFileSync(join(badDir, 'main.js'), '// ok');
      writeFileSync(
        join(badDir, 'openremote.json'),
        JSON.stringify({
          api: 1,
          name: 'claude',
          runtime: 'js',
          entry: 'main.js',
          contributes: {
            harnesses: [],
            settings: [{ key: 'k', type: 'secret', label: 'K', default: 'nope', sendTo: 'missing' }],
          },
        }),
      );
      const bad = validatePluginDir(badDir);
      assert.equal(bad.ok, false);
      assert.ok(bad.errors.some((e) => e.includes('reserved')));
      assert.ok(bad.errors.some((e) => e.includes('contributes.harnesses')));
      assert.ok(bad.errors.some((e) => e.includes('must not have a default')));
      assert.ok(bad.errors.some((e) => e.includes('sendTo')));

      const tool = (read_only) => {
        writeFileSync(
          join(badDir, 'openremote.json'),
          JSON.stringify({
            api: 1,
            name: 'one-tool',
            runtime: 'wasm',
            entry: 'main.js',
            contributes: { tools: [{ name: 'count', description: 'Counts.', read_only }] },
          }),
        );
        return validatePluginDir(badDir).errors.filter((e) => e.includes('read_only'));
      };
      assert.equal(tool('yes').length, 1);
      assert.deepEqual(tool(true), []);
    } finally {
      rmSync(badDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('validator holds contributes.hooks to the daemon rules', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'rma-sdk-hooks-'));
  const check = (manifest) => {
    writeFileSync(join(tmp, 'openremote.json'), JSON.stringify({ api: 1, name: 'memo', ...manifest }));
    return validatePluginDir(tmp);
  };
  const refused = (manifest, why) => {
    const res = check(manifest);
    assert.ok(res.errors.some((e) => e.includes(why)), `${why}: ${JSON.stringify(res.errors)}`);
  };
  try {
    writeFileSync(join(tmp, 'run'), '');
    writeFileSync(join(tmp, 'main.js'), '');
    const process_ = (hooks) => ({ runtime: 'process', entry: 'run', contributes: { hooks } });

    for (const hooks of [['turn_start'], ['turn_end', 'turn_start'], ['session_start', 'tool_start', 'tool_end'], []]) {
      const res = check(process_(hooks));
      assert.equal(res.ok, true, JSON.stringify(res.errors));
    }
    assert.equal(check({ runtime: 'process', contributes: { hooks: [] } }).ok, true);
    assert.equal(check({ runtime: 'js', entry: 'main.js', contributes: { hooks: [] } }).ok, true);

    refused({ runtime: 'process', contributes: { hooks: ['turn_end'] } }, "requires 'entry'");
    refused({ runtime: 'js', entry: 'main.js', contributes: { hooks: ['turn_end'] } }, 'only a process plugin');
    refused({ runtime: 'content', contributes: { hooks: ['turn_end'] } }, 'only a process plugin');
    refused(process_(['turn_middle']), "names 'turn_middle'");
    refused(process_(['turn_end', 'turn_end']), "two hooks are named 'turn_end'");
    refused(process_('turn_end'), 'must be a list');
    refused(process_(null), 'must be a list');
    refused(process_([1]), 'must be a list');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('turn memory example answers both hooks and recalls what it saved', async () => {
  const dir = join(ROOT, 'examples', '11-process-turn-memory');
  const res = await smokeProcessPlugin(dir, { turnStart: 'where is the kettle', turnEnd: 'In the pantry.' });
  assert.deepEqual(res.turnStartReply.result, {});
  assert.deepEqual(res.turnEndReply.result, {});

  await assert.rejects(
    smokeProcessPlugin(join(ROOT, 'examples', '03-process-workspace-inspector'), { turnStart: 'hi' }),
    /does not declare/,
  );

  const data = mkdtempSync(join(tmpdir(), 'rma-sdk-memory-'));
  const manifest = JSON.parse(readFileSync(join(dir, 'openremote.json'), 'utf8'));
  const bin = join(dir, resolveProcessEntry(dir, manifest).command);
  const run = async (method, params) => {
    const child = spawn(bin, [], { stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (c) => { out += c.toString('utf8'); });
    const init = {
      protocol: 1,
      openremote: '0.0.0',
      plugin: { id: 'turn-memory@local', name: 'turn-memory', root: dir, data, scope: 'machine' },
      platform: 'linux',
    };
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: init })}\n`);
    child.stdin.end(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method, params })}\n`);
    await new Promise((r) => child.once('close', r));
    return JSON.parse(out.trim().split('\n')[1]).result;
  };
  try {
    const chat = { id: 'c1', workspace: '/repo', harness: 'claude', model: null };
    await run('chat/turn_end', {
      chat, turn: 1, outcome: 'completed', origin: null, user: 'where is the kettle', assistant: 'In the pantry.',
    });
    const recalled = await run('chat/turn_start', { chat, turn: 2, text: 'kettle again', origin: null });
    assert.match(recalled.context, /In the pantry\./);
    const elsewhere = await run('chat/turn_start', {
      chat: { ...chat, workspace: '/other' }, turn: 1, text: 'kettle again', origin: null,
    });
    assert.deepEqual(elsewhere, {});
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
});

test('Node process plugin helper answers turn hooks without queueing behind a slow one', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let buf = '';
  output.on('data', (c) => { buf += c.toString('utf8'); });
  let release;
  const slow = new Promise((r) => { release = r; });

  const { done } = startProcessPlugin({
    input,
    output,
    onTurnStart: ({ text }) => {
      release();
      return text === 'quiet' ? undefined : `about ${text}`;
    },
    onTurnEnd: () => slow,
  });
  const send = (id, method, params) => input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  send(1, 'chat/turn_end', {});
  send(2, 'chat/turn_start', { text: 'kettles' });
  send(3, 'chat/turn_start', { text: 'quiet' });
  input.end();
  await done;

  const replies = Object.fromEntries(buf.trim().split('\n').map((l) => JSON.parse(l)).map((r) => [r.id, r.result]));
  assert.deepEqual(replies, { 1: {}, 2: { context: 'about kettles' }, 3: {} });
});

test('Node process plugin helper answers the tool hooks', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let buf = '';
  output.on('data', (c) => { buf += c.toString('utf8'); });
  const { done } = startProcessPlugin({
    input,
    output,
    onSessionStart: ({ source }) => `hello, ${source}`,
    onToolStart: ({ tool }) => (tool.input.command === 'rm' ? { deny: 'no' } : undefined),
    onToolEnd: ({ output: said }) => ({ output: said.slice(0, 2) }),
  });
  const send = (id, method, params) => input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  send(1, 'chat/session_start', { source: 'startup' });
  send(2, 'chat/tool_start', { tool: { input: { command: 'rm' } } });
  send(3, 'chat/tool_start', { tool: { input: { command: 'ls' } } });
  send(4, 'chat/tool_end', { output: 'long' });
  input.end();
  await done;
  const replies = Object.fromEntries(buf.trim().split('\n').map((l) => JSON.parse(l)).map((r) => [r.id, r.result]));
  assert.deepEqual(replies, { 1: { context: 'hello, startup' }, 2: { deny: 'no' }, 3: {}, 4: { output: 'lo' } });
});

test('Node process plugin helper aborts a cancelled call and skips one still waiting', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let buf = '';
  output.on('data', (c) => { buf += c.toString('utf8'); });
  const ran = [];
  const { done } = startProcessPlugin({
    input,
    output,
    tools: {
      wait: (args, params, ctx, signal) => new Promise((resolve) => {
        ran.push('wait');
        signal.addEventListener('abort', () => resolve('stopped'));
      }),
      quick: (args, params, ctx, signal) => {
        ran.push(args.n);
        return String(signal.aborted);
      },
    },
  });
  const send = (msg) => input.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
  const call = (id, name, args = {}) => send({ id, method: 'tools/call', params: { name, arguments: args } });
  const cancel = (id) => send({ method: 'call/cancelled', params: { id } });
  call(1, 'wait');
  call(2, 'quick', { n: 2 });
  call(3, 'quick', { n: 3 });
  await new Promise((r) => setImmediate(r));
  cancel(2);
  cancel(99);
  cancel(1);
  input.end();
  await done;
  const replies = buf.trim().split('\n').map((l) => JSON.parse(l)).map((r) => [r.id, r.result.content[0].text]);
  assert.deepEqual(replies, [[1, 'stopped'], [3, 'false']]);
  assert.deepEqual(ran, ['wait', 3]);
});

test('Node process plugin helper answers hooks while a tool or ui request runs', { timeout: 5000 }, async () => {
  for (const [method, name] of [['tools/call', 'slow'], ['ui/request', 'page']]) {
    const input = new PassThrough();
    const output = new PassThrough();
    const replies = [];
    let release;
    const slow = new Promise((r) => { release = r; });
    // The slow work ends only once the last hook is answered.
    output.on('data', (c) => {
      for (const line of c.toString('utf8').trim().split('\n')) replies.push(JSON.parse(line));
      if (replies.some((r) => r.id === 4)) release('done');
    });
    const { done } = startProcessPlugin({
      input,
      output,
      tools: { slow: () => slow },
      uiRequests: { page: () => slow },
      onToolStart: (params, ctx) => ({ deny: ctx.settings.why }),
      onToolEnd: () => ({ context: 'noted' }),
    });
    const send = (msg) => input.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
    send({ id: 1, method: 'initialize', params: { protocol: 1, settings: { why: 'old' } } });
    send({ id: 2, method, params: { name } });
    send({ method: 'settings/changed', params: { settings: { why: 'new' } } });
    send({ id: 3, method: 'chat/tool_start', params: {} });
    send({ id: 4, method: 'chat/tool_end', params: {} });
    input.end();
    await done;
    assert.deepEqual(replies.map((r) => r.id), [1, 3, 4, 2], method);
    assert.deepEqual(replies[1].result, { deny: 'new' });
    assert.deepEqual(replies[2].result, { context: 'noted' });
  }
});

test('Node process plugin helper runs tools and hooks after the settings that came before them', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let buf = '';
  output.on('data', (c) => { buf += c.toString('utf8'); });
  const applied = [];
  const later = (what) => new Promise((r) => { setImmediate(() => { applied.push(what); r(); }); });
  const { done } = startProcessPlugin({
    input,
    output,
    tools: { read: (args, params, ctx) => `${ctx.settings.n} after ${applied.join(', ')}` },
    onInitialize: () => later('initialize'),
    onSettingsChanged: () => later('settings'),
    onToolStart: () => ({ deny: applied.join(', ') }),
  });
  const send = (msg) => input.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
  send({ id: 1, method: 'initialize', params: { protocol: 1, settings: { n: 1 } } });
  send({ method: 'settings/changed', params: { settings: { n: 2 } } });
  send({ id: 2, method: 'tools/call', params: { name: 'read' } });
  send({ id: 3, method: 'chat/tool_start', params: {} });
  input.end();
  await done;
  const replies = buf.trim().split('\n').map((l) => JSON.parse(l));
  const result = (id) => replies.find((r) => r.id === id).result;
  assert.equal(result(2).content[0].text, '2 after initialize, settings');
  assert.deepEqual(result(3), { deny: 'initialize, settings' });
});

test('process smoke warns of a hook context RMA would cut', async (t) => {
  const { dir, write } = pluginFolder(t);
  let node = relative(dir, process.execPath);
  // No relative path leads to another drive on Windows, so bring Node here.
  if (isAbsolute(node)) {
    node = basename(process.execPath);
    copyFileSync(process.execPath, join(dir, node));
  }
  write('openremote.json', JSON.stringify({
    api: 1,
    name: 'memo',
    runtime: 'process',
    entry: { command: node, args: ['plugin.mjs'] },
    contributes: { hooks: ['session_start', 'tool_end'] },
  }));
  const helper = pathToFileURL(join(ROOT, 'packages', 'plugin-process-node', 'index.mjs')).href;
  write('plugin.mjs', `import { startProcessPlugin } from ${JSON.stringify(helper)};
const context = 'x'.repeat(4001);
startProcessPlugin({ onSessionStart: () => context, onToolEnd: () => ({ context }) });`);
  const { warnings } = await smokeProcessPlugin(dir, { sessionStart: 'startup', toolEnd: '' });
  assert.deepEqual(warnings.map((w) => w.split(' ')[0]), ['session_start', 'tool_end']);
});

test('every scaffold template generates a clean, valid project', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'rma-sdk-scaffold-'));
  try {
    for (const template of TEMPLATES) {
      const name = `demo-${template}`;
      const { outDir } = scaffoldProject(template, name, tmp);
      if (['js-composer', 'js-view', 'process-tools', 'process-fullstack', 'process-hooks', 'wasm-tools', 'harness', 'content'].includes(template)) {
        const res = validatePluginDir(outDir, { allowMissingBuild: true });
        assert.equal(res.ok, true, `${template} failed validation: ${JSON.stringify(res.errors)}`);
      } else if (template === 'marketplace') {
        const res = validateMarketplaceFile(join(outDir, '.claude-plugin', 'marketplace.json'));
        assert.equal(res.ok, true, JSON.stringify(res.errors));
      } else if (template === 'acp') {
        const res = validateAcpConfigFile(join(outDir, 'acp-harnesses.json'));
        assert.equal(res.ok, true, JSON.stringify(res.errors));
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('compiled Rust process plugin passes live smoke-process (initialize, tools/call, ui/request, EOF exit)', async () => {
  const dir = join(ROOT, 'examples', '03-process-workspace-inspector');
  const res = await smokeProcessPlugin(dir, {
    tool: 'workspace_summary',
    arguments: { path: dir },
    uiRequest: 'status',
  });
  assert.equal(res.ok, true);
  assert.equal(res.initReply.result.protocol, 1);
  assert.equal(res.toolReply.result.isError, false);
  const summary = JSON.parse(res.toolReply.result.content[0].text);
  assert.ok(summary.files.includes('openremote.json'));
  assert.equal(res.uiReply.result.ok, true);
});

test('compiled Rust WASM plugin matches exact RMA ABI (exports, imports, json_format, slugify)', async () => {
  const wasmPath = join(ROOT, 'examples', '04-wasm-json-tools', 'tool.wasm');
  const bytes = readFileSync(wasmPath);
  const mod = await WebAssembly.compile(bytes);

  const exportNames = new Set(WebAssembly.Module.exports(mod).map((e) => e.name));
  assert.ok(exportNames.has('memory'));
  assert.ok(exportNames.has('or_alloc'));
  assert.ok(exportNames.has('or_call'));

  const imports = WebAssembly.Module.imports(mod);
  for (const imp of imports) {
    assert.equal(imp.module, 'openremote', `unexpected import module: ${imp.module}.${imp.name}`);
    assert.equal(imp.name, 'log', `pure-compute wasm must not import ${imp.name}`);
  }

  const logs = [];
  const invoke = async (payload) => {
    let mem;
    const inst = await WebAssembly.instantiate(mod, {
      openremote: {
        log(ptr, len) {
          const text = new TextDecoder().decode(new Uint8Array(mem.buffer, ptr, len));
          logs.push(text);
        },
      },
    });
    mem = inst.exports.memory;
    const encoded = new TextEncoder().encode(JSON.stringify(payload));
    const ptr = inst.exports.or_alloc(encoded.length);
    new Uint8Array(mem.buffer, ptr, encoded.length).set(encoded);
    const packed = BigInt.asUintN(64, inst.exports.or_call(ptr, encoded.length));
    const outPtr = Number(packed >> 32n);
    const outLen = Number(packed & 0xffffffffn);
    const outText = new TextDecoder().decode(new Uint8Array(mem.buffer, outPtr, outLen));
    return JSON.parse(outText);
  };

  const formatted = await invoke({
    tool: 'json_format',
    arguments: { json: '{"b":2,"a":1}', compact: true },
    settings: {},
    chat: { id: 'c1', workspace: null, harness: 'claude', model: null },
  });
  assert.equal(formatted.isError, false);
  assert.equal(formatted.content[0].text, '{"a":1,"b":2}');

  const slug = await invoke({
    tool: 'slugify',
    arguments: { text: 'Hello, RMA World!' },
    settings: { separator: '_' },
    chat: { id: 'c1', workspace: null, harness: 'claude', model: null },
  });
  assert.equal(slug.isError, false);
  assert.equal(slug.content[0].text, 'hello_rma_world');
  assert.equal(logs.length, 2);
});

test('compiled Rust harness plugin passes live smoke-harness (--probe, --commands, session round-trip)', async () => {
  const dir = join(ROOT, 'examples', '05-harness-minimal');
  const res = await smokeHarnessPlugin(dir, { prompt: 'hello harness' });
  assert.equal(res.ok, true);
  assert.equal(res.probe.available, true);
  assert.ok(res.commands.commands.some((c) => c.name === 'echo-check'));
  assert.ok(res.events.some((e) => e.type === 'initialized'));
  assert.ok(res.events.some((e) => e.type === 'text_delta' && e.text.includes('hello harness')));
  assert.ok(res.events.some((e) => e.type === 'turn_completed' && e.coarse === 'completed'));
  assert.ok(res.events.some((e) => e.type === 'closed'));
});

test('ACP example agent speaks initialize, session/new, and session/prompt cleanly', async () => {
  const agentPath = join(ROOT, 'examples', '07-acp-custom-agent', 'agent.mjs');
  const child = spawn(process.execPath, [agentPath], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  child.stdout.on('data', (c) => { stdout += c.toString('utf8'); });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'session/new', params: {} }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'session/prompt', params: { sessionId: 'acp-session-1', prompt: [{ type: 'text', text: 'ping' }] } }) + '\n');
  child.stdin.end();
  const code = await new Promise((r) => child.once('exit', r));
  assert.equal(code, 0);
  const msgs = stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(msgs[0].result.agentInfo.name, 'echo-acp');
  assert.equal(msgs[1].result.sessionId, 'acp-session-1');
  assert.equal(msgs[2].method, 'session/update');
  assert.equal(msgs[2].params.update.content.text, '[EchoACP] ping');
  assert.equal(msgs[3].result.stopReason, 'end_turn');
});

test('Node process plugin and harness driver helpers handle round-trips over streams', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let buf = '';
  output.on('data', (c) => { buf += c.toString('utf8'); });

  const { done } = startProcessPlugin({
    input,
    output,
    tools: { ping: (args) => textResult(`pong:${args.x}`) },
    uiRequests: { info: () => ({ ready: true }) },
  });

  input.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocol: 1, settings: {} } }) + '\n');
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'ping', arguments: { x: 42 }, chat: { id: 'c1', workspace: null } } }) + '\n');
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ui/request', params: { name: 'info', params: {} } }) + '\n');
  input.end();
  await done;

  const replies = buf.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(replies[0].result.protocol, 1);
  assert.equal(replies[1].result.content[0].text, 'pong:42');
  assert.equal(replies[2].result.ready, true);

  // Harness driver helper
  const hOut = new PassThrough();
  let hBuf = '';
  hOut.on('data', (c) => { hBuf += c.toString('utf8'); });
  await runHarnessDriver({
    argv: ['--probe'],
    output: hOut,
    probe: () => ({ available: true, version: '1.0.0', signed_in: true, reason: null }),
    onSpawn: () => {},
    onPrompt: () => {},
  });
  assert.equal(JSON.parse(hBuf.trim()).available, true);
});

test('Node harness driver helper answers the account commands', async () => {
  let who = null;
  const run = async (flag, extra = {}) => {
    const output = new PassThrough();
    const input = new PassThrough();
    let said = '';
    output.on('data', (c) => { said += c.toString('utf8'); });
    await runHarnessDriver({
      argv: [flag],
      input,
      output,
      probe: () => ({ available: true }),
      onSpawn: () => {},
      onPrompt: () => {},
      login: ({ output: out }) => { who = 'user-1'; out.write('Open https://example.com/sign-in\n'); },
      status: () => ({ signed_in: who !== null, identity: who }),
      logout: () => { who = null; },
      ...extra,
    });
    return said.trim();
  };
  assert.deepEqual(JSON.parse(await run('--status')), { signed_in: false, identity: null });
  assert.match(await run('--login'), /^Open https:/);
  assert.deepEqual(JSON.parse(await run('--status')), { signed_in: true, identity: 'user-1' });
  assert.equal(await run('--logout'), '');
  assert.equal(who, null);
  await assert.rejects(run('--status', { status: undefined }), /no accounts/);
});

// A throwaway plugin folder: write(files) sets it up, check(manifest) validates it.
function pluginFolder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'rma-sdk-host-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (rel, content = '') => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), content);
  };
  const check = (manifest) => {
    write('openremote.json', JSON.stringify({ api: 1, name: 'memo', runtime: 'content', ...manifest }));
    return validatePluginDir(dir);
  };
  return { dir, write, check };
}

// A PNG signature and IHDR of the given size: all the host reads of a mark.
function pngHeader(width, height) {
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(buf);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

test('validator holds "requires" to the feature words the host knows', (t) => {
  const { check } = pluginFolder(t);
  for (const requires of [undefined, [], ['turn_hooks'], ['turn_hooks', 'harness_icon'], ['voice_models']]) {
    const res = check({ requires });
    assert.equal(res.ok, true, `${JSON.stringify(requires)}: ${JSON.stringify(res.errors)}`);
  }
  for (const requires of ['turn_hooks', 1, {}, null, [1], ['turn_hooks', null]]) {
    const res = check({ requires });
    assert.ok(res.errors.some((e) => e.includes("'requires'")), `${JSON.stringify(requires)}: ${JSON.stringify(res.errors)}`);
  }
  const newer = check({ requires: ['turn_hooks', 'time_travel'] });
  assert.equal(newer.ok, false);
  assert.ok(newer.errors.some((e) => e.includes('newer RMA') && e.includes("'time_travel'")), JSON.stringify(newer.errors));
});

test('validator suggests requires: ["turn_hooks"] for a plugin with hooks', (t) => {
  const { write, check } = pluginFolder(t);
  write('run');
  const manifest = { runtime: 'process', entry: 'run', contributes: { hooks: ['turn_end'] } };
  assert.ok(check(manifest).warnings.some((w) => w.includes('turn_hooks')));
  assert.equal(check({ ...manifest, requires: ['turn_hooks'] }).warnings.length, 0);
  const tools = { ...manifest, contributes: { hooks: ['turn_end', 'tool_end'] } };
  assert.ok(check({ ...tools, requires: ['turn_hooks'] }).warnings.some((w) => w.includes('tool_hooks')));
  assert.equal(check({ ...tools, requires: ['tool_hooks'] }).warnings.length, 0);
});

test('validator warns, and never refuses, on a harness icon the host would not show', (t) => {
  const { write, check } = pluginFolder(t);
  write('run');
  write('icon.svg', '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>');
  write('art/icon.png', pngHeader(64, 64));
  write('huge.svg', `<svg>${' '.repeat(128 * 1024)}</svg>`);
  write('wide.png', pngHeader(1025, 64));
  write('fake.png', '<svg/>');
  write('fake.svg', 'not an image');
  write('icon.gif', 'GIF89a');
  write('.hidden/icon.svg', '<svg/>');
  const harness = (icon) =>
    check({ runtime: 'process', harness: { api: 1, id: 'memo', name: 'Memo', driver: { default: 'run' }, icon } });

  for (const icon of [undefined, 'icon.svg', './art/icon.png']) {
    const res = harness(icon);
    assert.equal(res.ok, true, JSON.stringify(res.errors));
    assert.deepEqual(res.warnings, [], `${icon}`);
  }
  for (const icon of [
    7, 'missing.svg', '../icon.svg', '/icon.svg', 'C:/icon.svg', 'art\\icon.png', '.hidden/icon.svg',
    'huge.svg', 'wide.png', 'fake.png', 'fake.svg', 'icon.gif',
  ]) {
    const res = harness(icon);
    assert.equal(res.ok, true, `${icon}: ${JSON.stringify(res.errors)}`);
    assert.ok(res.warnings.some((w) => w.includes('harness.icon')), `${icon}: ${JSON.stringify(res.warnings)}`);
  }
});

test('validator holds a command entry to the object form the host reads', (t) => {
  const { write, check } = pluginFolder(t);
  write('run');
  const entry = (value) => check({ runtime: 'process', entry: value });
  const all = { command: 'run', windows: { command: 'run' }, macos: { command: 'run' }, linux: { command: 'run' } };
  assert.equal(entry(all).ok, true, JSON.stringify(entry(all).errors));

  const refused = (value, why) => {
    const res = entry(value);
    assert.ok(res.errors.some((e) => e.includes(why)), `${why}: ${JSON.stringify(res.errors)}`);
  };
  refused({ windows: { command: 'run' }, macos: { command: 'run' }, linux: { command: 'run' } }, "names no command");
  refused({ command: 'run', linux: 'run' }, "entry for linux names no command");
  refused({ command: 'run', macos: { args: [] } }, "entry for macos names no command");
  refused({ command: 'run', freebsd: { command: 'run' } }, "has 'freebsd'");
  refused({ command: 'run', args: [1] }, 'args');
});

test('validator checks requires on a marketplace entry', (t) => {
  const { dir, write } = pluginFolder(t);
  write('memo/openremote.json', JSON.stringify({ api: 1, name: 'memo', runtime: 'content', requires: ['turn_hooks'] }));
  const check = (openremote) => {
    write(
      'marketplace.json',
      JSON.stringify({ name: 'm', plugins: [{ name: 'memo', source: './memo', metadata: { openremote } }] }),
    );
    return validateMarketplaceFile(join(dir, 'marketplace.json'));
  };
  const mirrored = check({ requires: ['turn_hooks'] });
  assert.equal(mirrored.ok, true, JSON.stringify(mirrored.errors));
  assert.deepEqual(mirrored.warnings, []);
  assert.ok(check({}).warnings.some((w) => w.includes('turn_hooks') && w.includes('metadata.openremote.requires')));
  assert.ok(check({ requires: 'turn_hooks' }).errors.some((e) => e.includes("'requires'")));
  assert.ok(check({ requires: ['time_travel'] }).errors.some((e) => e.includes('newer RMA') && e.includes('time_travel')));
});

test('validator holds min_version and newer_plugins to their rules', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rma-sdk-min-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'memo'));
  mkdirSync(join(dir, '.claude-plugin'));
  const manifest = (min_version) =>
    writeFileSync(join(dir, 'memo', 'openremote.json'), JSON.stringify({ api: 1, name: 'memo', runtime: 'content', min_version }));
  const file = join(dir, '.claude-plugin', 'marketplace.json');
  const check = (list, openremote) => {
    const entry = { name: 'memo', source: './memo', metadata: { openremote } };
    writeFileSync(file, JSON.stringify({ name: 'test', plugins: [], [list]: [entry] }));
    return validateMarketplaceFile(file);
  };

  manifest('0.6.22');
  const good = check('newer_plugins', { min_version: '0.6.22' });
  assert.equal(good.ok, true, JSON.stringify(good.errors));
  assert.deepEqual(good.warnings.filter((w) => w.includes('min_version')), []);
  assert.ok(check('plugins', { min_version: '0.6.22' }).warnings.some((w) => w.includes("'newer_plugins'")));
  assert.ok(check('newer_plugins', { min_version: '0.7.0' }).warnings.some((w) => w.includes('mirror it')));
  assert.ok(check('newer_plugins', {}).errors.some((e) => e.includes('min_version')));
  for (const bad of ['0.6', 'v0.6.22', '0.6.22-nightly.1', 6, null]) {
    manifest(bad);
    assert.ok(validatePluginDir(join(dir, 'memo')).errors.some((e) => e.includes("'min_version'")), String(bad));
  }
});

test('schemas describe requires and the harness icon', () => {
  const load = (name) => JSON.parse(readFileSync(join(ROOT, 'schemas', name), 'utf8'));
  const manifest = load('openremote.schema.json');
  assert.equal(manifest.properties.requires.items.type, 'string');
  assert.ok(manifest.properties.harness.properties.icon);
  assert.equal(manifest.$defs.platformCommand.type, 'object');
  const entry = load('marketplace.schema.json').properties.plugins.items.properties;
  assert.equal(entry.metadata.properties.openremote.properties.requires.items.type, 'string');
});

test('every build script remaps local paths and builds into the per-platform folders', (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'rma-sdk-build-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const scripts = ['03-process-workspace-inspector', '04-wasm-json-tools', '05-harness-minimal', '11-process-turn-memory']
    .map((ex) => join(ROOT, 'examples', ex, 'build.sh'));
  for (const template of ['process-tools', 'process-fullstack', 'process-hooks', 'wasm-tools', 'harness']) {
    scripts.push(join(scaffoldProject(template, `demo-${template}`, tmp).outDir, 'build.sh'));
  }
  for (const script of scripts) {
    const text = readFileSync(script, 'utf8');
    for (const need of ['--remap-path-prefix', 'CARGO_HOME', 'RUSTUP_HOME', 'cargo metadata']) {
      assert.ok(text.includes(need), `${script} lacks ${need}`);
    }
    if (!script.includes('wasm')) {
      for (const need of ['bin/windows-x64', 'bin/linux-x64', 'bin/macos', 'lipo']) {
        assert.ok(text.includes(need), `${script} lacks ${need}`);
      }
    }
  }
});

test('manifests with programs name the per-platform layout', (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'rma-sdk-layout-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const dirs = ['03-process-workspace-inspector', '05-harness-minimal', '11-process-turn-memory']
    .map((ex) => join(ROOT, 'examples', ex));
  for (const template of ['process-tools', 'process-hooks', 'harness']) {
    dirs.push(scaffoldProject(template, `demo-${template}`, tmp).outDir);
  }
  for (const dir of dirs) {
    const m = JSON.parse(readFileSync(join(dir, 'openremote.json'), 'utf8'));
    const paths = m.harness
      ? m.harness.driver
      : { default: m.entry.command, windows: m.entry.windows?.command, macos: m.entry.macos?.command, linux: m.entry.linux?.command };
    const name = paths.default.slice('bin/'.length);
    assert.equal(paths.default, `bin/${name}`, dir);
    assert.equal(paths.windows, `bin/windows-x64/${name}.exe`, dir);
    assert.equal(paths.linux, `bin/linux-x64/${name}`, dir);
    assert.equal(paths.macos, `bin/macos/${name}`, dir);
  }
});

test('committed binaries carry no path from the computer that built them', () => {
  const files = [
    '03-process-workspace-inspector/bin/windows-x64/workspace-inspector.exe',
    '04-wasm-json-tools/tool.wasm',
    '05-harness-minimal/bin/windows-x64/minimal-harness-driver.exe',
    '11-process-turn-memory/bin/windows-x64/turn-memory.exe',
  ];
  for (const file of files) {
    const text = readFileSync(join(ROOT, 'examples', file)).toString('latin1');
    const found = text.match(/(?<![A-Za-z])[A-Za-z]:[\\/](?:Users|rust-target)[\\/]|\/home\/[a-z]|\/Users\/[A-Za-z]/);
    assert.equal(found, null, `${file}: ${found && text.slice(found.index, found.index + 80)}`);
  }
});

test('validator refuses a harness driver the host cannot read', (t) => {
  const { write, check } = pluginFolder(t);
  write('run');
  const harness = (driver) => check({ runtime: 'process', harness: { api: 1, id: 'memo', name: 'Memo', driver } });
  assert.equal(harness({ default: 'run' }).ok, true);
  for (const driver of ['run', ['run'], null, { default: 'run', linux: { command: 'run' } }]) {
    const res = harness(driver);
    assert.ok(res.errors.some((e) => e.includes('harness.driver must be an object')), `${JSON.stringify(driver)}: ${JSON.stringify(res.errors)}`);
  }
  const schema = JSON.parse(readFileSync(join(ROOT, 'schemas', 'openremote.schema.json'), 'utf8'));
  assert.equal(schema.properties.harness.properties.driver.type, 'object');
});

test('validator checks how a harness runs on accounts as the host does', (t) => {
  const { write, check } = pluginFolder(t);
  write('run');
  const block = { home_env: 'MEMO_HOME', login: ['login'], status: ['status'], logout: ['logout'], sign_in: 'page' };
  const accounts = (extra) =>
    check({
      runtime: 'process',
      harness: { api: 1, id: 'memo', name: 'Memo', driver: { default: 'run' }, accounts: { ...block, ...extra } },
    });
  for (const extra of [{}, { remove_env: ['MEMO_KEY', '_x1'], sign_in: 'paste', identity: false }]) {
    assert.deepEqual(accounts(extra).errors, []);
  }
  for (const [extra, said] of [
    [{ home_env: undefined }, 'home_env needs plain variable names'],
    [{ home_env: '1MEMO' }, 'home_env needs plain variable names'],
    [{ home_env: 'MEMO-HOME' }, 'home_env needs plain variable names'],
    [{ remove_env: ['MEMO=1'] }, 'remove_env needs plain variable names'],
    [{ remove_env: 'MEMO_KEY' }, 'must be a list'],
    [{ home_env: 'Path' }, 'reserved'],
    [{ home_env: 'HOME' }, 'reserved'],
    [{ remove_env: ['rma_data'] }, 'reserved'],
    [{ remove_env: ['OPENREMOTE_TOKEN'] }, 'reserved'],
    [{ remove_env: ['memo_home'] }, 'both sets and removes'],
    [{ login: [] }, 'accounts.login'],
    [{ status: 'status' }, 'accounts.status'],
    [{ logout: [' '] }, 'accounts.logout'],
    [{ logout: undefined }, 'accounts.logout'],
    [{ sign_in: 'window' }, 'sign_in must be'],
    [{ identity: 'yes' }, 'identity must be'],
    [{ env: {} }, "unknown key 'env'"],
  ]) {
    const { ok, errors } = accounts(extra);
    assert.ok(!ok && errors.some((e) => e.includes(said)), `${JSON.stringify(extra)}: ${JSON.stringify(errors)}`);
  }
  const schema = JSON.parse(readFileSync(join(ROOT, 'schemas', 'openremote.schema.json'), 'utf8'));
  const described = schema.properties.harness.properties.accounts;
  assert.deepEqual([...described.required].sort(), Object.keys(block).sort());
  assert.ok(schema.$defs.accountVariable && schema.$defs.driverCommand);
});

// A cargo config file can move the target folder, and only cargo knows where.
test('build scripts take programs from where cargo says it builds', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'rma-sdk-target-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stubs = {
    uname: 'if [ "$1" = -m ]; then echo x86_64; else echo Linux; fi',
    cargo: `case "$1" in
  metadata) printf '{"target_directory":"%s"}' "$PWD/moved target" ;;
  build)
    case "$*" in
      *wasm32*) out="moved target/wasm32-unknown-unknown/release"; name=demo_wasm_tools.wasm ;;
      *) out="moved target/release"; name=demo-harness-driver ;;
    esac
    mkdir -p "$out"
    echo "$CARGO_ENCODED_RUSTFLAGS" >"$out/$name" ;;
esac`,
  };
  for (const [name, body] of Object.entries(stubs)) {
    writeFileSync(join(tmp, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  }
  for (const [template, built] of [['harness', 'bin/linux-x64/demo-harness-driver'], ['wasm-tools', 'tool.wasm']]) {
    const { outDir } = scaffoldProject(template, `demo-${template}`, tmp);
    const run = spawnSync('sh', ['-c', 'PATH="$(cd .. && pwd):$PATH" bash build.sh'], {
      cwd: outDir,
      encoding: 'utf8',
      env: { ...process.env, CARGO_TARGET_DIR: '' },
    });
    if (run.error?.code === 'ENOENT') return t.skip('no sh on this computer');
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(readFileSync(join(outDir, built), 'utf8'), /moved target=\/target/);
  }
});

test('validator keeps voice powers to js and process plugins', (t) => {
  const { check, write } = pluginFolder(t);
  write('main.js', '// ok');
  const powers = ['speech_to_text', 'text_to_speech'];
  const js = check({ runtime: 'js', entry: 'main.js', powers });
  assert.equal(js.ok, true, JSON.stringify(js.errors));
  const content = check({ runtime: 'content', powers });
  assert.equal(content.errors.filter((e) => e.includes('js and process')).length, 2, JSON.stringify(content.errors));
});

test('validator reserves the name of every built-in App', (t) => {
  const { check } = pluginFolder(t);
  for (const name of ['claude', 'codex', 'grok', 'pi', 'opencode', 'agy', 'kilo', 'muse', 'freehand', 'stage']) {
    assert.ok(check({ name }).errors.some((e) => e.includes('reserved')), name);
  }
});
