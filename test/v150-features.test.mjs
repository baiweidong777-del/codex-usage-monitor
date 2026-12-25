import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatCacheHitPct, formatTokens } from '../src/shared/formatters.mjs';
import { normalizeSettings } from '../src/backend/config.mjs';
import { PricingCatalog } from '../src/backend/pricing.mjs';
import { buildAnalytics } from '../src/backend/analytics.mjs';
import { buildTelemetrySnapshot } from '../src/backend/telemetry-builder.mjs';
import { SessionSearchIndex } from '../src/backend/session-search.mjs';

const ROOT_DIR = dirname(dirname(fileURLToPath(import.meta.url)));

test('v1.5.0 formatTokens supports SI (K/M/B), CJK (万/亿), auto mode, and 1-decimal cache hit', () => {
  assert.equal(formatTokens(125_400, 'si'), '125.4K');
  assert.equal(formatTokens(125_400, 'cjk'), '12.54万');
  assert.equal(formatTokens(125_000_000, 'cjk'), '1.25亿');
  assert.equal(formatTokens(50_000, 'auto', 'zh-CN'), '5.00万');
  assert.equal(formatTokens(50_000, 'auto', 'en-US'), '50.0K');

  assert.equal(formatCacheHitPct(0), '0%');
  assert.equal(formatCacheHitPct(1), '100%');
  assert.equal(formatCacheHitPct(0.9994), '99.9%');
  assert.equal(formatCacheHitPct(0.9998), '100%');
});

test('v1.5.0 PricingCatalog prices gpt-6.3-astra & formats decoupled model display rules', () => {
  const pricing = new PricingCatalog();
  const est = pricing.estimateCost({
    modelId: 'gpt-6.3-astra',
    inputTokens: 1_000_000,
    cachedInputTokens: 500_000,
    outputTokens: 100_000,
  });
  assert.equal(est.known, true);
  // 0.5M * $8 + 0.5M * $0.40 + 0.1M * $40 = $4 + $0.2 + $4 = $8.2
  assert.equal(Number(est.totalUsd.toFixed(2)), 8.2);

  const modelsCache = new Map([['gpt-6.3-astra', { displayName: 'GPT-6.3 Astra' }]]);
  assert.equal(
    pricing.formatModelName('gpt-6.3-astra', {
      modelDisplayBase: 'official',
      modelCodeMode: 'append',
      effort: 'high',
      hideReasoningEffort: false,
      modelsCache,
    }),
    'GPT-6.3 Astra [gpt-6.3-astra] (high)'
  );
  assert.equal(
    pricing.formatModelName('gpt-6.3-astra', {
      modelDisplayBase: 'official',
      modelCodeMode: 'code_only',
      hideVendorPrefix: true,
      effort: 'high',
      hideReasoningEffort: true,
      modelsCache,
    }),
    '6.3-astra'
  );
  assert.equal(
    pricing.formatModelName('gpt-6.3-astra', {
      modelDisplayBase: 'raw',
      hideReasoningEffort: true,
      modelsCache,
    }),
    'gpt-6.3-astra'
  );
});

