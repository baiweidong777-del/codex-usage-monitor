import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, rmdirSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CodexMonitorService } from '../src/backend/monitor-service.mjs';
import { normalizeSettings } from '../src/backend/config.mjs';
import { DatabaseSync } from 'node:sqlite';
import { CodexScanner } from '../src/backend/codex-scanner.mjs';

test('normalizeSettings migrates legacy v1 default overviewMetrics to Antigravity 4-card default', () => {
  const migrated = normalizeSettings({
    overviewMetrics: ['tps', 'ttft', 'cacheRate', 'sessionCost'],
  });
  assert.deepEqual(migrated.overviewMetrics, ['tps', 'ttft', 'avgTps', 'stepCost']);
  assert.equal(migrated.quotaDisplayMode, 'used');
  assert.equal(migrated.settingsSchemaVersion, 3);
  assert.equal(migrated.modelDisplayBase, 'official');

  // Legacy raw naming migrates cleanly to modelDisplayBase: 'raw'
  const legacyRaw = normalizeSettings({ settingsSchemaVersion: 2, modelNaming: 'raw' });
  assert.equal(legacyRaw.modelDisplayBase, 'raw');
  assert.equal(legacyRaw.settingsSchemaVersion, 3);

  // User-customized v2 list must be preserved untouched
  const custom = normalizeSettings({
    settingsSchemaVersion: 2,
    overviewMetrics: ['tps', 'ttft', 'cacheRate', 'sessionCost'],
  });
  assert.deepEqual(custom.overviewMetrics, ['tps', 'ttft', 'cacheRate', 'sessionCost']);
});

const ROOT_DIR = dirname(dirname(fileURLToPath(import.meta.url)));

