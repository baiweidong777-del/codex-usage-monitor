import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAnalytics, buildCycleStats } from '../src/backend/analytics.mjs';
import { exportMarkdownReport, exportStepsCsv } from '../src/backend/exporter.mjs';
import { PricingCatalog } from '../src/backend/pricing.mjs';

test('buildAnalytics aggregates models, projects, sessions, and trend buckets cleanly', () => {
  const pricing = new PricingCatalog();
  const nowMs = Date.parse('2026-12-04T12:00:00.000Z');
  const sessions = [
    {
      id: 's1',
      title: '网速插件',
      projectName: 'start',
      cwd: 'D:\\work\\NetSpeed',
      sourceLabel: 'Codex 桌面端',
      currentModel: 'gpt-6.1-sol',
      updatedAtMs: nowMs - 1000,
      parsed: {
        steps: [
          {
            index: 1,
            displayIndex: 1,
            timestampMs: nowMs - 2 * 3600 * 1000,
            model: 'gpt-6.1-sol',
            inputTokens: 100000,
            cachedInputTokens: 90000,
            outputTokens: 1000,
            reasoningTokens: 400,
            textTokens: 600,
            totalTokens: 101000,
            cacheHitRate: 0.9,
            tps: 50,
            genDurationMs: 20000,
            ttftMs: 1200,
            costKnown: true,
            costUsd: 0.039,
            cacheSavedUsd: 0.171,
            isCompaction: false,
          },
          {
            index: 2,
            displayIndex: 2,
            timestampMs: nowMs - 10 * 24 * 3600 * 1000, // outside 7d
            model: 'gpt-6-astra',
            inputTokens: 50000,
            cachedInputTokens: 0,
            outputTokens: 500,
            reasoningTokens: 100,
            textTokens: 400,
            totalTokens: 50500,
            cacheHitRate: 0,
            tps: 30,
            genDurationMs: 16667,
            ttftMs: 2500,
            costKnown: true,
            costUsd: 0.525,
            cacheSavedUsd: 0,
            isCompaction: false,
          },
        ],
      },
    },
  ];

  const an7d = buildAnalytics(sessions, { range: '7d', nowMs, pricingCatalog: pricing });
  assert.equal(an7d.summary.stepCount, 1);
  assert.equal(an7d.summary.totalTokens, 101000);
  assert.equal(an7d.models.length, 1);
  assert.equal(an7d.projects[0].label, 'start');

  const anAll = buildAnalytics(sessions, { range: 'all', nowMs, pricingCatalog: pricing });
  assert.equal(anAll.summary.stepCount, 2);
  assert.equal(anAll.models.length, 2);

  // Verify 12-month stacked breakdown & 98-day calendar heatmap
  assert.equal(an7d.monthly.length, 12);
  const curMonth = an7d.monthly[an7d.monthly.length - 1];
  assert.equal(curMonth.key, '2026-12');
  assert.equal(curMonth.totalTokens, 101000);
  assert.equal(an7d.heatmap.length, 98);
  assert.ok(an7d.heatmap.some((c) => c.totalTokens === 101000 && c.level === 4));

  // Verify 5h & weekly cycle stats
  const cyc = buildCycleStats(
    sessions,
    {
      primary: { windowMinutes: 300, resetsAt: Math.floor((nowMs + 3 * 3600 * 1000) / 1000) },
      secondary: { windowMinutes: 10080, resetsAt: Math.floor((nowMs + 5 * 24 * 3600 * 1000) / 1000) },
    },
    nowMs
  );
  assert.equal(cyc.primary5h.steps, 1);
  assert.equal(cyc.primary5h.totalTokens, 101000);
  assert.equal(cyc.weekly.steps, 1);

  // Verify Markdown & Excel-safe UTF-8 BOM CSV exports
  const fakeTelemetry = {
    generatedAtMs: nowMs,
    settings: { currency: 'USD', fxUsdToCny: 7.25 },
    activeConversation: {
      title: '网速插件',
      projectName: 'start',
      modelLabel: 'gpt-6.1-sol',
      latestTps: 50,
      avgTps: 50,
      latestTtftMs: 1200,
      avgTtftMs: 1200,
      context: { usedTokens: 100000, limitTokens: 475000, ratio: 0.21 },
      totalUsage: { totalTokens: 101000, cacheHitRate: 0.9 },
      totalCostUsd: 0.039,
      totalCacheSavedUsd: 0.171,
    },
    rateLimits: { primary: { usedPercent: 70, remainingPercent: 30 } },
    steps: { items: sessions[0].parsed.steps },
    analytics: an7d,
  };

  const md = exportMarkdownReport(fakeTelemetry);
  assert.ok(md.includes('# Codex 用量与速率监控报告'));
  assert.ok(md.includes('网速插件'));

  const csv = exportStepsCsv(fakeTelemetry);
  assert.ok(csv.startsWith('\uFEFF步骤,时间,代理'));
  assert.ok(csv.includes('gpt-6.1-sol'));
});