test('v1.5.0 telemetry detects all 5 cache-miss causes, By-Turn rollup, promptCacheState & Quota Pace', () => {
  const pricing = new PricingCatalog();
  const settings = normalizeSettings({
    promptCacheAlertEnabled: true,
    promptCacheTtlMinutes: 5,
    promptCacheWarnBeforeSec: 60,
    promptCacheMinContextPct: 20,
  });
  const nowMs = Date.now();
  const t0 = nowMs - 900_000;

  const steps = [
    // Step 1: baseline warm hit (t = now - 900s)
    {
      index: 1, timestampMs: t0, turnId: 'turn-1', rootTurnId: 'turn-1', turnPrompt: '初始化架构',
      model: 'gpt-6.2-sol', effort: 'high',
      inputTokens: 100_000, cachedInputTokens: 90_000, uncachedInputTokens: 10_000,
      outputTokens: 1000, reasoningTokens: 400, textTokens: 600, totalTokens: 101_000,
      cacheHitRate: 0.9, ttftMs: 1200, genDurationMs: 10000, totalDurationMs: 11200,
      tps: 100, totalTps: 89.3, costKnown: true, costUsd: 0.05, cacheSavedUsd: 0.17, isCompaction: false,
    },
    // Step 2: model_switch miss (t = now - 870s)
    {
      index: 2, timestampMs: t0 + 30_000, turnId: 'turn-1', rootTurnId: 'turn-1', turnPrompt: '初始化架构',
      model: 'gpt-6.3-astra', effort: 'high',
      inputTokens: 102_000, cachedInputTokens: 10_000, uncachedInputTokens: 92_000,
      outputTokens: 800, reasoningTokens: 200, textTokens: 600, totalTokens: 102_800,
      cacheHitRate: 0.098, ttftMs: 6500, genDurationMs: 10000, totalDurationMs: 16500,
      tps: 80, totalTps: 48.5, costKnown: true, costUsd: 0.77, cacheSavedUsd: 0.07, isCompaction: false,
    },
    // Step 3: warm again on gpt-6.3-astra (t = now - 840s)
    {
      index: 3, timestampMs: t0 + 60_000, turnId: 'turn-2', rootTurnId: 'turn-2', turnPrompt: '修复缓存超时',
      model: 'gpt-6.3-astra', effort: 'high',
      inputTokens: 105_000, cachedInputTokens: 95_000, uncachedInputTokens: 10_000,
      outputTokens: 600, reasoningTokens: 100, textTokens: 500, totalTokens: 105_600,
      cacheHitRate: 0.905, ttftMs: 1500, genDurationMs: 8000, totalDurationMs: 9500,
      tps: 75, totalTps: 63.2, costKnown: true, costUsd: 0.14, cacheSavedUsd: 0.72, isCompaction: false,
    },
    // Step 4: ttl_expired (> 5 min gap: 360s after step 3 => t = now - 480s)
    {
      index: 4, timestampMs: t0 + 420_000, turnId: 'turn-2', rootTurnId: 'turn-2', turnPrompt: '修复缓存超时',
      model: 'gpt-6.3-astra', effort: 'high',
      inputTokens: 106_000, cachedInputTokens: 5_000, uncachedInputTokens: 101_000,
      outputTokens: 700, reasoningTokens: 100, textTokens: 600, totalTokens: 106_700,
      cacheHitRate: 0.047, ttftMs: 4200, genDurationMs: 9000, totalDurationMs: 13200,
      tps: 77.8, totalTps: 53, costKnown: true, costUsd: 0.84, cacheSavedUsd: 0.03, isCompaction: false,
    },
    // Step 5: compaction miss (t = now - 300s)
    {
      index: 5, timestampMs: nowMs - 300_000, turnId: 'turn-3', rootTurnId: 'turn-3', turnPrompt: '继续压缩',
      model: 'gpt-6.3-astra', effort: 'high',
      inputTokens: 60_000, cachedInputTokens: 0, uncachedInputTokens: 60_000,
      outputTokens: 500, reasoningTokens: 0, textTokens: 500, totalTokens: 60_500,
      cacheHitRate: 0, ttftMs: 2000, genDurationMs: 6000, totalDurationMs: 8000,
      tps: 83.3, totalTps: 62.5, costKnown: true, costUsd: 0.50, cacheSavedUsd: 0, isCompaction: true,
    },
    // Step 6: latest valid non-compaction step (t = now - 260s => 40s remaining before 5m TTL => warning!)
    {
      index: 6, timestampMs: nowMs - 260_000, turnId: 'turn-3', rootTurnId: 'turn-3', turnPrompt: '继续压缩',
      model: 'gpt-6.3-astra', effort: 'high',
      inputTokens: 110_000, cachedInputTokens: 100_000, uncachedInputTokens: 10_000,
      outputTokens: 900, reasoningTokens: 200, textTokens: 700, totalTokens: 110_900,
      cacheHitRate: 0.909, ttftMs: 1300, genDurationMs: 10000, totalDurationMs: 11300,
      tps: 90, totalTps: 79.6, costKnown: true, costUsd: 0.16, cacheSavedUsd: 0.76, isCompaction: false,
    },
  ];

  const scanResult = {
    sessions: [
      {
        id: 'sess-diag',
        title: '诊断与轮次测试',
        projectName: 'codex-usage-monitor',
        cwd: 'd:\\workspace\\demo',
        sourceKind: 'desktop',
        sourceLabel: 'Codex 桌面端',
        isSubagent: false,
        isRunning: false,
        updatedAtMs: nowMs - 260_000,
        currentModel: 'gpt-6.3-astra',
        currentEffort: 'high',
        parsed: {
          steps,
          stepCount: steps.length,
          compactionCount: 1,
          latestTps: 90,
          avgTps: 84,
          latestTtftMs: 1300,
          avgTtftMs: 2783,
          latestStepCostUsd: 0.16,
          totalCostKnown: true,
          totalCostUsd: 2.46,
          totalCacheSavedUsd: 1.75,
          lastStep: steps[steps.length - 1],
          totalUsage: {
            inputTokens: 583_000,
            cachedInputTokens: 300_000,
            outputTokens: 4500,
            reasoningTokens: 1000,
            textTokens: 3500,
            totalTokens: 587_500,
            cacheHitRate: 300_000 / 583_000,
          },
          context: { usedTokens: 110_000, limitTokens: 272_000, ratio: 110_000 / 272_000, channels: [] },
        },
      },
    ],
    rateLimits: {
      // 5h window: 2.5h elapsed (50%), used 75% => overPace = true, early depletion!
      primary: {
        usedPercent: 75,
        remainingPercent: 25,
        windowMinutes: 300,
        resetsAt: Math.floor((nowMs + 150 * 60 * 1000) / 1000),
      },
      // weekly window: 50% elapsed, used 30% => overPace = false
      secondary: {
        usedPercent: 30,
        remainingPercent: 70,
        windowMinutes: 10080,
        resetsAt: Math.floor((nowMs + 5040 * 60 * 1000) / 1000),
      },
    },
    modelsCache: new Map(),
  };

  const snap = buildTelemetrySnapshot({ scanResult, pricingCatalog: pricing, settings });

  // Cache miss causes detected
  const byDisplayIdx = new Map(snap.steps.items.map((st) => [st.displayIndex, st]));
  assert.equal(byDisplayIdx.get(2).cacheMiss.cause, 'model_switch');
  assert.equal(byDisplayIdx.get(4).cacheMiss.cause, 'ttl_expired');
  assert.equal(byDisplayIdx.get(5).cacheMiss.cause, 'compaction');
  assert.ok(snap.steps.cacheAnomalySummary.totalCount >= 3);
  assert.ok(snap.steps.cacheAnomalySummary.totalExtraCostUsd > 0);
  assert.equal(snap.steps.quickFilterCounts.cacheAnomaly, snap.steps.cacheAnomalySummary.totalCount);

  // By-Turn rollup
  assert.equal(snap.steps.turns.length, 3);
  const turn2 = snap.steps.turns.find((t) => t.turnId === 'turn-2');
  assert.equal(turn2.userPrompt, '修复缓存超时');
  assert.equal(turn2.stepCount, 2);
  assert.equal(turn2.cacheAnomalyCount, 1);
  assert.equal(turn2.netContextDelta, 1000);

  // Prompt Cache expiry warning (260s elapsed of 300s TTL -> ~40s remaining <= 60s warnBefore)
  assert.equal(snap.activeConversation.promptCacheState.status, 'warning');
  assert.equal(snap.activeConversation.promptCacheState.eligible, true);
  assert.equal(snap.activeConversation.promptCacheState.skipped, false);

  // Quota Pace Marker
  assert.equal(snap.rateLimits.pace.primary.overPace, true);
  assert.ok(snap.rateLimits.pace.primary.elapsedPct >= 49 && snap.rateLimits.pace.primary.elapsedPct <= 51);
  assert.ok(snap.rateLimits.pace.primary.depleteInMs > 0);
  assert.ok(snap.rateLimits.pace.primary.earlyByMs > 0);
  assert.equal(snap.rateLimits.pace.secondary.overPace, false);
});

