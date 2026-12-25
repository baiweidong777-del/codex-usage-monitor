/**
 * @fileoverview Historical usage analytics aggregator with v1.5.1 performance engine:
 * - Zero-strong-reference cold history freezing & O(1) window boundary skipping
 * - Isolated multi-range cache & memoized empirical quota burn-rate calibration
 * - Multi-window summary, smooth hourly/daily trend series & 24h per-model congestion radar
 * - 12-month stacked breakdown (uncached input / cached / reasoning / text)
 * - 98-day (14-week) daily calendar heatmap
 * - 3-in-1 rankings (Models / Projects / Sessions) + Client Source breakdown
 */

const DAY_MS = 24 * 3600 * 1000;
const COLD_SETTLE_MS = 60_000;

export const ANALYTICS_RANGES = Object.freeze(['today', '1d', '7d', '14d', '30d', 'all']);

function buildFrozenSessionDigest(sess) {
  const steps = sess?.parsed?.steps;
  if (!Array.isArray(steps) || steps.length === 0) return null;

  let minStepTsMs = Infinity;
  let maxStepTsMs = 0;
  let inputTokens = 0;
  let cachedInputTokens = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;
  let textTokens = 0;
  let totalTokens = 0;
  let costUsd = 0;
  let cacheSavedUsd = 0;
  let tpsWeightedOut = 0;
  let tpsWeightedMs = 0;
  let ttftSum = 0;
  let ttftCount = 0;

  const monthlyMap = new Map();
  const dailyMap = new Map();
  const modelMap = new Map();

  for (let i = 0; i < steps.length; i += 1) {
    const s = steps[i];
    const ts = Number(s.timestampMs || 0);
    if (ts < minStepTsMs) minStepTsMs = ts;
    if (ts > maxStepTsMs) maxStepTsMs = ts;

    const uIn = s.uncachedInputTokens ?? Math.max(0, s.inputTokens - s.cachedInputTokens);
    const cUsd = s.costKnown && s.costUsd != null ? s.costUsd : 0;

    inputTokens += s.inputTokens;
    cachedInputTokens += s.cachedInputTokens;
    outputTokens += s.outputTokens;
    reasoningTokens += s.reasoningTokens;
    textTokens += s.textTokens;
    totalTokens += s.totalTokens;
    costUsd += cUsd;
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

    const stepDate = new Date(ts);
    const mKey = formatMonthKey(stepDate);
    let mb = monthlyMap.get(mKey);
    if (!mb) {
      mb = { uncachedInput: 0, cachedInput: 0, reasoning: 0, text: 0, totalTokens: 0, costUsd: 0, steps: 0 };
      monthlyMap.set(mKey, mb);
    }
    mb.uncachedInput += uIn;
    mb.cachedInput += s.cachedInputTokens;
    mb.reasoning += s.reasoningTokens;
    mb.text += s.textTokens;
    mb.totalTokens += s.totalTokens;
    mb.costUsd += cUsd;
    mb.steps += 1;

    const dKey = formatDateKey(stepDate);
    let db = dailyMap.get(dKey);
    if (!db) {
      const dayLabel = `${stepDate.getMonth() + 1}/${stepDate.getDate()}`;
      db = { key: dKey, label: dayLabel, tsMs: new Date(stepDate.getFullYear(), stepDate.getMonth(), stepDate.getDate()).getTime(), totalTokens: 0, outputTokens: 0, costUsd: 0, steps: 0 };
      dailyMap.set(dKey, db);
    }
    db.totalTokens += s.totalTokens;
    db.outputTokens += s.outputTokens;
    db.costUsd += cUsd;
    db.steps += 1;

    const modKey = s.model || 'unknown';
    let me = modelMap.get(modKey);
    if (!me) {
      me = {
        id: modKey,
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
        hourTtft: null,
      };
      modelMap.set(modKey, me);
    }
    me.steps += 1;
    me.inputTokens += s.inputTokens;
    me.cachedInputTokens += s.cachedInputTokens;
    me.outputTokens += s.outputTokens;
    me.reasoningTokens += s.reasoningTokens;
    me.textTokens += s.textTokens;
    me.totalTokens += s.totalTokens;
    me.costUsd += cUsd;
    if (!s.isCompaction && s.tps != null && s.genDurationMs > 0 && s.outputTokens > 0) {
      me.tpsWeightedOut += s.outputTokens;
      me.tpsWeightedMs += s.genDurationMs;
    }
    if (!s.isCompaction && s.ttftMs != null) {
      me.ttftSum += s.ttftMs;
      me.ttftCount += 1;
      if (!me.hourTtft) me.hourTtft = new Map();
      const h = stepDate.getHours();
      let hb = me.hourTtft.get(h);
      if (!hb) {
        hb = { hour: h, ttftList: [], steps: 0, slowCount: 0 };
        me.hourTtft.set(h, hb);
      }
      hb.ttftList.push(s.ttftMs);
      hb.steps += 1;
      if (s.ttftMs >= 8000) hb.slowCount += 1;
    }
  }

  // Convert Maps to compact arrays (zero references to original session/steps objects)
  const models = [...modelMap.values()].map((m) => ({
    ...m,
    hourTtft: m.hourTtft ? [...m.hourTtft.values()] : [],
  }));

  return {
    sessionId: String(sess.id),
    minStepTsMs: Number.isFinite(minStepTsMs) ? minStepTsMs : 0,
    maxStepTsMs,
    stepCount: steps.length,
    totals: {
      inputTokens,
      cachedInputTokens,
      outputTokens,
      reasoningTokens,
      textTokens,
      totalTokens,
      costUsd,
      cacheSavedUsd,
      tpsWeightedOut,
      tpsWeightedMs,
      ttftSum,
      ttftCount,
    },
    monthlyBuckets: [...monthlyMap.entries()],
    dailyCells: [...dailyMap.values()],
    models,
  };
}

