/**
 * Zero-dependency Node.js protocol helpers for RMA Process plugins (JSON-RPC 2.0
 * over newline-delimited stdio) and Harness plugin drivers (NDJSON session wire).
 *
 * Packaging note: RMA refuses bare `node` on PATH as a plugin `entry` or
 * `harness.driver`. When distributing a Node-authored plugin, package it with
 * Node SEA (`node --experimental-sea-config`), a self-contained binary bundler,
 * or a small compiled launcher inside the plugin folder.
 */

import { createInterface } from 'node:readline';

export function textResult(text, isError = false) {
  return {
    content: [{ type: 'text', text: String(text ?? '') }],
    isError: Boolean(isError),
  };
}

export function jsonResult(value, isError = false) {
  return textResult(JSON.stringify(value, null, 2), isError);
}

export function startProcessPlugin(options = {}) {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const tools = options.tools ?? {};
  const uiRequests = options.uiRequests ?? {};
  const actions = options.actions ?? {};

  let initParams = null;
  let currentSettings = {};
  let nextHostReqId = 1;
  const pendingHost = new Map();
  const calls = new Map();

  function writeLine(obj) {
    output.write(`${JSON.stringify(obj)}\n`);
  }

  function callHost(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = `plugin-${nextHostReqId++}`;
      pendingHost.set(id, { resolve, reject });
      writeLine({ jsonrpc: '2.0', id, method, params });
    });
  }

  const context = {
    get init() {
      return initParams;
    },
    get settings() {
      return currentSettings;
    },
    log(level, message) {
      writeLine({
        jsonrpc: '2.0',
        method: 'log',
        params: { level: String(level || 'info'), message: String(message ?? '') },
      });
    },
    status(status) {
      writeLine({ jsonrpc: '2.0', method: 'status', params: status });
    },
    callHost,
    chats: {
      list: () => callHost('chats/list', {}),
      read: (chat) => callHost('chats/read', { chat }),
      start: (params) => callHost('chats/start', params),
      prompt: (chat, text) => callHost('chats/prompt', { chat, text }),
      stop: (chat) => callHost('chats/stop', { chat }),
    },
  };

  async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return;

    // Reply from RMA to a plugin-initiated request (`chats/*`).
    if (msg.id !== undefined && msg.method === undefined) {
      const waiter = pendingHost.get(msg.id);
      if (!waiter) return;
      pendingHost.delete(msg.id);
      if (msg.error) {
        const err = new Error(msg.error.message || 'RMA host request failed');
        err.code = msg.error.code;
        waiter.reject(err);
      } else {
        waiter.resolve(msg.result);
      }
      return;
    }

    const { id, method, params = {} } = msg;

    if (method === 'settings/changed') {
      currentSettings = { ...(params.settings ?? {}) };
      if (options.onSettingsChanged) {
        await options.onSettingsChanged(currentSettings, context);
      }
      return;
    }

    if (id === undefined) return;

    try {
      if (method === 'initialize') {
        initParams = params;
        currentSettings = { ...(params.settings ?? {}) };
        if (options.onInitialize) {
          await options.onInitialize(params, context);
        }
        const accepts = ['shutdown', ...(options.acceptsRedelivery ? ['redelivery'] : [])];
        writeLine({ jsonrpc: '2.0', id, result: { protocol: 1, accepts } });
        return;
      }

      if (method === 'plugin/shutdown') {
        await options.onShutdown?.(params, context);
        writeLine({ jsonrpc: '2.0', id, result: {} });
        return;
      }

      if (method === 'action/run') {
        const name = String(params.id ?? '');
        const handler = Object.hasOwn(actions, name) ? actions[name] : null;
        if (!handler) {
          writeLine({
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Unknown action: ${name}` },
          });
          return;
        }
        const out = await handler(context);
        const message = typeof out === 'string' ? out : out?.message;
        writeLine({ jsonrpc: '2.0', id, result: message ? { message } : {} });
        return;
      }

      if (method === 'tools/call') {
        const { signal } = calls.get(id);
        // Cancelled while it waited behind another call: nobody wants it run.
        if (signal.aborted) return;
        const name = String(params.name ?? '');
        const handler = tools[name];
        if (!handler) {
          writeLine({
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Unknown tool: ${name}` },
          });
          return;
        }
        const out = await handler(params.arguments ?? {}, params, context, signal);
        const result = typeof out === 'string' ? textResult(out) : out;
        writeLine({ jsonrpc: '2.0', id, result });
        return;
      }

      if (method === 'ui/request') {
        const name = String(params.name ?? '');
        const handler = uiRequests[name];
        if (!handler) {
          writeLine({
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Unknown ui/request: ${name}` },
          });
          return;
        }
        const result = await handler(params.params ?? {}, context);
        writeLine({ jsonrpc: '2.0', id, result: result ?? null });
        return;
      }

      if (method === 'chat/turn_start' || method === 'chat/session_start') {
        const handler = method === 'chat/turn_start' ? options.onTurnStart : options.onSessionStart;
        const out = await handler?.(params, context);
        const added = typeof out === 'string' ? out : out?.context;
        writeLine({ jsonrpc: '2.0', id, result: added ? { context: added } : {} });
        return;
      }

      if (method === 'chat/tool_start' || method === 'chat/tool_end') {
        const handler = method === 'chat/tool_start' ? options.onToolStart : options.onToolEnd;
        writeLine({ jsonrpc: '2.0', id, result: (await handler?.(params, context)) ?? {} });
        return;
      }

      // An error, a handler's throw included, is what has RMA send these again.
      if (method === 'chat/turn_end' || method === 'chat/deleted' || method === 'chat/rewound') {
        const handler = {
          'chat/turn_end': options.onTurnEnd,
          'chat/deleted': options.onChatDeleted,
          'chat/rewound': options.onChatRewound,
        }[method];
        await handler?.(params, context);
        writeLine({ jsonrpc: '2.0', id, result: {} });
        return;
      }

      writeLine({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Unknown method: ${method}` },
      });
    } catch (err) {
      writeLine({
        jsonrpc: '2.0',
        id,
        error: { code: -32000, message: String(err?.message ?? err) },
      });
    } finally {
      if (method === 'tools/call') calls.delete(id);
    }
  }

  const rl = createInterface({ input, crlfDelay: Infinity });
  // `initialize` and settings go in order. Tools and ui requests take turns on
  // `work`, each after the settings that came before it. Hooks, actions and
  // shutdown wait only for `chain`: a running tool must not hold up an answer
  // RMA would drop as late, or the press of a Cancel button.
  let chain = Promise.resolve();
  let work = Promise.resolve();
  const hooks = new Set();

  const done = new Promise((resolve) => {
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return;
      }
      // Read at once, not in turn: the call it names is what the turn waits for.
      if (parsed.method === 'call/cancelled') {
        calls.get(parsed.params?.id)?.abort();
        return;
      }
      if (parsed.method === 'tools/call' && parsed.id !== undefined) {
        calls.set(parsed.id, new AbortController());
      }
      // Run inbound messages concurrently so a tool call that calls `chats/*`
      // can receive the daemon's JSON-RPC reply without deadlocking.
      if (parsed.id !== undefined && parsed.method === undefined) {
        void handleMessage(parsed);
      } else if (parsed.method === 'tools/call' || parsed.method === 'ui/request') {
        const ready = chain;
        work = work
          .then(() => ready)
          .then(() => handleMessage(parsed))
          .catch(() => {});
      } else {
        chain = chain
          .then(() => {
            const handled = handleMessage(parsed);
            if (!/^(chat|action|plugin)\//.test(parsed.method)) return handled;
            // Not awaited: a slow hook must not hold up the next message.
            hooks.add(handled);
            handled.finally(() => hooks.delete(handled)).catch(() => {});
            return undefined;
          })
          .catch(() => {});
      }
    });
    rl.on('close', () => {
      for (const { reject } of pendingHost.values()) {
        reject(new Error('stdin closed'));
      }
      pendingHost.clear();
      Promise.all([chain, work]).then(() => Promise.allSettled(hooks)).then(() => resolve());
    });
  });

  return { context, done };
}