test('v1.5.0 buildAnalytics computes 24h per-model congestionRadar & respects visibleModules skip', () => {
  const pricing = new PricingCatalog();
  const base = new Date('2026-12-18T00:00:00');
  const mkTs = (h, min = 10) => {
    const d = new Date(base);
    d.setHours(h, min, 0, 0);
    return d.getTime();
  };
  const nowMs = mkTs(22, 0);

  const sessions = [
    {
      id: 's-radar',
      title: '拥堵测试',
      projectName: 'demo',
      sourceLabel: 'Codex CLI',
      currentModel: 'gpt-6.2-sol',
      updatedAtMs: nowMs,
      parsed: {
        steps: [
          { timestampMs: mkTs(3, 5), model: 'gpt-6.2-sol', inputTokens: 20_000, cachedInputTokens: 15_000, outputTokens: 500, reasoningTokens: 100, textTokens: 400, totalTokens: 20_500, ttftMs: 1000, genDurationMs: 5000, tps: 100, costKnown: true, costUsd: 0.02, isCompaction: false },
          { timestampMs: mkTs(3, 20), model: 'gpt-6.2-sol', inputTokens: 20_000, cachedInputTokens: 15_000, outputTokens: 500, reasoningTokens: 100, textTokens: 400, totalTokens: 20_500, ttftMs: 1200, genDurationMs: 5000, tps: 100, costKnown: true, costUsd: 0.02, isCompaction: false },
          { timestampMs: mkTs(15, 10), model: 'gpt-6.2-sol', inputTokens: 20_000, cachedInputTokens: 15_000, outputTokens: 500, reasoningTokens: 100, textTokens: 400, totalTokens: 20_500, ttftMs: 9500, genDurationMs: 5000, tps: 100, costKnown: true, costUsd: 0.02, isCompaction: false },
        ],
      },
    },
  ];

  const fullAn = buildAnalytics(sessions, { range: '7d', nowMs, pricingCatalog: pricing });
  assert.equal(fullAn.congestionRadar.models.length, 1);
  assert.equal(fullAn.congestionRadar.peakHour, 15);
  assert.equal(fullAn.congestionRadar.quietHour, 3);
  assert.equal(fullAn.congestionRadar.models[0].cells[15].level, 4);
  assert.equal(fullAn.congestionRadar.models[0].cells[3].level, 1);

  const skippedAn = buildAnalytics(sessions, {
    range: '7d',
    nowMs,
    pricingCatalog: pricing,
    visibleModules: ['summary', 'rankings'],
  });
  assert.equal(skippedAn.congestionRadar.models.length, 0);
  assert.equal(skippedAn.monthly.length, 0);
  assert.equal(skippedAn.sources.length, 0);
});