export class AnalyticsCache {
  constructor({ maxRangeEntries = 12 } = {}) {
    this.maxRangeEntries = maxRangeEntries;
    this.frozenBySession = new Map(); // sessionId -> { sig, digest }
    this.rangeResults = new Map(); // cacheKey -> result
    this.quotaMemo = { key: '', value: null };
    this.stats = {
      rangeHits: 0,
      rangeMisses: 0,
      quotaHits: 0,
      quotaMisses: 0,
      frozenFoldHits: 0,
      boundarySkipHits: 0,
    };
  }

  getOrFreeze(sess, nowMs) {
    const steps = sess?.parsed?.steps;
    if (!Array.isArray(steps) || steps.length === 0) return null;
    const lastTs = Number(steps[steps.length - 1]?.timestampMs || 0);
    const sig = `${steps.length}:${sess.updatedAtMs || 0}:${lastTs}`;
    const existing = this.frozenBySession.get(sess.id);
    if (existing && existing.sig === sig) {
      return existing.digest;
    }
    // Freeze once session is idle and settled (> 60s old)
    if (!sess.isRunning && nowMs - Math.max(sess.updatedAtMs || 0, lastTs) >= COLD_SETTLE_MS) {
      const digest = buildFrozenSessionDigest(sess);
      if (digest) {
        this.frozenBySession.set(sess.id, { sig, digest });
        return digest;
      }
    }
    return null;
  }

  pruneStaleSessions(activeIds) {
    if (this.frozenBySession.size <= activeIds.size + 32) return;
    for (const id of this.frozenBySession.keys()) {
      if (!activeIds.has(id)) this.frozenBySession.delete(id);
    }
  }

  computeSessionsFingerprint(sessions) {
    let totalSteps = 0;
    let maxUpdated = 0;
    let activeCount = 0;
    let hash = 2166136261;
    for (let i = 0; i < sessions.length; i += 1) {
      const s = sessions[i];
      const sc = s.parsed?.stepCount || s.parsed?.steps?.length || 0;
      const upd = Number(s.updatedAtMs || 0);
      totalSteps += sc;
      if (upd > maxUpdated) maxUpdated = upd;
      if (s.isRunning) activeCount += 1;
      const mix = ((sc * 31) ^ (upd & 0xfffffff) ^ (s.isRunning ? 1 : 0)) >>> 0;
      hash = Math.imul(hash ^ mix, 16777619) >>> 0;
    }
    return `${sessions.length}:${totalSteps}:${maxUpdated}:${activeCount}:${hash}`;
  }

  getCachedRange(key) {
    const hit = this.rangeResults.get(key);
    if (!hit) {
      this.stats.rangeMisses += 1;
      return null;
    }
    // LRU touch
    this.rangeResults.delete(key);
    this.rangeResults.set(key, hit);
    this.stats.rangeHits += 1;
    return hit;
  }

  setCachedRange(key, value) {
    if (this.rangeResults.has(key)) this.rangeResults.delete(key);
    this.rangeResults.set(key, value);
    while (this.rangeResults.size > this.maxRangeEntries) {
      const oldest = this.rangeResults.keys().next().value;
      this.rangeResults.delete(oldest);
    }
  }

