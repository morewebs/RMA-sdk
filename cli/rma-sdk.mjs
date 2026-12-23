#!/usr/bin/env node
/**
 * rma-sdk CLI - scaffold, validate, and smoke-test RMA plugins, harnesses,
 * marketplaces, ACP configs, and agent skills.
 */

import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { scaffoldProject, TEMPLATES } from './scaffold.mjs';
import { smokeHarnessPlugin, smokeProcessPlugin } from './smoke.mjs';
import {
  validateAcpConfigFile,
  validateMarketplaceFile,
  validatePluginDir,
  validateSkillsDir,
} from './validate.mjs';

const HELP = `rma-sdk - Developer toolkit for building on top of RMA

USAGE:
  rma-sdk <command> [args...] [--json]

COMMANDS:
  init <template> <name> [--dir <path>]
      Scaffold a new RMA extension project.
      Templates: ${TEMPLATES.join(', ')}

  validate <plugin-dir> [--allow-missing-build]
      Validate an RMA plugin folder against RMA daemon install-review rules.

  validate-all <dir> [--allow-missing-build]
      Validate every plugin, marketplace, and ACP config inside a directory.

  validate-marketplace <marketplace.json> [--allow-missing-build]
      Validate a marketplace catalog, its PNG icons, and its relative plugins.

  validate-acp <acp-harnesses.json>
      Validate a declarative ACP harnesses config file.

  validate-skills [skills-dir]
      Validate Agent Skills (SKILL.md) against the Agent Skills Standard.

  smoke-process <plugin-dir> [--tool <name>] [--args <json>] [--ui <name>]
                [--turn-start <message>] [--turn-end <reply>]
                [--kind <command|steer|answer>]
                [--session-start <source>] [--tool-start <command>] [--tool-end <output>]
                [--chat-rewound <turn>] [--chat-deleted]
                [--action <id>] [--settings <json>]
      Spawn a compiled process plugin with RMA's scrubbed env and test JSON-RPC stdio.
      --turn-start sends chat/turn_start with that user message; --turn-end sends
      chat/turn_end with that agent reply; --kind makes the message a slash command, a
      message sent while the agent works, or an answer to its question.
      --session-start sends chat/session_start (startup, resume, clear or compact);
      --tool-start and --tool-end send a shell call with that command, and with that
      output. --chat-rewound and --chat-deleted send chat/rewound from that turn and
      chat/deleted, twice each, as a repeat must do no harm. --action presses one of
      contributes.actions. --settings gives saved values; the rest are defaults.
      plugin/shutdown is sent at the end to a plugin that accepts it.

  smoke-harness <plugin-dir> [--prompt <text>]
      Run --probe, --commands, and a live spawn/prompt/shutdown NDJSON session.
`;

function parseFlag(args, flag) {
  const idx = args.indexOf(flag);
  if (idx === -1) return null;
  return args[idx + 1] ?? null;
}

