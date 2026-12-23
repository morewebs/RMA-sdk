import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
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
    '12-process-setup',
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

    for (const hooks of [['turn_start'], ['turn_end', 'turn_start'], ['session_start', 'tool_start', 'tool_end'], []]) {
      const res = check(process_(hooks));
      assert.equal(res.ok, true, JSON.stringify(res.errors));
    }
    assert.equal(check({ runtime: 'process', contributes: { hooks: [] } }).ok, true);
    assert.equal(check({ runtime: 'js', entry: 'main.js', contributes: { hooks: [] } }).ok, true);

    refused({ runtime: 'process', contributes: { hooks: ['turn_end'] } }, "requires 'entry'");
    const js = check({ runtime: 'js', entry: 'main.js', contributes: { hooks: ['turn_end'] } });
    assert.equal(js.ok, true, JSON.stringify(js.errors));
    assert.ok(js.warnings.some((w) => w.includes('js_hooks')));
    refused({ runtime: 'js', contributes: { hooks: ['turn_end'] } }, "requires 'entry'");
    refused({ runtime: 'wasm', contributes: { hooks: ['turn_end'] } }, "requires 'entry'");
    refused({ runtime: 'content', contributes: { hooks: ['turn_end'] } }, 'a content plugin');
    assert.equal(check(process_(['turn_end', 'turn_steer', 'chat_deleted', 'chat_rewound'])).ok, true);
    refused(process_(['turn_steer', 'chat_deleted']), 'name one of them too');
    refused(process_(['turn_middle']), "names 'turn_middle'");
    refused(process_(['turn_end', 'turn_end']), "two hooks are named 'turn_end'");
    refused(process_('turn_end'), 'must be a list');
    refused(process_(null), 'must be a list');
    refused(process_([1]), 'must be a list');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('turn memory example saves once, recalls, and forgets undone turns and deleted chats', async () => {
  const dir = join(ROOT, 'examples', '11-process-turn-memory');
  const res = await smokeProcessPlugin(dir, {
    turnStart: 'where is the kettle', turnEnd: 'In the pantry.', chatRewound: 1, chatDeleted: true,
  });
  assert.deepEqual(res.initReply.result.accepts, ['shutdown', 'redelivery']);
  for (const reply of ['turnStartReply', 'turnEndReply', 'chatRewoundReply', 'chatDeletedReply', 'shutdownReply']) {
    assert.deepEqual(res[reply].result, {}, reply);
  }
  await assert.rejects(smokeProcessPlugin(dir, { turnStart: 'hi', kind: 'steer' }), /does not declare/);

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
    const save = (turn, at, assistant, attempt = 1) => run('chat/turn_end', {
      chat, turn, outcome: 'completed', origin: null, user: 'where is the kettle', assistant,
      event: { id: `e${at}`, at, attempt },
    });
    const ask = async (more = {}) => {
      const answer = await run('chat/turn_start', { chat, turn: 9, text: 'kettle again', origin: null, ...more });
      return answer.context?.match(/The reply: .*/g).map((line) => line.slice('The reply: '.length)) ?? [];
    };
    await save(1, 100, 'In the pantry.');
    await save(1, 100, 'In the pantry.', 2);
    await save(2, 200, 'On the roof.');
    assert.deepEqual(await ask(), ['On the roof.', 'In the pantry.']);
    assert.deepEqual(await ask({ chat: { ...chat, workspace: '/other' } }), []);
    assert.deepEqual(await ask({ can_add_context: false }), []);

    const rewound = { chat, from_turn: 2, event: { id: 'r', at: 300, attempt: 1 } };
    assert.deepEqual(await run('chat/rewound', rewound), {});
    assert.deepEqual(await ask(), ['In the pantry.']);
    // The next turn takes the undone one's number, and a repeat leaves it be.
    await save(2, 400, 'On the stove.');
    await run('chat/rewound', rewound);
    assert.deepEqual(await ask(), ['On the stove.', 'In the pantry.']);

    const deleted = (id) => run('chat/deleted', {
      chat: { ...chat, id }, deleted_at: 500, event: { id: 'd', at: 500, attempt: 1 },
    });
    await deleted('c2');
    assert.equal((await ask()).length, 2);
    assert.deepEqual(await deleted('c1'), {});
    assert.deepEqual(await ask(), []);
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
});

