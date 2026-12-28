/**
 * End-to-end external client example using RmaClient from rma-sdk.
 *
 * Run against a live local RMA daemon:
 *   node examples/08-daemon-automation-client/run.mjs [--prompt "Say hello"] [--app claude]
 */

import { RmaClient } from '../../packages/daemon-client/index.mjs';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
};

async function main() {
  const client = await RmaClient.connect();
  const health = await client.health();
  const caps = await client.capabilities();
  const available = (caps.harnesses || []).filter((h) => h.available).map((h) => h.id);

  console.log('Health:', health);
  console.log('Daemon version:', caps.daemon);
  console.log('Available Apps:', available.join(', ') || '(none)');

  const { bots } = await client.bots.list();
  const { plugins } = await client.plugins.list();
  console.log(`Installed plugins: ${plugins.length} | Configured bots: ${bots.length}`);

  const prompt = flag('--prompt', null);
  if (!prompt) {
    console.log('Pass --prompt "<text>" [--app <id>] to run a live streaming chat turn.');
    return;
  }

  const app = flag('--app', available[0] || 'claude');
  const chat = await client.chats.create({ app, workspace: process.cwd() });
  console.log(`Created chat ${chat.id} on ${app}`);

  await client.chats.send(chat.id, prompt);
  const ac = new AbortController();
  for await (const ev of client.chats.stream(chat.id, { after: 0, signal: ac.signal })) {
    const payload = ev.data;
    if (payload && typeof payload === 'object') {
      if (payload.type === 'message.delta' && typeof payload.text === 'string') {
        process.stdout.write(payload.text);
      } else if (payload.type === 'turn.completed') {
        process.stdout.write('\n');
        ac.abort();
      }
    }
  }

  const { snapshots } = await client.chats.snapshots(chat.id);
  console.log(`Recorded turn snapshots: ${snapshots.length}`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
