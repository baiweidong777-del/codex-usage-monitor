#!/usr/bin/env node
/**
 * @fileoverview Ultra-lightweight Zero-Tool MCP Stdio Entrypoint for OpenAI Codex.
 *
 * Design:
 * - Responds instantaneously to Codex MCP handshakes & status probes (0 tools -> 0 context tokens)
 * - Ensures a single detached background monitor daemon is running (never kills a healthy daemon
 *   during short-lived `mcpServerStatus/list` probes!)
 * - Exits cleanly when Codex closes stdin without tearing down the detached overlay daemon.
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_HTTP_PORT, PLUGIN_ID, PLUGIN_VERSION } from '../src/shared/constants.mjs';
import { resolveDataDir } from '../src/backend/config.mjs';
import { ensureDetachedDaemon } from '../src/backend/daemon-lock.mjs';

const BIN_DIR = dirname(fileURLToPath(import.meta.url));
const DAEMON_ENTRY_PATH = resolve(BIN_DIR, 'codex-usage-monitor.mjs');

const noDaemon =
  process.env.CODEX_USAGE_MONITOR_NO_DAEMON === '1' ||
  (process.env.CODEX_USAGE_MONITOR_NO_CDP === '1' && process.env.CODEX_USAGE_MONITOR_NO_HTTP === '1');

if (!noDaemon) {
  try {
    ensureDetachedDaemon({
      entryPath: DAEMON_ENTRY_PATH,
      dataDir: resolveDataDir(),
      version: PLUGIN_VERSION,
      port: Number(process.env.CODEX_USAGE_MONITOR_PORT || DEFAULT_HTTP_PORT),
      watchCodex: true,
    });
  } catch {
    // Never fail MCP stdio handshake even if daemon spawn fails
  }
}

function writeMessage(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function handleJsonRpc(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method } = msg;
  if (method === 'initialize') {
    writeMessage({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: msg.params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: PLUGIN_ID, version: PLUGIN_VERSION },
      },
    });
    return;
  }
  if (method === 'notifications/initialized') return;
  if (method === 'ping') {
    writeMessage({ jsonrpc: '2.0', id, result: {} });
    return;
  }
  if (method === 'tools/list') {
    writeMessage({ jsonrpc: '2.0', id, result: { tools: [] } });
    return;
  }
  if (method === 'resources/list') {
    writeMessage({ jsonrpc: '2.0', id, result: { resources: [] } });
    return;
  }
  if (method === 'resources/templates/list') {
    writeMessage({ jsonrpc: '2.0', id, result: { resourceTemplates: [] } });
    return;
  }
  if (method === 'prompts/list') {
    writeMessage({ jsonrpc: '2.0', id, result: { prompts: [] } });
    return;
  }
  if (id !== undefined) {
    writeMessage({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  }
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  const lines = buffer.split(/\r?\n/);
  buffer = lines.pop() ?? '';
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      handleJsonRpc(JSON.parse(trimmed));
    } catch {}
  }
});

const exitClean = () => process.exit(0);
process.stdin.on('end', exitClean);
process.stdin.on('close', exitClean);
process.on('SIGINT', exitClean);
process.on('SIGTERM', exitClean);