test('setup example tells its status, builds on an action and stops when told', { timeout: 30000 }, async (t) => {
  const dir = join(ROOT, 'examples', '12-process-setup');
  const { dir: folder, write } = pluginFolder(t);
  write('notes/kettle.txt');
  write('plan.md');
  const settings = { where: 'other', folder };
  const res = await smokeProcessPlugin(dir, { action: 'build', settings });
  assert.equal(res.statuses[0].state, 'needs_setup');
  assert.deepEqual(res.statuses[0].actions, ['build']);
  assert.deepEqual(res.actionReply.result, {});
  assert.deepEqual(res.shutdownReply.result, {});
  await assert.rejects(smokeProcessPlugin(dir, { action: 'install' }), /does not declare the action/);
  await assert.rejects(
    smokeProcessPlugin(dir, { action: 'build', settings: { where: 'other', folder: join(folder, 'gone') } }),
    /There is no folder/,
  );

  const data = mkdtempSync(join(tmpdir(), 'rma-sdk-index-'));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const manifest = JSON.parse(readFileSync(join(dir, 'openremote.json'), 'utf8'));
  const child = spawn(join(dir, resolveProcessEntry(dir, manifest).command), [], { stdio: ['pipe', 'pipe', 'inherit'] });
  const send = (id, method, params) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  send(1, 'initialize', {
    protocol: 1,
    openremote: '0.0.0',
    plugin: { id: 'file-index@local', name: 'file-index', root: dir, data, scope: 'machine' },
    settings,
    platform: 'linux',
  });
  const seen = [];
  for await (const line of createInterface({ input: child.stdout })) {
    const msg = JSON.parse(line);
    if (msg.method === 'status') seen.push(msg.params.state);
    if (msg.id === 1) send(2, 'action/run', { id: 'build' });
    if (msg.params?.state === 'ready') send(3, 'tools/call', { name: 'find_file', arguments: { text: 'KETTLE' }, chat: { id: 'c1' } });
    if (msg.id === 3) {
      assert.equal(msg.result.content[0].text, join(folder, 'notes', 'kettle.txt'));
      send(4, 'action/run', { id: 'delete_index' });
    }
    if (msg.id === 4) {
      assert.deepEqual(msg.result, { message: 'The index is deleted.' });
      child.stdin.end();
    }
  }
  assert.deepEqual([...new Set(seen)], ['needs_setup', 'working', 'ready']);
  assert.equal(seen.at(-1), 'needs_setup');
});

