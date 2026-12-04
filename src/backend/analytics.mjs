/**
 * @fileoverview Historical usage analytics aggregator:
 * - Multi-window summary & smooth hourly/daily trend series
 * - 12-month stacked breakdown (uncached input / cached / reasoning / text)
 * - 98-day (14-week) daily calendar heatmap
 * - 3-in-1 rankings (Models / Projects / Sessions) + Client Source breakdown
 * - 5-hour & Weekly quota cycle consumption calculator
 */

const DAY_MS = 24 * 3600 * 1000;

export const ANALYTICS_RANGES = Object.freeze(['today', '1d', '7d', '14d', '30d', 'all']);

export function resolveRangeWindow(range, nowMs = Date.now()) {
  const r = ANALYTICS_RANGES.includes(range) ? range : '7d';
  if (r === 'today') {
    const start = new Date(nowMs);
    start.setHours(0, 0, 0, 0);
    return { range: r, startMs: start.getTime(), endMs: nowMs, bucketMode: 'hour' };
  }
  if (r === '1d') {
    return { range: r, startMs: nowMs - DAY_MS, endMs: nowMs, bucketMode: 'hour' };
  }
  if (r === '7d') {
    return { range: r, startMs: nowMs - 7 * DAY_MS, endMs: nowMs, bucketMode: 'day' };
  }
  if (r === '14d') {
    return { range: r, startMs: nowMs - 14 * DAY_MS, endMs: nowMs, bucketMode: 'day' };
  }
  if (r === '30d') {
    return { range: r, startMs: nowMs - 30 * DAY_MS, endMs: nowMs, bucketMode: 'day' };
  }
  return { range: 'all', startMs: 0, endMs: nowMs, bucketMode: 'day' };
}

function formatBucketKey(tsMs, bucketMode) {
  const d = new Date(tsMs);
  const pad = (v) => String(v).padStart(2, '0');
  const datePart = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  if (bucketMode === 'hour') {
    return { key: `${datePart} ${pad(d.getHours())}:00`, label: `${pad(d.getHours())}:00` };
  }
  return { key: datePart, label: `${pad(d.getMonth() + 1)}/${pad(d.getDate())}` };
}

