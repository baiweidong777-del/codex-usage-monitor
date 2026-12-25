import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AnalyticsCache, buildAnalytics } from '../src/backend/analytics.mjs';
import { normalizeSettings } from '../src/backend/config.mjs';
import { CodexMonitorService } from '../src/backend/monitor-service.mjs';
import { PricingCatalog } from '../src/backend/pricing.mjs';
import { SessionSearchIndex } from '../src/backend/session-search.mjs';
import { buildTelemetrySnapshot } from '../src/backend/telemetry-builder.mjs';
import { applyTelemetryDelta, computeTelemetryDelta } from '../src/backend/telemetry-delta.mjs';

test('v1.5.1 AnalyticsCache freezes cold sessions, skips out-of-window O(1), and isolates multi-range caches', () => {
  const pricing = new PricingCatalog();
  const cache = new AnalyticsCache();
  const nowMs = Date.parse('2026-12-26T12:00:00.000Z');
  const dayMs = 24 * 3600 * 1000;

  const mkStep = (tsMs, model, tok) => ({
    index: 1,
    timestampMs: tsMs,
    model,
    inputTokens: tok,
    cachedInputTokens: Math.round(tok * 0.8),
    uncachedInputTokens: Math.round(tok * 0.2),
    outputTokens: 500,
    reasoningTokens: 200,
    textTokens: 300,
    totalTokens: tok + 500,
    cacheHitRate: 0.8,
    tps: 55,
    genDurationMs: 9091,
    ttftMs: 1400,
    costKnown: true,
    costUsd: 0.05,
    cacheSavedUsd: 0.12,
    isCompaction: false,
  });

  const sessions = [
    // Cold session completely inside 7d (2 days ago)
    {
      id: 'cold-recent',
      title: '近期冷会话',
      projectName: 'proj-a',
      cwd: 'd:\\work\\proj-a',
      sourceLabel: 'Codex 桌面端',
      currentModel: 'gpt-6.3-astra',
      isRunning: false,
      updatedAtMs: nowMs - 2 * dayMs,
      parsed: {
        stepCount: 2,
        steps: [
          mkStep(nowMs - 2 * dayMs - 3600_000, 'gpt-6.3-astra', 50_000),
          mkStep(nowMs - 2 * dayMs, 'gpt-6.3-astra', 60_000),
        ],
      },
    },
    // Cold session completely outside 7d (20 days ago, inside 30d & all)
    {
      id: 'cold-old',
      title: '历史冷会话',
      projectName: 'proj-b',
      cwd: 'd:\\work\\proj-b',
      sourceLabel: 'Codex CLI',
      currentModel: 'gpt-6.2-sol',
      isRunning: false,
      updatedAtMs: nowMs - 20 * dayMs,
      parsed: {
        stepCount: 2,
        steps: [
          mkStep(nowMs - 20 * dayMs - 3600_000, 'gpt-6.2-sol', 40_000),
          mkStep(nowMs - 20 * dayMs, 'gpt-6.2-sol', 45_000),
        ],
      },
    },
  ];

  const uncached7d = buildAnalytics(sessions, { range: '7d', nowMs, pricingCatalog: pricing });
  const cached7d = buildAnalytics(sessions, { range: '7d', nowMs, pricingCatalog: pricing, cache });
  assert.deepEqual(cached7d, uncached7d);

  const statsAfter7d = cache.getStats();
  assert.equal(statsAfter7d.frozenSessions, 2);
  assert.ok(statsAfter7d.boundarySkipHits >= 1, 'old session should be O(1) skipped for 7d');
  assert.ok(statsAfter7d.frozenFoldHits >= 1, 'recent cold session should fold without step loop');

  const uncached30d = buildAnalytics(sessions, { range: '30d', nowMs, pricingCatalog: pricing });
  const cached30d = buildAnalytics(sessions, { range: '30d', nowMs, pricingCatalog: pricing, cache });
  assert.deepEqual(cached30d, uncached30d);

  // Switching back to 7d must hit isolated multi-range cache without recomputing!
  const hit7d = buildAnalytics(sessions, { range: '7d', nowMs, pricingCatalog: pricing, cache });
  assert.equal(hit7d, cached7d);
  assert.ok(cache.getStats().rangeHits >= 1);
  assert.equal(cache.getStats().cachedRanges, 2);
});