test('Node process plugin helper answers chat events, actions and shutdown', async () => {
  const run = async (options, requests) => {
    const input = new PassThrough();
    const output = new PassThrough();
    let buf = '';
    output.on('data', (c) => { buf += c.toString('utf8'); });
    const { done } = startProcessPlugin({ input, output, ...options });
    requests.forEach(([method, params], i) => {
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id: i + 1, method, params })}\n`);
    });
    input.end();
    await done;
    const lines = buf.trim().split('\n').map((l) => JSON.parse(l));
    return {
      replies: lines.filter((l) => l.id).sort((a, b) => a.id - b.id),
      statuses: lines.filter((l) => l.method === 'status').map((l) => l.params),
    };
  };
  const event = { id: 'e1', at: 1, attempt: 1 };
  const requests = [
    ['initialize', { protocol: 1, settings: {} }],
    ['chat/deleted', { chat: { id: 'c1' }, deleted_at: 1, event }],
    ['chat/rewound', { chat: { id: 'c1' }, from_turn: 2, event }],
    ['plugin/shutdown', { reason: 'exit', grace_ms: 5000, delete_data: false }],
    ['action/run', { id: 'install' }],
  ];

  const plain = await run({}, requests);
  assert.deepEqual(plain.replies[0].result, { protocol: 1, accepts: ['shutdown'] });
  for (const reply of plain.replies.slice(1, 4)) assert.deepEqual(reply.result, {});
  assert.equal(plain.replies[4].error.code, -32601);

  const told = [];
  const full = await run({
    acceptsRedelivery: true,
    onChatDeleted: () => { throw new Error('not yet'); },
    onChatRewound: ({ from_turn }) => { told.push(from_turn); },
    onShutdown: ({ reason }) => { told.push(reason); },
    actions: {
      install: (ctx) => {
        ctx.status({ state: 'working', title: 'Installing' });
        return 'Started.';
      },
    },
  }, requests);
  assert.deepEqual(full.replies[0].result.accepts, ['shutdown', 'redelivery']);
  assert.equal(full.replies[1].error.message, 'not yet');
  assert.deepEqual(full.replies[4].result, { message: 'Started.' });
  assert.deepEqual(full.statuses, [{ state: 'working', title: 'Installing' }]);
  assert.deepEqual(told, [2, 'exit']);
});

test('Node process plugin helper runs an action while a tool runs', { timeout: 5000 }, async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let buf = '';
  output.on('data', (c) => { buf += c.toString('utf8'); });
  let release;
  const slow = new Promise((r) => { release = r; });
  const { done } = startProcessPlugin({
    input,
    output,
    tools: { install: () => slow },
    actions: { cancel: () => { release('stopped'); } },
  });
  const send = (id, method, params) => input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  send(1, 'tools/call', { name: 'install' });
  send(2, 'action/run', { id: 'cancel' });
  input.end();
  await done;
  const replies = buf.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(replies.find((r) => r.id === 1).result.content[0].text, 'stopped');
  assert.deepEqual(replies.find((r) => r.id === 2).result, {});
});

test('process smoke sends each kind of input as RMA does', async (t) => {
  const { write, dir } = pluginFolder(t);
  const node = nodeInside(dir);
  write('openremote.json', JSON.stringify({
    api: 1,
    name: 'memo',
    runtime: 'process',
    entry: { command: node, args: ['plugin.mjs'] },
    contributes: {
      hooks: ['turn_start', 'turn_end', 'turn_command', 'turn_steer', 'turn_answer'],
      settings: [{ key: 'tone', type: 'string', label: 'Tone', default: 'dry' }],
    },
  }));
  const helper = pathToFileURL(join(ROOT, 'packages', 'plugin-process-node', 'index.mjs')).href;
  write('plugin.mjs', `import { startProcessPlugin } from ${JSON.stringify(helper)};
startProcessPlugin({
  acceptsRedelivery: true,
  onTurnStart: (turn, ctx) => JSON.stringify({ ...turn, tone: ctx.settings.tone }),
  onTurnEnd: (turn, ctx) => ctx.log('info', JSON.stringify(turn)),
});`);
  const run = async (kind, turnStart) => {
    const res = await smokeProcessPlugin(dir, { kind, turnStart, turnEnd: 'Done.' });
    return {
      start: JSON.parse(res.turnStartReply.result.context),
      ends: res.logs.map((l) => JSON.parse(l.message)),
    };
  };
  const command = await run('command', '/review the diff');
  assert.equal(command.start.tone, 'dry');
  assert.deepEqual(command.start.command, { name: 'review', args: 'the diff' });
  assert.deepEqual(command.ends.map((e) => e.event.attempt), [1, 2]);
  assert.equal(command.ends[0].event.id, command.ends[1].event.id);
  assert.equal(command.ends[0].kind, 'command');

  const answer = await run('answer', 'Postgres');
  assert.deepEqual(answer.start.question.items[0].answers, ['Postgres']);
  assert.equal(answer.ends[0].kind, 'message');
  assert.deepEqual(answer.ends[0].parts.map((p) => [p.kind, p.text]), [
    ['message', 'Start the smoke turn'], ['answer', 'Postgres'],
  ]);
  assert.ok(!answer.ends[0].user.includes('Postgres'));

  const steer = await run('steer', 'use port 5433');
  assert.equal(steer.start.kind, 'steer');
  assert.match(steer.ends[0].user, /use port 5433/);
});

test('process smoke refuses a status RMA would not show', async (t) => {
  const { write, dir } = pluginFolder(t);
  const node = nodeInside(dir);
  write('openremote.json', JSON.stringify({
    api: 1, name: 'memo', runtime: 'process', entry: { command: node, args: ['plugin.mjs'] }, contributes: { start: 'boot' },
  }));
  const helper = pathToFileURL(join(ROOT, 'packages', 'plugin-process-node', 'index.mjs')).href;
  const status = (value) => {
    write('plugin.mjs', `import { startProcessPlugin } from ${JSON.stringify(helper)};
startProcessPlugin({ onInitialize: (params, ctx) => ctx.status(${JSON.stringify(value)}) });`);
    return smokeProcessPlugin(dir);
  };
  const long = await status({ state: 'ready', title: 'x'.repeat(81) });
  assert.deepEqual(long.warnings.map((w) => w.split(' ')[1]), ['title']);
  await assert.rejects(status({ state: 'fine', title: 'Ready' }), /'state' must be/);
  await assert.rejects(status({ state: 'ready' }), /needs a 'title'/);
  await assert.rejects(status({ state: 'working', title: 'W', progress: 40 }), /0 to 1/);
  await assert.rejects(status({ state: 'ready', title: 'R', link: { url: 'http://a.example' } }), /https/);
  await assert.rejects(status({ state: 'ready', title: 'R', actions: ['go'] }), /names the action 'go'/);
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
  const node = nodeInside(dir);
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
      if (['js-composer', 'js-view', 'process-tools', 'process-fullstack', 'process-hooks', 'process-setup', 'wasm-tools', 'harness', 'content'].includes(template)) {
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

// Node as a plugin's entry, by a path relative to its folder.
function nodeInside(dir) {
  const node = relative(dir, process.execPath);
  if (!isAbsolute(node)) return node;
  // No relative path leads to another drive on Windows, so bring Node here.
  copyFileSync(process.execPath, join(dir, basename(process.execPath)));
  return basename(process.execPath);
}

// A wasm module that exports `memory` and one empty function under each name.
function wasmModule(...names) {
  const exported = [['memory', 2], ...names.map((name) => [name, 0])]
    .flatMap(([name, kind]) => [name.length, ...Buffer.from(name), kind, 0]);
  return Buffer.from([
    0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    1, 4, 1, 0x60, 0, 0,
    3, 2, 1, 0,
    5, 3, 1, 0, 1,
    7, exported.length + 1, names.length + 1, ...exported,
    10, 4, 1, 2, 0, 0x0b,
  ]);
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
  for (const requires of [undefined, [], ['turn_hooks'], ['turn_hooks', 'harness_icon']]) {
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
  // Tool hooks bring turn hooks and nothing else.
  for (const [contributes, word] of [
    [{ hooks: ['chat_deleted'] }, 'chat_deleted'],
    [{ hooks: ['chat_rewound'] }, 'chat_deleted'],
    [{ hooks: ['turn_end', 'turn_steer'] }, 'turn_kinds'],
    [{ start: 'boot' }, 'plugin_setup'],
    [{ actions: [{ id: 'go', label: 'Go' }] }, 'plugin_setup'],
  ]) {
    const { warnings } = check({ ...manifest, contributes, requires: ['tool_hooks'] });
    assert.ok(warnings.length === 1 && warnings[0].includes(`"${word}"`), `${word}: ${JSON.stringify(warnings)}`);
    assert.equal(check({ ...manifest, contributes, requires: ['tool_hooks', word] }).warnings.length, 0);
  }
});

test('validator holds start, actions, show_when and terminal_chats to the daemon rules', (t) => {
  const { write, check } = pluginFolder(t);
  write('run');
  write('main.js');
  const process_ = (contributes, more) => check({ runtime: 'process', entry: 'run', contributes, ...more });
  const refused = (res, why) => assert.ok(res.errors.some((e) => e.includes(why)), `${why}: ${JSON.stringify(res.errors)}`);
  const server = { key: 'server', type: 'enum', label: 'Server', options: ['local', { value: 'cloud', label: 'Cloud' }] };
  const url = { key: 'url', type: 'string', label: 'Address' };
  const go = { id: 'go', label: 'Go' };

  const whole = process_(
    {
      start: 'boot',
      hooks: ['turn_end'],
      actions: [
        { ...go, show_when: { key: 'server', in: ['local'] } },
        { id: 'wipe', label: 'Wipe', help: 'All of it.', confirm: 'Sure?', danger: true },
      ],
      settings: [server, { ...url, required: true, show_when: { key: 'server', in: ['cloud'] } }],
    },
    { requires: ['turn_hooks', 'plugin_setup'], terminal_chats: true },
  );
  assert.deepEqual([whole.errors, whole.warnings], [[], []]);

  refused(check({ runtime: 'process', contributes: { start: 'boot' } }), "requires 'entry'");
  refused(check({ runtime: 'process', contributes: { actions: [go] } }), "requires 'entry'");
  for (const start of ['login', true, null]) refused(process_({ start }), 'one word');
  refused(check({ runtime: 'js', entry: 'main.js', contributes: { start: 'boot' } }), 'only a process plugin');
  refused(check({ runtime: 'js', entry: 'main.js', contributes: { actions: [go] } }), 'only a process plugin');
  refused(process_({ actions: {} }), 'must be a list');
  refused(process_({ actions: [{ ...go, id: 'a-b' }] }), 'underscores');
  refused(process_({ actions: [{ ...go, label: ' ' }] }), 'label');
  refused(process_({ actions: [go, go] }), 'Duplicate action');
  refused(process_({ actions: [{ ...go, confirm: 'x'.repeat(301) }] }), '300 chars');
  refused(process_({ actions: Array.from({ length: 9 }, (_, i) => ({ ...go, id: `a${i}` })) }), 'at most 8');

  const shown = (show_when, on = server) => process_({ settings: [on, url, { key: 'k', type: 'string', label: 'K', show_when }] });
  refused(shown({ key: 'server' }), 'show_when must be');
  refused(shown({ key: 'url', in: ['x'] }), 'enum or boolean');
  refused(shown({ key: 'nope', in: ['x'] }), 'enum or boolean');
  refused(shown({ key: 'server', in: [] }), 'lists no value');
  refused(shown({ key: 'server', in: ['moon'] }), 'not one of its options');
  const chained = { key: 'on', type: 'boolean', label: 'On', show_when: { key: 'on', in: [true] } };
  refused(shown({ key: 'on', in: [true] }, chained), 'of its own');
  refused(process_({ actions: [{ ...go, show_when: { key: 'server', in: ['local'] } }] }), 'enum or boolean');

  refused(process_({ hooks: ['turn_end'] }, { terminal_chats: 'yes' }), 'true or false');
  refused(process_({}, { terminal_chats: true }), 'has neither');
});

test('validator holds hosts to plain addresses an older RMA cannot ignore', (t) => {
  const { write, check } = pluginFolder(t);
  write('main.js');
  const js = (hosts, more) => check({ runtime: 'js', entry: 'main.js', hosts, requires: ['network_hosts'], ...more });
  for (const hosts of [
    [],
    ['https://api.example.com/v1', 'http://localhost:8888', 'http://127.0.0.1:80', 'http://[::1]:8080', 'https://1.1.1.1'],
    ['https://[2606:4700:4700::1111]/'],
  ]) {
    assert.deepEqual(js(hosts).errors, [], JSON.stringify(hosts));
  }
  for (const [hosts, why] of [
    ['https://a.example', 'a list of addresses'],
    [null, 'a list of addresses'],
    [[1], 'a list of addresses'],
    [['https://*.example.com'], 'no wildcard'],
    [['https://me:pw@a.example'], 'plain http'],
    [['https://a.example/?q=1'], 'plain http'],
    [['ftp://a.example'], 'plain http'],
    [['a.example'], 'plain http'],
    [['http://localhost'], 'name its port'],
    [['http://app.localhost:80'], 'written localhost'],
    [['http://127.1:80'], 'in full'],
    [['https://A.example'], 'in full'],
    [['http://192.168.1.4:8888'], 'private network'],
    [['http://169.254.169.254'], 'private network'],
    [['http://[fd00::1]'], 'private network'],
    [['http://[::ffff:a00:1]'], 'private network'],
    [['http://[64:ff9b::a00:1]'], 'private network'],
    [['https://a.example/v1/../admin'], '..'],
    [['https://a.example/%2E%2E/admin'], '..'],
    [['https://a.example', 'https://a.example'], 'twice'],
    [Array.from({ length: 17 }, (_, i) => `https://a${i}.example`), 'at most 16'],
  ]) {
    const { errors } = js(hosts);
    assert.ok(errors.some((e) => e.includes(why)), `${JSON.stringify(hosts)}: ${JSON.stringify(errors)}`);
  }
  assert.ok(js(['https://a.example'], { requires: undefined }).errors.some((e) => e.includes('network_hosts')));
  assert.ok(check({ hosts: [], requires: ['network_hosts'] }).errors.some((e) => e.includes('no other plugin')));
});