function formatDateKey(d) {
  const pad = (v) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function formatMonthKey(d) {
  const pad = (v) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

export function buildCycleStats(sessions, rateLimits, nowMs = Date.now()) {
  const computeWindow = (windowMinutes, resetsAtSec) => {
    const winMs = (windowMinutes > 0 ? windowMinutes : 300) * 60 * 1000;
    const resetMs = resetsAtSec > 0 ? (resetsAtSec > 1e12 ? resetsAtSec : resetsAtSec * 1000) : 0;
    const startMs = resetMs > nowMs ? resetMs - winMs : nowMs - winMs;
    let totalTokens = 0;
    let outputTokens = 0;
    let costUsd = 0;
    let steps = 0;
    for (const sess of sessions) {
      const list = sess.parsed?.steps;
      if (!Array.isArray(list)) continue;
      for (const s of list) {
        if (s.timestampMs >= startMs && s.timestampMs <= nowMs + 60_000) {
          totalTokens += s.totalTokens;
          outputTokens += s.outputTokens;
          if (s.costKnown && s.costUsd != null) costUsd += s.costUsd;
          steps += 1;
        }
      }
    }
    return { startMs, totalTokens, outputTokens, costUsd, steps };
  };

  return {
    primary5h: computeWindow(
      rateLimits?.primary?.windowMinutes || 300,
      rateLimits?.primary?.resetsAt || 0
    ),
    weekly: computeWindow(
      rateLimits?.secondary?.windowMinutes || 10080,
      rateLimits?.secondary?.resetsAt || 0
    ),
  };
}

export function buildAnalytics(sessions, {
  range = '7d',
  nowMs = Date.now(),
  pricingCatalog = null,
  modelsCache = null,
  modelNaming = 'short',
} = {}) {
  const win = resolveRangeWindow(range, nowMs);

  let inputTokens = 0;
  let cachedInputTokens = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;
  let textTokens = 0;
  let totalTokens = 0;
  let costUsd = 0;
  let cacheSavedUsd = 0;
  let stepCount = 0;
  let tpsWeightedOut = 0;
  let tpsWeightedMs = 0;
  let ttftSum = 0;
  let ttftCount = 0;

  const activeSessionIds = new Set();
  const buckets = new Map();
  const byModel = new Map();
  const byProject = new Map();
  const bySession = new Map();
  const bySource = new Map();

  // Pre-seed 12 months (ending current month) for monthly stacked bar chart
  const monthlyMap = new Map();
  const nowDate = new Date(nowMs);
  for (let offset = 11; offset >= 0; offset -= 1) {
    const d = new Date(nowDate.getFullYear(), nowDate.getMonth() - offset, 1);
    const key = formatMonthKey(d);
    monthlyMap.set(key, {
      key,
      label: `${d.getMonth() + 1}月`,
      uncachedInput: 0,
      cachedInput: 0,
      reasoning: 0,
      text: 0,
      totalTokens: 0,
      costUsd: 0,
      steps: 0,
    });
  }

  // Pre-seed 98 days (14 full weeks) for calendar heatmap
  const heatmapMap = new Map();
  const todayStart = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
  for (let i = 97; i >= 0; i -= 1) {
    const d = new Date(todayStart.getTime() - i * DAY_MS);
    const key = formatDateKey(d);
    heatmapMap.set(key, {
      key,
      weekday: d.getDay(),
      totalTokens: 0,
      costUsd: 0,
      steps: 0,
      level: 0,
    });
  }

  // Pre-seed continuous trend buckets for smooth area chart
  if (win.bucketMode === 'hour') {
    const startHour = new Date(win.startMs);
    startHour.setMinutes(0, 0, 0);
    for (let t = startHour.getTime(); t <= win.endMs; t += 3600 * 1000) {
      const { key, label } = formatBucketKey(t, 'hour');
      buckets.set(key, { key, label, tsMs: t, totalTokens: 0, outputTokens: 0, costUsd: 0, steps: 0 });
    }
  } else if (win.range !== 'all') {
    const startDay = new Date(win.startMs);
    startDay.setHours(0, 0, 0, 0);
    for (let t = startDay.getTime(); t <= win.endMs; t += DAY_MS) {
      const { key, label } = formatBucketKey(t, 'day');
      buckets.set(key, { key, label, tsMs: t, totalTokens: 0, outputTokens: 0, costUsd: 0, steps: 0 });
    }
  }

  for (const sess of sessions) {
    const steps = sess.parsed?.steps;
    if (!Array.isArray(steps) || steps.length === 0) continue;

    for (const s of steps) {
      // Populate global 12-month & 98-day calendar views regardless of short window
      const stepDate = new Date(s.timestampMs);
      const mBucket = monthlyMap.get(formatMonthKey(stepDate));
      if (mBucket) {
        mBucket.uncachedInput += s.uncachedInputTokens ?? Math.max(0, s.inputTokens - s.cachedInputTokens);
        mBucket.cachedInput += s.cachedInputTokens;
        mBucket.reasoning += s.reasoningTokens;
        mBucket.text += s.textTokens;
        mBucket.totalTokens += s.totalTokens;
        if (s.costKnown && s.costUsd != null) mBucket.costUsd += s.costUsd;
        mBucket.steps += 1;
      }

      const hCell = heatmapMap.get(formatDateKey(stepDate));
      if (hCell) {
        hCell.totalTokens += s.totalTokens;
        if (s.costKnown && s.costUsd != null) hCell.costUsd += s.costUsd;
        hCell.steps += 1;
      }

      if (s.timestampMs < win.startMs || s.timestampMs > win.endMs + 60_000) continue;

      activeSessionIds.add(sess.id);
      stepCount += 1;
      inputTokens += s.inputTokens;
      cachedInputTokens += s.cachedInputTokens;
      outputTokens += s.outputTokens;
      reasoningTokens += s.reasoningTokens;
      textTokens += s.textTokens;
      totalTokens += s.totalTokens;
      if (s.costKnown && s.costUsd != null) costUsd += s.costUsd;
      cacheSavedUsd += s.cacheSavedUsd || 0;

      if (!s.isCompaction) {
        if (s.tps != null && s.tps > 0 && s.genDurationMs > 0 && s.outputTokens > 0) {
          tpsWeightedOut += s.outputTokens;
          tpsWeightedMs += s.genDurationMs;
        }
        if (s.ttftMs != null && s.ttftMs >= 0) {
          ttftSum += s.ttftMs;
          ttftCount += 1;
        }
      }

      // Trend bucket
      const { key, label } = formatBucketKey(s.timestampMs, win.bucketMode);
      let b = buckets.get(key);
      if (!b) {
        b = { key, label, tsMs: s.timestampMs, totalTokens: 0, outputTokens: 0, costUsd: 0, steps: 0 };
        buckets.set(key, b);
      }
      b.totalTokens += s.totalTokens;
      b.outputTokens += s.outputTokens;
      if (s.costKnown && s.costUsd != null) b.costUsd += s.costUsd;
      b.steps += 1;

      // Model ranking
      const mKey = s.model || 'unknown';
      let mEntry = byModel.get(mKey);
      if (!mEntry) {
        mEntry = {
          id: mKey,
          label: pricingCatalog
            ? pricingCatalog.formatModelName(mKey, { naming: modelNaming, modelsCache })
            : mKey,
          steps: 0,
          inputTokens: 0,
          cachedInputTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
          textTokens: 0,
          totalTokens: 0,
          costUsd: 0,
          tpsWeightedOut: 0,
          tpsWeightedMs: 0,
          ttftSum: 0,
          ttftCount: 0,
        };
        byModel.set(mKey, mEntry);
      }
      mEntry.steps += 1;
      mEntry.inputTokens += s.inputTokens;
      mEntry.cachedInputTokens += s.cachedInputTokens;
      mEntry.outputTokens += s.outputTokens;
      mEntry.reasoningTokens += s.reasoningTokens;
      mEntry.textTokens += s.textTokens;
      mEntry.totalTokens += s.totalTokens;
      if (s.costKnown && s.costUsd != null) mEntry.costUsd += s.costUsd;
      if (!s.isCompaction && s.tps != null && s.genDurationMs > 0 && s.outputTokens > 0) {
        mEntry.tpsWeightedOut += s.outputTokens;
        mEntry.tpsWeightedMs += s.genDurationMs;
      }
      if (!s.isCompaction && s.ttftMs != null) { mEntry.ttftSum += s.ttftMs; mEntry.ttftCount += 1; }

      // Project ranking
      const pKey = sess.projectName || '未归类工作区';
      let pEntry = byProject.get(pKey);
      if (!pEntry) {
        pEntry = {
          id: pKey,
          label: pKey,
          cwd: sess.cwd || '',
          sessions: new Set(),
          steps: 0,
          totalTokens: 0,
          outputTokens: 0,
          costUsd: 0,
        };
        byProject.set(pKey, pEntry);
      }
      pEntry.sessions.add(sess.id);
      pEntry.steps += 1;
      pEntry.totalTokens += s.totalTokens;
      pEntry.outputTokens += s.outputTokens;
      if (s.costKnown && s.costUsd != null) pEntry.costUsd += s.costUsd;

      // Session ranking
      let sEntry = bySession.get(sess.id);
      if (!sEntry) {
        sEntry = {
          id: sess.id,
          label: sess.title,
          projectName: sess.projectName,
          model: sess.currentModel,
          steps: 0,
          totalTokens: 0,
          outputTokens: 0,
          costUsd: 0,
          updatedAtMs: sess.updatedAtMs,
        };
        bySession.set(sess.id, sEntry);
      }
      sEntry.steps += 1;
      sEntry.totalTokens += s.totalTokens;
      sEntry.outputTokens += s.outputTokens;
      if (s.costKnown && s.costUsd != null) sEntry.costUsd += s.costUsd;

      // Source breakdown
      const srcKey = sess.sourceLabel || 'Codex';
      let srcEntry = bySource.get(srcKey);
      if (!srcEntry) {
        srcEntry = { id: srcKey, label: srcKey, steps: 0, totalTokens: 0, outputTokens: 0, costUsd: 0 };
        bySource.set(srcKey, srcEntry);
      }
      srcEntry.steps += 1;
      srcEntry.totalTokens += s.totalTokens;
      srcEntry.outputTokens += s.outputTokens;
      if (s.costKnown && s.costUsd != null) srcEntry.costUsd += s.costUsd;
    }
  }

  // Assign 0..4 intensity levels to calendar heatmap
  const heatmap = [...heatmapMap.values()];
  const maxHeat = Math.max(1, ...heatmap.map((c) => c.totalTokens));
  for (const cell of heatmap) {
    if (cell.totalTokens <= 0) cell.level = 0;
    else {
      const r = cell.totalTokens / maxHeat;
      cell.level = r >= 0.72 ? 4 : r >= 0.42 ? 3 : r >= 0.16 ? 2 : 1;
    }
  }

  const trend = [...buckets.values()].sort((a, b) => a.tsMs - b.tsMs);
  const monthly = [...monthlyMap.values()];

  const models = [...byModel.values()]
    .map((m) => ({
      id: m.id,
      label: m.label,
      steps: m.steps,
      inputTokens: m.inputTokens,
      cachedInputTokens: m.cachedInputTokens,
      uncachedInputTokens: Math.max(0, m.inputTokens - m.cachedInputTokens),
      outputTokens: m.outputTokens,
      reasoningTokens: m.reasoningTokens,
      textTokens: m.textTokens,
      totalTokens: m.totalTokens,
      costUsd: m.costUsd,
      cacheHitRate: m.inputTokens > 0 ? m.cachedInputTokens / m.inputTokens : 0,
      avgTps: m.tpsWeightedMs > 0 ? Number((m.tpsWeightedOut / (m.tpsWeightedMs / 1000)).toFixed(1)) : null,
      avgTtftMs: m.ttftCount > 0 ? Math.round(m.ttftSum / m.ttftCount) : null,
      share: totalTokens > 0 ? m.totalTokens / totalTokens : 0,
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens);

  const projects = [...byProject.values()]
    .map((p) => ({
      id: p.id,
      label: p.label,
      cwd: p.cwd,
      sessionCount: p.sessions.size,
      steps: p.steps,
      totalTokens: p.totalTokens,
      outputTokens: p.outputTokens,
      costUsd: p.costUsd,
      share: totalTokens > 0 ? p.totalTokens / totalTokens : 0,
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens)
    .slice(0, 15);

  const topSessions = [...bySession.values()]
    .map((s) => ({
      ...s,
      share: totalTokens > 0 ? s.totalTokens / totalTokens : 0,
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens)
    .slice(0, 20);

  const sources = [...bySource.values()]
    .map((s) => ({
      ...s,
      share: totalTokens > 0 ? s.totalTokens / totalTokens : 0,
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens);

  return {
    range: win.range,
    bucketMode: win.bucketMode,
    summary: {
      sessionCount: activeSessionIds.size,
      stepCount,
      inputTokens,
      cachedInputTokens,
      uncachedInputTokens: Math.max(0, inputTokens - cachedInputTokens),
      outputTokens,
      reasoningTokens,
      textTokens,
      totalTokens,
      cacheHitRate: inputTokens > 0 ? cachedInputTokens / inputTokens : 0,
      costUsd,
      cacheSavedUsd,
      avgTps: tpsWeightedMs > 0 ? Number((tpsWeightedOut / (tpsWeightedMs / 1000)).toFixed(1)) : null,
      avgTtftMs: ttftCount > 0 ? Math.round(ttftSum / ttftCount) : null,
    },
    trend,
    monthly,
    heatmap,
    models,
    projects,
    sessions: topSessions,
    sources,
  };
}