test('CodexMonitorService serves HTML, JSON telemetry, settings action, and CSV export on loopback', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'codex-mon-srv-'));
  const service = new CodexMonitorService({
    codexHome: join(tmpDir, 'empty-codex'),
    dataDir: join(tmpDir, 'data'),
    httpHost: '127.0.0.1',
    httpPort: 0,
    enableCdp: false,
    enableHttp: true,
  });

  try {
    const { httpPort } = await service.start();
    assert.ok(httpPort > 0);
    const base = `http://127.0.0.1:${httpPort}`;

    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('Codex Usage &amp; Speed Monitor'));

    const healthRes = await fetch(`${base}/api/health`);
    const health = await healthRes.json();
    assert.equal(health.ok, true);

    const actionRes = await fetch(`${base}/api/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'updateSettings',
        payload: {
          currency: 'CNY',
          accentTheme: 'emerald',
          modernUi: false,
          quotaDisplayMode: 'used',
          tokenFormat: 'context:new:cache',
          capsuleSlots: ['tps', 'context'],
        },
      }),
    });
    const actionJson = await actionRes.json();
    assert.equal(actionJson.ok, true);
    assert.equal(actionJson.data.settings.currency, 'CNY');
    assert.equal(actionJson.data.settings.accentTheme, 'emerald');
    assert.equal(actionJson.data.settings.modernUi, false);
    assert.equal(actionJson.data.settings.quotaDisplayMode, 'used');
    assert.equal(actionJson.data.settings.tokenFormat, 'context:new:cache');
    assert.deepEqual(actionJson.data.settings.capsuleSlots, ['tps', 'context']);

    // Verify importSettings round-trip
    const importRes = await fetch(`${base}/api/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'importSettings',
        payload: { settings: { modernUi: true, accentTheme: 'violet', popoverWidthMode: 'fixed', popoverWidth: 640 } },
      }),
    });
    const importJson = await importRes.json();
    assert.equal(importJson.ok, true);
    assert.equal(importJson.data.settings.modernUi, true);
    assert.equal(importJson.data.settings.accentTheme, 'violet');
    assert.equal(importJson.data.settings.popoverWidthMode, 'fixed');
    assert.equal(importJson.data.settings.popoverWidth, 640);

    const csvRes = await fetch(`${base}/api/export?format=csv`);
    assert.equal(csvRes.status, 200);
    const csvBuf = new Uint8Array(await csvRes.arrayBuffer());
    assert.deepEqual(Array.from(csvBuf.slice(0, 3)), [0xef, 0xbb, 0xbf]);
    const csvText = new TextDecoder('utf-8').decode(csvBuf);
    assert.ok(csvText.startsWith('步骤,时间,代理'));

    // Verify v1.5.0 FTS5 search endpoint & layout presets RPC
    const searchRes = await fetch(`${base}/api/search?q=test`);
    assert.equal(searchRes.status, 200);
    const searchJson = await searchRes.json();
    assert.equal(searchJson.ok, true);
    assert.ok(Array.isArray(searchJson.data.items));

    const applyPresetRes = await fetch(`${base}/api/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'applyPreset', payload: { id: 'diagnostic' } }),
    });
    const applyPresetJson = await applyPresetRes.json();
    assert.equal(applyPresetJson.ok, true);
    assert.equal(applyPresetJson.data.settings.mountMode, 'both');
    assert.equal(applyPresetJson.data.settings.activePresetId, 'diagnostic');

    const savePresetRes = await fetch(`${base}/api/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'savePreset', payload: { name: '我的诊断版面' } }),
    });
    const savePresetJson = await savePresetRes.json();
    assert.equal(savePresetJson.ok, true);
    const saved = savePresetJson.data.settings.layoutPresets.find((p) => p.name === '我的诊断版面');
    assert.ok(saved && saved.id);

    const delPresetRes = await fetch(`${base}/api/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'deletePreset', payload: { id: saved.id } }),
    });
    const delPresetJson = await delPresetRes.json();
    assert.equal(delPresetJson.ok, true);
    assert.equal(delPresetJson.data.settings.layoutPresets.length, 0);
  } finally {
    await service.stop();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Zero-tool MCP stdio entrypoint returns empty tools list and exits cleanly on stdin EOF', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'codex-mon-mcp-'));
  try {
    const child = spawn(process.execPath, [join(ROOT_DIR, 'bin', 'mcp-entry.mjs')], {
      env: {
        ...process.env,
        CODEX_HOME: join(tmpDir, 'empty-codex'),
        CODEX_USAGE_MONITOR_DATA_DIR: join(tmpDir, 'data'),
        CODEX_USAGE_MONITOR_NO_CDP: '1',
        CODEX_USAGE_MONITOR_NO_HTTP: '1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const responses = [];
    let buf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const l of lines) {
        if (l.trim()) responses.push(JSON.parse(l));
      }
    });

    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'resources/templates/list', params: {} }) + '\n');

    await new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error('MCP response timeout')), 5000);
      const timer = setInterval(() => {
        if (responses.length >= 3) {
          clearInterval(timer);
          clearTimeout(deadline);
          resolve();
        }
      }, 30);
    });

    assert.equal(responses[0].id, 1);
    assert.equal(responses[0].result.serverInfo.name, 'codex-usage-monitor');
    assert.equal(responses[1].id, 2);
    assert.deepEqual(responses[1].result.tools, []);
    assert.equal(responses[2].id, 3);
    assert.deepEqual(responses[2].result.resourceTemplates, []);

    child.stdin.end();
    const exitCode = await new Promise((resolve) => child.on('exit', resolve));
    assert.equal(exitCode, 0);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('scanner counts a quiet current turn and ignores stale reviews and superseded turns', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'codex-monitor-running-turns-'));
  const stateFile = join(home, 'state_5.sqlite');
  const historyFile = join(home, 'thread_history_1.sqlite');
  const rollout = join(home, 'quiet.jsonl');
  t.after(() => {
    for (const file of [stateFile, historyFile, rollout]) rmSync(file, { force: true });
    rmdirSync(home);
  });
  const now = Math.floor(Date.now() / 1000);
  const state = new DatabaseSync(stateFile);
  const history = new DatabaseSync(historyFile);
  try {
    state.exec('CREATE TABLE threads (id, name, title, cwd, source, originator, model_provider, model, reasoning_effort, tokens_used, created_at, updated_at, archived, rollout_path, project_id, attached_thread_parent_id, agent_nickname, agent_role)');
    history.exec('CREATE TABLE thread_turns (thread_id, turn_id, status, started_at, rollout_ordinal)');
    const addThread = state.prepare('INSERT INTO threads (id, source, updated_at, rollout_path) VALUES (?, ?, ?, ?)');
    const addTurn = history.prepare('INSERT INTO thread_turns VALUES (?, ?, ?, ?, ?)');
    addThread.run('quiet', 'vscode', now - 420, rollout);
    addThread.run('review', JSON.stringify({ subagent: { other: 'guardian' } }), now - 420, null);
    addThread.run('ended', 'vscode', now, null);
    for (const id of ['quiet', 'review', 'ended']) addTurn.run(id, 'first', 'inProgress', now - 420, 1);
    addTurn.run('ended', 'second', 'completed', now, 2);
    writeFileSync(rollout, JSON.stringify({
      type: 'event_msg', timestamp: new Date((now - 420) * 1000).toISOString(),
      payload: { type: 'task_started', turn_id: 'first' },
    }) + '\n');
    utimesSync(rollout, now - 420, now - 420);
  } finally {
    history.close();
    state.close();
  }
  const { sessions } = new CodexScanner({ codexHome: home }).scan();
  assert.deepEqual(sessions.filter(session => session.isRunning).map(session => session.id), ['quiet']);
});