test('validator looks for the exports a wasm module answers with', (t) => {
  const { write, check } = pluginFolder(t);
  const tools = [{ name: 'go', description: 'Go.' }];
  const wasm = (names, contributes) => {
    write('tool.wasm', wasmModule(...names));
    return check({ runtime: 'wasm', entry: 'tool.wasm', requires: ['turn_hooks', 'wasm_hooks'], contributes });
  };
  assert.deepEqual(wasm(['or_alloc', 'or_hook'], { hooks: ['turn_end'] }).errors, []);
  assert.deepEqual(wasm(['or_alloc', 'or_call', 'or_hook'], { tools, hooks: ['turn_end'] }).errors, []);
  assert.deepEqual(wasm(['or_alloc', 'or_call'], {}).errors, []);
  for (const [names, contributes, missing] of [
    [['or_alloc', 'or_call'], { hooks: ['turn_end'] }, 'or_hook'],
    [['or_alloc', 'or_hook'], { tools, hooks: ['turn_end'] }, 'or_call'],
    [['or_alloc'], {}, 'or_call'],
    [['or_call'], { tools }, 'or_alloc'],
  ]) {
    const { errors } = wasm(names, contributes);
    assert.ok(errors.some((e) => e.endsWith(`does not export ${missing}`)), JSON.stringify(errors));
  }
  write('tool.wasm', 'not a module');
  assert.ok(check({ runtime: 'wasm', entry: 'tool.wasm' }).errors.some((e) => e.includes('does not compile')));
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
  const scripts = ['03-process-workspace-inspector', '04-wasm-json-tools', '05-harness-minimal', '11-process-turn-memory', '12-process-setup']
    .map((ex) => join(ROOT, 'examples', ex, 'build.sh'));
  for (const template of ['process-tools', 'process-fullstack', 'process-hooks', 'process-setup','wasm-tools', 'harness']) {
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
  const dirs = ['03-process-workspace-inspector', '05-harness-minimal', '11-process-turn-memory', '12-process-setup']
    .map((ex) => join(ROOT, 'examples', ex));
  for (const template of ['process-tools', 'process-hooks', 'process-setup', 'harness']) {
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
    '12-process-setup/bin/windows-x64/file-index.exe',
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
