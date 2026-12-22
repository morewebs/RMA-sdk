import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';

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

    for (const hooks of [['turn_start'], ['turn_end', 'turn_start'], []]) {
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