test('v1.5.1 computeTelemetryDelta / applyTelemetryDelta emits compact list patches and detects baseSeq mismatch', () => {
  const mkItem = (idx) => ({
    displayIndex: idx,
    timestampMs: 1700000000000 + idx * 1000,
    model: 'gpt-6.3-astra',
    totalTokens: 1000 + idx,
    cacheMiss: null,
  });
  const mkTurn = (t) => ({
    turnKey: `s1:t${t}`,
    turnIndex: t,
    stepCount: 1,
    totalTokens: 1000 + t,
    cacheAnomalyCount: 0,
  });

  const baseItems = Array.from({ length: 20 }, (_, i) => mkItem(20 - i));
  const baseTurns = Array.from({ length: 10 }, (_, i) => mkTurn(10 - i));
  const snap1 = {
    version: '1.5.1',
    seq: 1,
    generatedAtMs: 1000,
    selectionMode: 'auto',
    selectedSessionId: 's1',
    runningCount: 1,
    settings: { currency: 'USD' },
    bridgeStatus: { connected: true, port: 9229 },
    rateLimits: { primary: { usedPercent: 20 } },
    analytics: { range: '7d', summary: { stepCount: 20 }, heatmap: [{ key: '2026-12-26', level: 2 }] },
    recentSessions: [{ id: 's1', totalTokens: 20000 }],
    runningSessions: [{ id: 's1', elapsedMs: 1000 }],
    activeConversation: { id: 's1', stepCount: 20, latestTps: 50 },
    steps: {
      totalStepCount: 20,
      totalTurnCount: 10,
      quickFilterCounts: { all: 20 },
      cacheAnomalySummary: { totalCount: 0 },
      trendSeries: [],
      byModel: [],
      items: baseItems,
      turns: baseTurns,
    },
  };

  // Append 1 new step and 1 new turn; analytics/settings/rateLimits unchanged
  const snap2 = {
    ...snap1,
    seq: 2,
    generatedAtMs: 2200,
    activeConversation: { id: 's1', stepCount: 21, latestTps: 54 },
    steps: {
      ...snap1.steps,
      totalStepCount: 21,
      totalTurnCount: 11,
      quickFilterCounts: { all: 21 },
      items: [mkItem(21), ...baseItems],
      turns: [mkTurn(11), ...baseTurns],
    },
  };

  const delta = computeTelemetryDelta(snap1, snap2, { listPatches: true });
  assert.equal(delta.kind, 'delta');
  assert.equal(delta.baseSeq, 1);
  assert.equal(delta.seq, 2);
  // Heavy unchanged sections must be omitted
  assert.equal('analytics' in delta.patch, false);
  assert.equal('settings' in delta.patch, false);
  assert.equal('rateLimits' in delta.patch, false);
  // Steps must use compact prepend list patch instead of full 21-item array
  assert.equal('steps' in delta.patch, false);
  assert.equal(delta.patch.stepsPatch.itemsPatch.mode, 'prepend');
  assert.equal(delta.patch.stepsPatch.itemsPatch.items.length, 1);
  assert.equal(delta.patch.stepsPatch.turnsPatch.mode, 'prepend');
  assert.equal(delta.patch.stepsPatch.turnsPatch.items.length, 1);

  const reconstructed = applyTelemetryDelta(snap1, delta);
  assert.deepEqual(reconstructed, snap2);

  // Mismatched baseSeq must return null so client triggers full resync
  assert.equal(applyTelemetryDelta({ ...snap1, seq: 99 }, delta), null);

  // Identical content produces noop
  const noop = computeTelemetryDelta(snap2, { ...snap2, seq: 3, generatedAtMs: 3400 });
  assert.equal(noop.kind, 'noop');
});

test('v1.5.1 SessionSearchIndex supports bounded batch backfill, transparent search flush, and clear()', () => {
  const idx = new SessionSearchIndex({ inMemory: true });
  try {
    const sessions = Array.from({ length: 10 }, (_, i) => ({
      id: `sess-${i}`,
      title: `任务批次 ${i}`,
      projectName: 'batch-proj',
      cwd: 'd:\\code\\batch',
      currentModel: 'gpt-6.3-astra',
      updatedAtMs: 1700000000000 + i * 1000,
      isSubagent: false,
      parsed: { stepCount: 1, totalUsage: { totalTokens: 1000 }, totalCostUsd: 0.01, steps: [{ turnPrompt: `关键词 token-${i}` }] },
    }));

    const first = idx.sync(sessions, { maxBatch: 4 });
    assert.equal(first.dirty, 4);
    assert.equal(first.remaining, 6);

    // Search automatically flushes pending sessions so the 10th session is immediately findable
    const found = idx.search('token-9');
    assert.equal(found.length, 1);
    assert.equal(found[0].sessionId, 'sess-9');

    idx.clear();
    assert.equal(idx.search('token-9').length, 0);
  } finally {
    idx.close();
  }
});