export async function runHarnessDriver(options) {
  const argv = options.argv ?? process.argv.slice(2);
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;

  const emit = (event) => {
    output.write(`${JSON.stringify(event)}\n`);
  };

  if (argv.includes('--probe')) {
    const result = await options.probe();
    emit(result);
    return;
  }

  if (argv.includes('--catalog')) {
    if (!options.catalog) {
      emit({ captured_at: Date.now(), default: null, models: [] });
      return;
    }
    const result = await options.catalog();
    emit(result);
    return;
  }

  const cmdIdx = argv.indexOf('--commands');
  if (cmdIdx !== -1) {
    const workspace = argv[cmdIdx + 1] ?? '.';
    if (!options.commands) {
      emit({ commands: [], agents: [] });
      return;
    }
    const result = await options.commands(workspace);
    emit(result);
    return;
  }

  const rl = createInterface({ input, crlfDelay: Infinity });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let cmd;
    try {
      cmd = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (cmd.type === 'spawn') {
      await options.onSpawn(cmd, emit);
    } else if (cmd.type === 'prompt') {
      await options.onPrompt(cmd, emit);
    } else if (cmd.type === 'interrupt') {
      if (options.onInterrupt) {
        await options.onInterrupt(emit);
      } else {
        emit({
          type: 'turn_completed',
          subtype: 'interrupted',
          coarse: 'interrupted',
          is_error: false,
        });
      }
    } else if (cmd.type === 'answer' && options.onAnswer) {
      await options.onAnswer(cmd, emit);
    } else if (cmd.type === 'settings') {
      if (options.onSettings) {
        await options.onSettings(cmd, emit);
      } else {
        emit({ type: 'settings_refused', message: 'Live settings are not supported by this driver.' });
      }
    } else if (cmd.type === 'shutdown') {
      if (options.onShutdown) await options.onShutdown(emit);
      emit({ type: 'closed' });
      rl.close();
      return;
    }
  }
}