  getQuotaRateEstimate(sessions, rateLimits, cycleStats, opts = {}) {
    let evCount = 0;
    let lastEvTs = 0;
    let stepTotal = 0;
    for (const sess of sessions || []) {
      const evs = sess.parsed?.rateLimitEvents;
      if (Array.isArray(evs) && evs.length) {
        evCount += evs.length;
        const t = Number(evs[evs.length - 1]?.tsMs || 0);
        if (t > lastEvTs) lastEvTs = t;
      }
      stepTotal += sess.parsed?.steps?.length || 0;
    }
    const fmtKey = JSON.stringify(opts.modelFmtOpts || opts.modelNaming || 'short');
    const key = [
      evCount,
      lastEvTs,
      stepTotal,
      rateLimits?.primary?.usedPercent ?? '',
      rateLimits?.secondary?.usedPercent ?? '',
      cycleStats?.primary5h?.steps ?? 0,
      cycleStats?.weekly?.steps ?? 0,
      fmtKey,
    ].join('|');

    if (this.quotaMemo.key === key && this.quotaMemo.value) {
      this.stats.quotaHits += 1;
      return this.quotaMemo.value;
    }
    this.stats.quotaMisses += 1;
    const value = buildQuotaRateEstimate(sessions, rateLimits, cycleStats, opts);
    this.quotaMemo = { key, value };
    return value;
  }

  clear() {
    this.frozenBySession.clear();
    this.rangeResults.clear();
    this.quotaMemo = { key: '', value: null };
  }

  getStats() {
    return {
      frozenSessions: this.frozenBySession.size,
      cachedRanges: this.rangeResults.size,
      ...this.stats,
    };
  }
}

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
  const computeWindow = (windowMinutes, resetsAtSec, usedPercent = null) => {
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
    const pct = Number(usedPercent);
    const hasRatio = Number.isFinite(pct) && pct > 0;
    const eqFullUsd = hasRatio && costUsd > 0 ? Number((costUsd / (pct / 100)).toFixed(2)) : null;
    const eqFullTokens = hasRatio && totalTokens > 0 ? Math.round(totalTokens / (pct / 100)) : null;
    return { startMs, totalTokens, outputTokens, costUsd, steps, eqFullUsd, eqFullTokens };
  };

  return {
    primary5h: computeWindow(
      rateLimits?.primary?.windowMinutes || 300,
      rateLimits?.primary?.resetsAt || 0,
      rateLimits?.primary?.usedPercent
    ),
    weekly: computeWindow(
      rateLimits?.secondary?.windowMinutes || 10080,
      rateLimits?.secondary?.resetsAt || 0,
      rateLimits?.secondary?.usedPercent
    ),
  };
}

/**
 * Compute empirical per-model and pool-wide quota burn-rate estimates (%/$),
 * relative multipliers (1.0x / 2.5x ...), and equivalent full-pool USD + Token
 * capacities from rollout `rate_limits` delta sequences (with cycle-ratio fallback).
 */