test('v1.5.0 SessionSearchIndex indexes sessions in SQLite FTS5 & searches CJK and English terms', () => {
  const idx = new SessionSearchIndex({ inMemory: true });
  try {
    idx.sync([
      {
        id: 'sess-alpha',
        title: '重构支付网关',
        projectName: 'billing-core',
        cwd: 'd:\\code\\billing-core',
        currentModel: 'gpt-6.3-astra',
        updatedAtMs: 1700000200000,
        isSubagent: false,
        parsed: {
          stepCount: 8,
          totalUsage: { totalTokens: 150_000 },
          totalCostUsd: 0.42,
          steps: [{ turnPrompt: '排查 Stripe webhook 签名校验失败问题' }],
        },
      },
      {
        id: 'sess-beta',
        title: '前端动画优化',
        projectName: 'web-ui',
        cwd: 'd:\\code\\web-ui',
        currentModel: 'gpt-6.2-sol',
        updatedAtMs: 1700000100000,
        isSubagent: false,
        parsed: {
          stepCount: 3,
          totalUsage: { totalTokens: 40_000 },
          totalCostUsd: 0.05,
          steps: [{ turnPrompt: '消除 Shadow DOM 悬浮闪烁' }],
        },
      },
    ]);

    const enHits = idx.search('Stripe');
    assert.equal(enHits.length, 1);
    assert.equal(enHits[0].sessionId, 'sess-alpha');
    assert.ok(enHits[0].snippet.includes('Stripe'));

    const zhHits = idx.search('闪烁');
    assert.equal(zhHits.length, 1);
    assert.equal(zhHits[0].sessionId, 'sess-beta');
  } finally {
    idx.close();
  }
});

test('v1.5.0 zero-daemon CLI cli-usage.mjs outputs JSON cleanly without daemon', () => {
  const out = execFileSync(
    process.execPath,
    [join(ROOT_DIR, 'bin', 'cli-usage.mjs'), 'overview', '--json', '--codex-home', join(ROOT_DIR, 'test', 'nonexistent-home')],
    { encoding: 'utf8' }
  );
  const parsed = JSON.parse(out);
  assert.equal(parsed.version, '1.5.1');
  assert.ok(parsed.analytics && parsed.rateLimits);
});