async function main() {
  const raw = process.argv.slice(2);
  const asJson = raw.includes('--json');
  const allowMissingBuild = raw.includes('--allow-missing-build');
  const args = raw.filter((a) => a !== '--json' && a !== '--allow-missing-build');
  const cmd = args[0];

  if (!cmd || cmd === '-h' || cmd === '--help') {
    process.stdout.write(HELP);
    process.exit(0);
  }

  try {
    if (cmd === 'init') {
      const template = args[1];
      const name = args[2];
      const targetBase = parseFlag(args, '--dir') ?? process.cwd();
      if (!template || !name) {
        throw new Error('Usage: rma-sdk init <template> <name> [--dir <path>]');
      }
      const res = scaffoldProject(template, name, targetBase);
      if (asJson) console.log(JSON.stringify(res, null, 2));
      else console.log(`Created ${res.template} project at ${res.outDir}`);
      return;
    }

    if (cmd === 'validate') {
      const target = args[1] ?? '.';
      const res = validatePluginDir(target, { allowMissingBuild });
      if (asJson) console.log(JSON.stringify(res, null, 2));
      else {
        const tag = res.ok ? 'PASS' : 'FAIL';
        console.log(`[${tag}] ${res.info.name ?? target} (${res.info.runtime ?? 'unknown'})`);
        for (const w of res.warnings) console.log(`  WARN: ${w}`);
        for (const e of res.errors) console.log(`  ERROR: ${e}`);
      }
      process.exit(res.ok ? 0 : 1);
    }

    if (cmd === 'validate-marketplace') {
      const target = args[1] ?? '.claude-plugin/marketplace.json';
      const res = validateMarketplaceFile(target, { allowMissingBuild });
      if (asJson) console.log(JSON.stringify(res, null, 2));
      else {
        console.log(`[${res.ok ? 'PASS' : 'FAIL'}] marketplace ${target}`);
        for (const w of res.warnings) console.log(`  WARN: ${w}`);
        for (const e of res.errors) console.log(`  ERROR: ${e}`);
      }
      process.exit(res.ok ? 0 : 1);
    }

    if (cmd === 'validate-acp') {
      const target = args[1] ?? 'acp-harnesses.json';
      const res = validateAcpConfigFile(target);
      if (asJson) console.log(JSON.stringify(res, null, 2));
      else {
        console.log(`[${res.ok ? 'PASS' : 'FAIL'}] acp ${target}`);
        for (const e of res.errors) console.log(`  ERROR: ${e}`);
      }
      process.exit(res.ok ? 0 : 1);
    }

    if (cmd === 'validate-skills') {
      const target = args[1] ?? 'skills';
      const res = validateSkillsDir(target);
      if (asJson) console.log(JSON.stringify(res, null, 2));
      else {
        for (const item of res.results) {
          console.log(`[${item.ok ? 'PASS' : 'FAIL'}] skill ${item.name}`);
          for (const e of item.errors) console.log(`  ERROR: ${e}`);
        }
      }
      process.exit(res.ok ? 0 : 1);
    }

    if (cmd === 'validate-all') {
      const root = resolve(args[1] ?? 'examples');
      const entries = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory());
      let allOk = true;
      const summary = [];
      for (const entry of entries) {
        const sub = join(root, entry.name);
        if (existsSync(join(sub, 'openremote.json')) || existsSync(join(sub, '.claude-plugin', 'plugin.json'))) {
          const r = validatePluginDir(sub, { allowMissingBuild });
          summary.push({ target: entry.name, kind: 'plugin', ...r });
          if (!r.ok) allOk = false;
        } else if (existsSync(join(sub, '.claude-plugin', 'marketplace.json'))) {
          const r = validateMarketplaceFile(join(sub, '.claude-plugin', 'marketplace.json'), { allowMissingBuild });
          summary.push({ target: entry.name, kind: 'marketplace', ...r });
          if (!r.ok) allOk = false;
        } else if (existsSync(join(sub, 'acp-harnesses.json'))) {
          const r = validateAcpConfigFile(join(sub, 'acp-harnesses.json'));
          summary.push({ target: entry.name, kind: 'acp', ...r });
          if (!r.ok) allOk = false;
        }
      }
      if (asJson) {
        console.log(JSON.stringify({ ok: allOk, summary }, null, 2));
      } else {
        for (const item of summary) {
          console.log(`[${item.ok ? 'PASS' : 'FAIL'}] ${item.kind}: ${item.target}`);
          for (const w of item.warnings ?? []) console.log(`  WARN: ${w}`);
          for (const e of item.errors ?? []) console.log(`  ERROR: ${e}`);
        }
      }
      process.exit(allOk ? 0 : 1);
    }

    if (cmd === 'smoke-process') {
      const target = args[1] ?? '.';
      const tool = parseFlag(args, '--tool');
      const rawArgs = parseFlag(args, '--args');
      const uiRequest = parseFlag(args, '--ui');
      const rawSettings = parseFlag(args, '--settings');
      const res = await smokeProcessPlugin(target, {
        kind: parseFlag(args, '--kind'),
        chatRewound: parseFlag(args, '--chat-rewound'),
        chatDeleted: args.includes('--chat-deleted') || null,
        action: parseFlag(args, '--action'),
        settings: rawSettings ? JSON.parse(rawSettings) : {},
        turnStart: parseFlag(args, '--turn-start'),
        turnEnd: parseFlag(args, '--turn-end'),
        sessionStart: parseFlag(args, '--session-start'),
        toolStart: parseFlag(args, '--tool-start'),
        toolEnd: parseFlag(args, '--tool-end'),
        tool,
        arguments: rawArgs ? JSON.parse(rawArgs) : {},
        uiRequest,
      });
      if (asJson) console.log(JSON.stringify(res, null, 2));
      else {
        console.log(`[PASS] process smoke: ${target}`);
        if (res.toolReply) console.log('  tool:', JSON.stringify(res.toolReply.result));
        if (res.uiReply) console.log('  ui:', JSON.stringify(res.uiReply.result));
        if (res.turnStartReply) console.log('  turn_start:', JSON.stringify(res.turnStartReply.result));
        for (const [name, reply] of [
          ['session_start', res.sessionStartReply], ['tool_start', res.toolStartReply], ['tool_end', res.toolEndReply],
        ]) {
          if (reply) console.log(`  ${name}:`, JSON.stringify(reply.result));
        }
        for (const [name, reply] of [
          ['turn_end', res.turnEndReply], ['chat_rewound', res.chatRewoundReply],
          ['chat_deleted', res.chatDeletedReply], ['shutdown', res.shutdownReply],
        ]) {
          if (reply) console.log(`  ${name}: answered`);
        }
        if (res.actionReply) console.log('  action:', JSON.stringify(res.actionReply.result));
        for (const status of res.statuses) console.log('  status:', JSON.stringify(status));
        for (const w of res.warnings) console.log(`  WARN: ${w}`);
      }
      return;
    }

    if (cmd === 'smoke-harness') {
      const target = args[1] ?? '.';
      const prompt = parseFlag(args, '--prompt') ?? undefined;
      const res = await smokeHarnessPlugin(target, { prompt });
      if (asJson) console.log(JSON.stringify(res, null, 2));
      else {
        console.log(`[PASS] harness smoke: ${target}`);
        console.log('  probe:', JSON.stringify(res.probe));
        console.log('  events:', res.events.map((e) => e.type).join(' -> '));
      }
      return;
    }

    throw new Error(`Unknown command '${cmd}'. Run 'rma-sdk --help'.`);
  } catch (err) {
    if (asJson) console.error(JSON.stringify({ ok: false, error: err.message }));
    else console.error(`rma-sdk: ${err.message}`);
    process.exit(1);
  }
}

main();