export function buildQuotaRateEstimate(
  sessions,
  rateLimits,
  cycleStats,
  { pricingCatalog = null, modelsCache = null, modelNaming = 'short', modelFmtOpts = null } = {}
) {
  const allEvents = [];
  const allSteps = [];

  for (const sess of sessions || []) {
    const evs = sess.parsed?.rateLimitEvents;
    if (Array.isArray(evs)) {
      for (const ev of evs) {
        if (ev && Number(ev.tsMs) > 0) allEvents.push(ev);
      }
    }
    const steps = sess.parsed?.steps;
    if (Array.isArray(steps)) {
      for (const s of steps) {
        if (s && Number(s.timestampMs) > 0 && (s.totalTokens > 0 || (s.costKnown && s.costUsd > 0))) {
          allSteps.push(s);
        }
      }
    }
  }

  allEvents.sort((a, b) => a.tsMs - b.tsMs);
  allSteps.sort((a, b) => a.timestampMs - b.timestampMs);

  // Build prefix sums over sorted steps for fast interval aggregation
  const stepCount = allSteps.length;
  function lowerBound(tsMs) {
    let lo = 0;
    let hi = stepCount;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (allSteps[mid].timestampMs <= tsMs) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function sumStepsInInterval(fromTsMs, toTsMs) {
    const startIdx = lowerBound(fromTsMs);
    let costUsd = 0;
    let totalTokens = 0;
    let steps = 0;
    const byModelCost = new Map();
    const byModelTokens = new Map();
    for (let i = startIdx; i < stepCount; i += 1) {
      const s = allSteps[i];
      if (s.timestampMs > toTsMs) break;
      const mKey = String(s.model || 'unknown').trim() || 'unknown';
      const c = s.costKnown && Number.isFinite(s.costUsd) && s.costUsd > 0 ? s.costUsd : 0;
      const tok = Math.max(0, Number(s.totalTokens) || 0);
      costUsd += c;
      totalTokens += tok;
      steps += 1;
      byModelCost.set(mKey, (byModelCost.get(mKey) || 0) + c);
      byModelTokens.set(mKey, (byModelTokens.get(mKey) || 0) + tok);
    }
    return { costUsd, totalTokens, steps, byModelCost, byModelTokens };
  }

  const createAcc = () => ({ deltaPct: 0, costUsd: 0, tokens: 0, samples: 0 });
  const pool5h = createAcc();
  const poolWk = createAcc();
  const modelMap = new Map();
  const getModelBucket = (modelId) => {
    let entry = modelMap.get(modelId);
    if (!entry) {
      entry = { modelId, w5h: createAcc(), wWk: createAcc() };
      modelMap.set(modelId, entry);
    }
    return entry;
  };

  let anchor5h = null;
  let anchorWk = null;

  // Check if any competing model had steps during or right after this tick interval (prevents concurrent cross-attribution)
  function hasConcurrentOtherModel(dominantModel, fromTsMs, toTsMs) {
    const padStart = lowerBound(fromTsMs);
    const padEnd = toTsMs + 15_000;
    for (let i = padStart; i < stepCount; i += 1) {
      const s = allSteps[i];
      if (s.timestampMs > padEnd) break;
      const mKey = String(s.model || 'unknown').trim() || 'unknown';
      if (mKey !== 'unknown' && mKey !== dominantModel) {
        return true;
      }
    }
    return false;
  }

  const recordTransition = (windowKind, anchor, currTs, currUsed, currReset) => {
    if (currUsed == null || !Number.isFinite(currUsed)) return anchor;
    if (!anchor) return { tsMs: currTs, used: currUsed, resetsAt: currReset || 0 };

    const hasResets = anchor.resetsAt > 0 && currReset > 0;
    const isNewCycle = hasResets
      ? currReset - anchor.resetsAt > 180
      : currUsed + 10 < anchor.used;
    const isStaleCycle = hasResets && anchor.resetsAt - currReset > 180;

    if (isStaleCycle) {
      // Stale event from a previous reset cycle reported late
      return anchor;
    }
    if (isNewCycle) {
      return { tsMs: currTs, used: currUsed, resetsAt: currReset || 0 };
    }
    if (currUsed <= anchor.used) {
      // Same reset cycle: ignore flat or out-of-order lower readings from concurrent threads
      return anchor;
    }

    const deltaPct = currUsed - anchor.used;
    const dtMs = currTs - anchor.tsMs;
    const maxGapMs = windowKind === '5h' ? 6 * 3600 * 1000 : 72 * 3600 * 1000;
    if (deltaPct > 0 && deltaPct <= 30 && dtMs > 0 && dtMs <= maxGapMs) {
      const iv = sumStepsInInterval(anchor.tsMs, currTs);
      if (iv.steps > 0 && iv.costUsd >= 0.02 && iv.totalTokens >= 10_000) {
        const poolAcc = windowKind === '5h' ? pool5h : poolWk;
        poolAcc.deltaPct += deltaPct;
        poolAcc.costUsd += iv.costUsd;
        poolAcc.tokens += iv.totalTokens;
        poolAcc.samples += 1;

        // Attribute to single model when one model accounts for >= 85% of interval cost
        // and no other model overlapped near the tick boundary
        let topModel = '';
        let topCost = 0;
        for (const [mId, mCost] of iv.byModelCost.entries()) {
          if (mCost > topCost) {
            topCost = mCost;
            topModel = mId;
          }
        }
        if (
          topModel &&
          topModel !== 'unknown' &&
          topCost / iv.costUsd >= 0.85 &&
          !hasConcurrentOtherModel(topModel, anchor.tsMs, currTs)
        ) {
          const mb = getModelBucket(topModel);
          const mAcc = windowKind === '5h' ? mb.w5h : mb.wWk;
          mAcc.deltaPct += deltaPct;
          mAcc.costUsd += iv.costUsd;
          mAcc.tokens += iv.totalTokens;
          mAcc.samples += 1;
        }
      }
    }
    return { tsMs: currTs, used: currUsed, resetsAt: currReset || anchor.resetsAt };
  };

  for (const ev of allEvents) {
    anchor5h = recordTransition('5h', anchor5h, ev.tsMs, ev.pUsed, ev.pReset);
    anchorWk = recordTransition('weekly', anchorWk, ev.tsMs, ev.sUsed, ev.sReset);
  }

  const deriveMetrics = (acc, minSamples = 1) => {
    if (!acc || acc.samples < minSamples || acc.deltaPct <= 0 || acc.costUsd <= 0) {
      return { ratePctPerUsd: null, eqFullUsd: null, eqFullTokens: null, samples: acc?.samples || 0 };
    }
    const ratePctPerUsd = acc.deltaPct / acc.costUsd;
    const eqFullUsd = 100 / ratePctPerUsd;
    const eqFullTokens = acc.tokens > 0 ? Math.round(100 / (acc.deltaPct / acc.tokens)) : null;
    return {
      ratePctPerUsd: Number(ratePctPerUsd.toFixed(3)),
      eqFullUsd: Number(eqFullUsd.toFixed(1)),
      eqFullTokens,
      samples: acc.samples,
    };
  };

  // Per-model empirical burn rates (require >= 2 clean samples per model window to filter quantization noise)
  const models = [];
  for (const entry of modelMap.values()) {
    const m5 = deriveMetrics(entry.w5h, 2);
    const mw = deriveMetrics(entry.wWk, 2);
    if (m5.ratePctPerUsd == null && mw.ratePctPerUsd == null) continue;
    const displayName = pricingCatalog
      ? pricingCatalog.formatModelName(entry.modelId, {
          naming: modelNaming,
          ...(modelFmtOpts || {}),
          modelsCache,
        })
      : entry.modelId;
    models.push({
      modelId: entry.modelId,
      model: displayName,
      multiplier: null,
      rate5hPctPerUsd: m5.ratePctPerUsd,
      rateWeeklyPctPerUsd: mw.ratePctPerUsd,
      eqFull5hUsd: m5.eqFullUsd,
      eqFullWeeklyUsd: mw.eqFullUsd,
      eqFull5hTokens: m5.eqFullTokens,
      eqFullWeeklyTokens: mw.eqFullTokens,
      samples5h: m5.samples,
      samplesWeekly: mw.samples,
      samples: Math.max(m5.samples, mw.samples),
    });
  }

  // Relative multiplier normalized against the lowest-burn model (matching Antigravity 1.0x baseline)
  if (models.length >= 2) {
    const allHave5h = models.every((m) => m.rate5hPctPerUsd != null && m.rate5hPctPerUsd > 0);
    const allHaveWk = models.every((m) => m.rateWeeklyPctPerUsd != null && m.rateWeeklyPctPerUsd > 0);
    const basisList = allHave5h
      ? models.map((m) => m.rate5hPctPerUsd)
      : allHaveWk
        ? models.map((m) => m.rateWeeklyPctPerUsd)
        : models.map((m) => m.rate5hPctPerUsd ?? m.rateWeeklyPctPerUsd ?? 0);
    const positive = basisList.filter((v) => v > 0);
    const minBasis = positive.length ? Math.min(...positive) : 0;
    if (minBasis > 0) {
      for (let i = 0; i < models.length; i += 1) {
        if (basisList[i] > 0) {
          models[i].multiplier = Number((basisList[i] / minBasis).toFixed(1));
        }
      }
    }
  }

  models.sort(
    (a, b) =>
      (b.multiplier ?? 0) - (a.multiplier ?? 0) ||
      (b.rate5hPctPerUsd ?? b.rateWeeklyPctPerUsd ?? 0) -
        (a.rate5hPctPerUsd ?? a.rateWeeklyPctPerUsd ?? 0) ||
      b.samples - a.samples ||
      a.model.localeCompare(b.model)
  );

  // Pool-wide fallback: prefer empirical transitions, fall back to current-cycle ratio
  const emp5h = deriveMetrics(pool5h);
  const empWk = deriveMetrics(poolWk);

  const p5Used = Number(rateLimits?.primary?.usedPercent);
  const cyc5Cost = Number(cycleStats?.primary5h?.costUsd) || 0;
  const cyc5Tok = Number(cycleStats?.primary5h?.totalTokens) || 0;
  const hasCyc5 = Number.isFinite(p5Used) && p5Used > 0 && cyc5Cost > 0;

  const wkUsed = Number(rateLimits?.secondary?.usedPercent);
  const cycWkCost = Number(cycleStats?.weekly?.costUsd) || 0;
  const cycWkTok = Number(cycleStats?.weekly?.totalTokens) || 0;
  const hasCycWk = Number.isFinite(wkUsed) && wkUsed > 0 && cycWkCost > 0;

  const rate5hPctPerUsd =
    emp5h.ratePctPerUsd ?? (hasCyc5 ? Number((p5Used / cyc5Cost).toFixed(3)) : null);
  const eqFull5hUsd =
    emp5h.eqFullUsd ?? (hasCyc5 ? Number((cyc5Cost / (p5Used / 100)).toFixed(1)) : null);
  const eqFull5hTokens =
    emp5h.eqFullTokens ?? (hasCyc5 && cyc5Tok > 0 ? Math.round(cyc5Tok / (p5Used / 100)) : null);
  const source5h = emp5h.ratePctPerUsd != null ? 'empirical' : hasCyc5 ? 'cycle_ratio' : null;

  const rateWeeklyPctPerUsd =
    empWk.ratePctPerUsd ?? (hasCycWk ? Number((wkUsed / cycWkCost).toFixed(3)) : null);
  const eqFullWeeklyUsd =
    empWk.eqFullUsd ?? (hasCycWk ? Number((cycWkCost / (wkUsed / 100)).toFixed(1)) : null);
  const eqFullWeeklyTokens =
    empWk.eqFullTokens ?? (hasCycWk && cycWkTok > 0 ? Math.round(cycWkTok / (wkUsed / 100)) : null);
  const sourceWeekly = empWk.ratePctPerUsd != null ? 'empirical' : hasCycWk ? 'cycle_ratio' : null;

  return {
    rate5hPctPerUsd,
    rateWeeklyPctPerUsd,
    eqFull5hUsd,
    eqFullWeeklyUsd,
    eqFull5hTokens,
    eqFullWeeklyTokens,
    samples5h: emp5h.samples,
    samplesWeekly: empWk.samples,
    source5h,
    sourceWeekly,
    isPreliminary5h: source5h === 'cycle_ratio',
    isPreliminaryWeekly: sourceWeekly === 'cycle_ratio',
    models,
  };
}

function medianOf(arr) {
  if (!arr || arr.length === 0) return null;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = sorted.length >>> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

export function buildAnalytics(sessions, {
  range = '7d',
  nowMs = Date.now(),
  pricingCatalog = null,
  modelsCache = null,
  modelNaming = 'short',
  modelFmtOpts = null,
  visibleModules = null,
  cache = null,
} = {}) {
  const win = resolveRangeWindow(range, nowMs);
  const modSet = Array.isArray(visibleModules) ? new Set(visibleModules) : null;
  const needCongestion = !modSet || modSet.has('congestion');
  const needMonthly = !modSet || modSet.has('monthly');
  const needRankings = !modSet || modSet.has('rankings');
  const needSources = !modSet || modSet.has('sources');

  // Multi-range isolated cache lookup (avoids recomputing unchanged ranges when toggling 7d/30d/all)
  let rangeCacheKey = '';
  if (cache && typeof cache.getCachedRange === 'function') {
    const nowDateTmp = new Date(nowMs);
    const timeQuantum = win.bucketMode === 'hour'
      ? `${formatDateKey(nowDateTmp)}T${nowDateTmp.getHours()}`
      : formatDateKey(nowDateTmp);
    const modKey = modSet ? [...modSet].sort().join(',') : '*';
    const fmtKey = JSON.stringify(modelFmtOpts || modelNaming || 'short');
    const sessFp = cache.computeSessionsFingerprint(sessions);
    rangeCacheKey = `${win.range}|${timeQuantum}|${modKey}|${fmtKey}|${sessFp}`;
    const cachedRes = cache.getCachedRange(rangeCacheKey);
    if (cachedRes) return cachedRes;
  }

  const congestionByModel = new Map();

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

  const seenSessionIds = cache ? new Set() : null;

  for (const sess of sessions) {
    if (seenSessionIds && sess?.id) seenSessionIds.add(sess.id);
    const steps = sess.parsed?.steps;
    if (!Array.isArray(steps) || steps.length === 0) continue;

    // Fast-path: use frozen zero-strong-reference cold session digest when available
    const digest = cache && typeof cache.getOrFreeze === 'function' ? cache.getOrFreeze(sess, nowMs) : null;
    if (digest) {
      // 1) Merge compact monthly & heatmap buckets in O(active days) instead of O(steps)
      for (const [mKey, mb] of digest.monthlyBuckets) {
        const dst = monthlyMap.get(mKey);
        if (dst) {
          dst.uncachedInput += mb.uncachedInput;
          dst.cachedInput += mb.cachedInput;
          dst.reasoning += mb.reasoning;
          dst.text += mb.text;
          dst.totalTokens += mb.totalTokens;
          dst.costUsd += mb.costUsd;
          dst.steps += mb.steps;
        }
      }
      for (const dc of digest.dailyCells) {
        const hCell = heatmapMap.get(dc.key);
        if (hCell) {
          hCell.totalTokens += dc.totalTokens;
          hCell.costUsd += dc.costUsd;
          hCell.steps += dc.steps;
        }
      }

      // 2) O(1) window boundary pruning: completely outside active range
      if (digest.maxStepTsMs < win.startMs || digest.minStepTsMs > win.endMs + 60_000) {
        cache.stats.boundarySkipHits += 1;
        continue;
      }

      // 3) O(models + days) whole-session fold when cold session lies completely inside a daily window
      if (win.bucketMode === 'day' && digest.minStepTsMs >= win.startMs && digest.maxStepTsMs <= win.endMs + 60_000) {
        cache.stats.frozenFoldHits += 1;
        const dt = digest.totals;
        activeSessionIds.add(sess.id);
        stepCount += digest.stepCount;
        inputTokens += dt.inputTokens;
        cachedInputTokens += dt.cachedInputTokens;
        outputTokens += dt.outputTokens;
        reasoningTokens += dt.reasoningTokens;
        textTokens += dt.textTokens;
        totalTokens += dt.totalTokens;
        costUsd += dt.costUsd;
        cacheSavedUsd += dt.cacheSavedUsd;
        tpsWeightedOut += dt.tpsWeightedOut;
        tpsWeightedMs += dt.tpsWeightedMs;
        ttftSum += dt.ttftSum;
        ttftCount += dt.ttftCount;

        for (const dc of digest.dailyCells) {
          let b = buckets.get(dc.key);
          if (!b) {
            b = { key: dc.key, label: dc.label, tsMs: dc.tsMs, totalTokens: 0, outputTokens: 0, costUsd: 0, steps: 0 };
            buckets.set(dc.key, b);
          }
          b.totalTokens += dc.totalTokens;
          b.outputTokens += dc.outputTokens;
          b.costUsd += dc.costUsd;
          b.steps += dc.steps;
        }

        for (const dm of digest.models) {
          let mEntry = byModel.get(dm.id);
          if (!mEntry) {
            mEntry = {
              id: dm.id,
              label: pricingCatalog
                ? pricingCatalog.formatModelName(dm.id, { naming: modelNaming, ...(modelFmtOpts || {}), modelsCache })
                : dm.id,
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
            byModel.set(dm.id, mEntry);
          }
          mEntry.steps += dm.steps;
          mEntry.inputTokens += dm.inputTokens;
          mEntry.cachedInputTokens += dm.cachedInputTokens;
          mEntry.outputTokens += dm.outputTokens;
          mEntry.reasoningTokens += dm.reasoningTokens;
          mEntry.textTokens += dm.textTokens;
          mEntry.totalTokens += dm.totalTokens;
          mEntry.costUsd += dm.costUsd;
          mEntry.tpsWeightedOut += dm.tpsWeightedOut;
          mEntry.tpsWeightedMs += dm.tpsWeightedMs;
          mEntry.ttftSum += dm.ttftSum;
          mEntry.ttftCount += dm.ttftCount;

          if (needCongestion && dm.hourTtft.length > 0) {
            let cMod = congestionByModel.get(dm.id);
            if (!cMod) {
              cMod = {
                id: dm.id,
                label: mEntry.label,
                allTtft: [],
                hours: Array.from({ length: 24 }, (_, h) => ({ hour: h, ttftList: [], steps: 0, slowCount: 0 })),
              };
              congestionByModel.set(dm.id, cMod);
            }
            for (const hb of dm.hourTtft) {
              const target = cMod.hours[hb.hour];
              for (let k = 0; k < hb.ttftList.length; k += 1) {
                const tv = hb.ttftList[k];
                cMod.allTtft.push(tv);
                target.ttftList.push(tv);
              }
              target.steps += hb.steps;
              target.slowCount += hb.slowCount;
            }
          }
        }

        const pKey = sess.projectName || '未归类工作区';
        let pEntry = byProject.get(pKey);
        if (!pEntry) {
          pEntry = { id: pKey, label: pKey, cwd: sess.cwd || '', sessions: new Set(), steps: 0, totalTokens: 0, outputTokens: 0, costUsd: 0 };
          byProject.set(pKey, pEntry);
        }
        pEntry.sessions.add(sess.id);
        pEntry.steps += digest.stepCount;
        pEntry.totalTokens += dt.totalTokens;
        pEntry.outputTokens += dt.outputTokens;
        pEntry.costUsd += dt.costUsd;

        bySession.set(sess.id, {
          id: sess.id,
          label: sess.title,
          projectName: sess.projectName,
          model: sess.currentModel,
          steps: digest.stepCount,
          totalTokens: dt.totalTokens,
          outputTokens: dt.outputTokens,
          costUsd: dt.costUsd,
          updatedAtMs: sess.updatedAtMs,
        });

        const srcKey = sess.sourceLabel || 'Codex';
        let srcEntry = bySource.get(srcKey);
        if (!srcEntry) {
          srcEntry = { id: srcKey, label: srcKey, steps: 0, totalTokens: 0, outputTokens: 0, costUsd: 0 };
          bySource.set(srcKey, srcEntry);
        }
        srcEntry.steps += digest.stepCount;
        srcEntry.totalTokens += dt.totalTokens;
        srcEntry.outputTokens += dt.outputTokens;
        srcEntry.costUsd += dt.costUsd;
        continue;
      }
    }

    for (const s of steps) {
      // Populate global 12-month & 98-day calendar views (skip if already folded from frozen digest)
      if (!digest) {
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
            ? pricingCatalog.formatModelName(mKey, { naming: modelNaming, ...(modelFmtOpts || {}), modelsCache })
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
      if (!s.isCompaction && s.ttftMs != null) {
        mEntry.ttftSum += s.ttftMs;
        mEntry.ttftCount += 1;
        if (needCongestion) {
          let cMod = congestionByModel.get(mKey);
          if (!cMod) {
            cMod = {
              id: mKey,
              label: mEntry.label,
              allTtft: [],
              hours: Array.from({ length: 24 }, (_, h) => ({ hour: h, ttftList: [], steps: 0, slowCount: 0 })),
            };
            congestionByModel.set(mKey, cMod);
          }
          const h = new Date(s.timestampMs).getHours();
          cMod.allTtft.push(s.ttftMs);
          cMod.hours[h].ttftList.push(s.ttftMs);
          cMod.hours[h].steps += 1;
          if (s.ttftMs >= 8000) cMod.hours[h].slowCount += 1;
        }
      }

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

  const sources = needSources
    ? [...bySource.values()]
        .map((s) => ({
          ...s,
          share: totalTokens > 0 ? s.totalTokens / totalTokens : 0,
        }))
        .sort((a, b) => b.totalTokens - a.totalTokens)
    : [];

  // Per-Model Hourly Congestion Radar (P50 TTFT baseline + hourly ratio + slow-TTFT rate)
  let congestionRadar = { models: [], peakHour: null, quietHour: null, overallP50Ms: null };
  if (needCongestion && congestionByModel.size > 0) {
    const allTtftGlobal = [];
    const hourAgg = Array.from({ length: 24 }, (_, h) => ({ hour: h, ratioSum: 0, weight: 0 }));
    const radarModels = [...congestionByModel.values()]
      .filter((m) => m.allTtft.length >= 2)
      .sort((a, b) => b.allTtft.length - a.allTtft.length)
      .slice(0, 6)
      .map((m) => {
        for (const v of m.allTtft) allTtftGlobal.push(v);
        const baselineMs = Math.max(400, medianOf(m.allTtft) || 1000);
        const cells = m.hours.map((hb) => {
          if (hb.steps === 0) {
            return { hour: hb.hour, steps: 0, p50TtftMs: null, ratio: null, slowRate: 0, level: 0 };
          }
          const p50 = medianOf(hb.ttftList) || baselineMs;
          const ratio = Number((p50 / baselineMs).toFixed(2));
          const slowRate = Number((hb.slowCount / hb.steps).toFixed(2));
          let level = 1;
          if (ratio >= 2.0 || slowRate >= 0.35) level = 4;
          else if (ratio >= 1.45 || slowRate >= 0.2) level = 3;
          else if (ratio >= 1.15) level = 2;
          hourAgg[hb.hour].ratioSum += ratio * hb.steps;
          hourAgg[hb.hour].weight += hb.steps;
          return { hour: hb.hour, steps: hb.steps, p50TtftMs: p50, ratio, slowRate, level };
        });
        return {
          id: m.id,
          label: m.label,
          sampleCount: m.allTtft.length,
          baselineTtftMs: baselineMs,
          cells,
        };
      });

    const activeHours = hourAgg
      .filter((h) => h.weight > 0)
      .map((h) => ({ hour: h.hour, avgRatio: h.ratioSum / h.weight, weight: h.weight }));
    activeHours.sort((a, b) => b.avgRatio - a.avgRatio);
    congestionRadar = {
      models: radarModels,
      peakHour: activeHours.length ? activeHours[0].hour : null,
      quietHour: activeHours.length ? activeHours[activeHours.length - 1].hour : null,
      overallP50Ms: medianOf(allTtftGlobal),
    };
  }

  if (cache && seenSessionIds) {
    cache.pruneStaleSessions(seenSessionIds);
  }

  const result = {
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
    monthly: needMonthly ? monthly : [],
    heatmap,
    congestionRadar,
    models: needRankings ? models : [],
    projects: needRankings ? projects : [],
    sessions: needRankings ? topSessions : [],
    sources,
  };

  if (cache && rangeCacheKey) {
    cache.setCachedRange(rangeCacheKey, result);
  }
  return result;
}