test('v1.5.1 isolates pending blank new Desktop sessions instead of showing previous conversation metrics', () => {
  const pricing = new PricingCatalog();
  const settings = normalizeSettings({});
  const nowMs = Date.now();
  const scanResult = {
    sessions: [
      {
        id: 'old-session-1',
        title: '旧会话',
        projectName: 'legacy-proj',
        cwd: 'd:\\work\\legacy',
        sourceKind: 'desktop',
        sourceLabel: 'Codex 桌面端',
        isSubagent: false,
        isRunning: false,
        updatedAtMs: nowMs - 10_000,
        currentModel: 'gpt-6.3-astra',
        parsed: {
          stepCount: 3,
          latestTps: 62.5,
          avgTps: 58,
          latestTtftMs: 1500,
          totalCostKnown: true,
          totalCostUsd: 1.25,
          totalCacheSavedUsd: 2.5,
          totalUsage: { inputTokens: 80000, cachedInputTokens: 70000, outputTokens: 2000, reasoningTokens: 500, textTokens: 1500, totalTokens: 82000, cacheHitRate: 0.875 },
          context: { usedTokens: 80000, limitTokens: 272000, ratio: 80000 / 272000, channels: [] },
          steps: [{ index: 1, timestampMs: nowMs - 10_000, model: 'gpt-6.3-astra', inputTokens: 80000, cachedInputTokens: 70000, outputTokens: 2000, reasoningTokens: 500, textTokens: 1500, totalTokens: 82000, cacheHitRate: 0.875, tps: 62.5, ttftMs: 1500, genDurationMs: 32000, costKnown: true, costUsd: 1.25 }],
        },
      },
    ],
    rateLimits: {
      primary: { usedPercent: 40, remainingPercent: 60, windowMinutes: 300, resetsAt: Math.floor((nowMs + 7200_000) / 1000) },
      secondary: { usedPercent: 15, remainingPercent: 85, windowMinutes: 10080, resetsAt: Math.floor((nowMs + 86400_000) / 1000) },
    },
    modelsCache: new Map(),
  };

  // Case 1: Desktop opened blank "新聊天"
  const pendingSnap = buildTelemetrySnapshot({
    scanResult,
    pricingCatalog: pricing,
    settings,
    hostState: { title: '新聊天', threadId: '', urlThreadId: '', isPendingNewSession: true, theme: 'dark' },
  });
  assert.equal(pendingSnap.activeConversation.isPendingNew, true);
  assert.equal(pendingSnap.activeConversation.stepCount, 0);
  assert.equal(pendingSnap.activeConversation.context.usedTokens, 0);
  assert.equal(pendingSnap.activeConversation.latestTps, null);
  assert.equal(pendingSnap.steps.items.length, 0);
  // Quota pools & historical analytics must remain intact
  assert.equal(pendingSnap.rateLimits.primary.usedPercent, 40);
  assert.equal(pendingSnap.analytics.summary.stepCount, 1);

  // Case 2: Desktop navigated to brand-new thread UUID not yet in SQLite
  const pendingUrlSnap = buildTelemetrySnapshot({
    scanResult,
    pricingCatalog: pricing,
    settings,
    hostState: { title: 'Codex', threadId: '11111111-2222-3333-4444-555555555555', urlThreadId: '11111111-2222-3333-4444-555555555555', isPendingNewSession: false, theme: 'dark' },
  });
  assert.equal(pendingUrlSnap.activeConversation.isPendingNew, true);
  assert.equal(pendingUrlSnap.activeConversation.id, '11111111-2222-3333-4444-555555555555');

  // Case 3: Manual selection overrides pending new state
  const manualSnap = buildTelemetrySnapshot({
    scanResult,
    pricingCatalog: pricing,
    settings,
    selectedSessionId: 'old-session-1',
    hostState: { title: '新聊天', threadId: '', urlThreadId: '', isPendingNewSession: true, theme: 'dark' },
  });
  assert.equal(manualSnap.activeConversation.isPendingNew, false);
  assert.equal(manualSnap.activeConversation.id, 'old-session-1');
  assert.equal(manualSnap.activeConversation.stepCount, 3);
});

test('v1.5.1 HTTP /api/telemetry?displayDelta=1&listPatches=1 serves delta & noop responses cleanly', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'codex-mon-delta-'));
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
    const base = `http://127.0.0.1:${httpPort}`;

    const full = await (await fetch(`${base}/api/telemetry`)).json();
    assert.ok(full.seq >= 1);

    const noopRes = await (await fetch(`${base}/api/telemetry?displayDelta=1&listPatches=1&sinceSeq=${full.seq}`)).json();
    assert.equal(noopRes.kind, 'noop');
    assert.equal(noopRes.baseSeq, full.seq);

    // Mutate settings and fetch delta relative to full.seq
    await fetch(`${base}/api/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'updateSettings', payload: { currency: 'CNY' } }),
    });
    const deltaRes = await (await fetch(`${base}/api/telemetry?displayDelta=1&listPatches=1&sinceSeq=${full.seq}`)).json();
    assert.equal(deltaRes.kind, 'delta');
    assert.equal(deltaRes.baseSeq, full.seq);
    assert.equal(deltaRes.patch.settings.currency, 'CNY');
    assert.equal('analytics' in deltaRes.patch, false);

    const merged = applyTelemetryDelta(full, deltaRes);
    assert.equal(merged.settings.currency, 'CNY');
  } finally {
    await service.stop();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
