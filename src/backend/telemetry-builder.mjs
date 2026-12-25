/**
 * @fileoverview Assembles the complete telemetry snapshot consumed by the Overlay Capsule,
 * Composer Bar, Hover Quick-View, 4-Tab Panel, Standalone Web UI, and CLI StatusLine.
 * v1.5.0: adds 5-cause single-step Prompt Cache Miss Attribution, By-Turn Rollup view,
 * Prompt Cache TTL Expiry state, Quota Pace Marker & Depletion Forecast, and full model display rules.
 */

import { PLUGIN_VERSION } from '../shared/constants.mjs';
import { buildAnalytics, buildCycleStats, buildQuotaRateEstimate } from './analytics.mjs';

const CACHE_MISS_LABELS = Object.freeze({
  compaction: '上下文压缩重建',
  model_switch: '模型/档位切换',
  ttl_expired: '缓存 TTL 过期',
  prefix_changed: '输入前缀变更',
  upstream_miss: '上游缓存未命中',
});

function buildModelFmtOpts(settings) {
  return {
    naming: settings?.modelNaming || 'short',
    modelDisplayBase: settings?.modelDisplayBase || '',
    modelCodeMode: settings?.modelCodeMode || 'off',
    hideVendorPrefix: Boolean(settings?.hideVendorPrefix),
    hideReasoningEffort: Boolean(settings?.hideReasoningEffort),
  };
}

function isGenericNewChatTitle(title) {
  const lower = String(title || '').trim().toLowerCase();
  return !lower || ['codex', 'chatgpt', '新聊天', 'new chat', 'new thread', '新对话'].includes(lower);
}

function buildPendingNewConversation({ threadId = '', title = '', nowMs = Date.now(), settings = {} } = {}) {
  const ttlMs = Math.max(60_000, (Number(settings?.promptCacheTtlMinutes) || 5) * 60_000);
  const warnBeforeMs = Math.max(10_000, (Number(settings?.promptCacheWarnBeforeSec) || 60) * 1000);
  return {
    id: threadId || 'pending-new-session',
    title: title && !isGenericNewChatTitle(title) ? title : '新聊天',
    projectName: '等待首条消息',
    cwd: '',
    sourceKind: 'desktop',
    sourceLabel: 'Codex 桌面端',
    isPendingNew: true,
    isRunning: false,
    activePhase: 'idle',
    activeTurnStartedMs: 0,
    updatedAtMs: nowMs,
    compactionCount: 0,
    model: '',
    effort: '',
    modelLabel: '新会话',
    stepCount: 0,
    latestTps: null,
    streamTps: null,
    fullRequestTps: null,
    avgTps: null,
    latestTtftMs: null,
    isFallbackTtft: false,
    avgTtftMs: null,
    latestStepCostUsd: null,
    totalCostKnown: true,
    totalCostUsd: 0,
    totalCacheSavedUsd: 0,
    totalUsage: {
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      textTokens: 0,
      totalTokens: 0,
      cacheHitRate: 0,
    },
    context: {
      usedTokens: 0,
      limitTokens: 272000,
      ratio: 0,
      cachedTokens: 0,
      uncachedTokens: 0,
      cacheHitRate: 0,
      channels: [],
    },
    promptCacheState: {
      status: 'idle',
      eligible: false,
      skipped: false,
      contextPct: 0,
      lastStepAtMs: 0,
      ttlMs,
      expiresAtMs: 0,
      remainingMs: 0,
      warnBeforeMs,
    },
    subagents: [],
  };
}

function pickActiveSession(
  sessions,
  {
    selectedSessionId = '',
    hostTitle = '',
    hostThreadId = '',
    hostUrlThreadId = '',
    isPendingNewSession = false,
  } = {}
) {
  if (selectedSessionId) {
    const exact = sessions.find((s) => s.id === selectedSessionId);
    if (exact) return { session: exact, pendingNew: false };
  }

  // Isolate newly opened blank Desktop chat instead of bleeding the previous conversation's metrics
  if (hostUrlThreadId) {
    const byUrl = sessions.find((s) => s.id === hostUrlThreadId);
    if (byUrl) {
      if ((byUrl.parsed?.stepCount || 0) === 0 && !byUrl.isRunning) {
        return { session: null, pendingNew: true, pendingThreadId: hostUrlThreadId, pendingTitle: byUrl.title };
      }
      return { session: byUrl, pendingNew: false };
    }
    return { session: null, pendingNew: true, pendingThreadId: hostUrlThreadId, pendingTitle: hostTitle };
  }

  if (isPendingNewSession) {
    return { session: null, pendingNew: true, pendingThreadId: '', pendingTitle: hostTitle };
  }

  const nonEmpty = sessions.filter((s) => s.parsed && s.parsed.stepCount > 0);
  const pool = nonEmpty.length > 0 ? nonEmpty : sessions;
  if (pool.length === 0) return { session: null, pendingNew: false };

  const cleanTitle = String(hostTitle || '').trim();
  if (cleanTitle && !isGenericNewChatTitle(cleanTitle)) {
    const nameMatches = sessions.filter(
      (s) => !s.isSubagent && (s.name === cleanTitle || s.title === cleanTitle)
    );
    if (nameMatches.length === 1) return { session: nameMatches[0], pendingNew: false };
    if (nameMatches.length > 1) {
      if (hostThreadId) {
        const byId = nameMatches.find((s) => s.id === hostThreadId);
        if (byId) return { session: byId, pendingNew: false };
      }
      return { session: nameMatches[0], pendingNew: false };
    }
  }

  if (hostThreadId) {
    const byId = sessions.find((s) => s.id === hostThreadId);
    if (byId) return { session: byId, pendingNew: false };
  }

  const primary = pool.find((s) => !s.isSubagent);
  return { session: primary || pool[0], pendingNew: false };
}

function sessionPhase(session) {
  if (!session.isRunning) return 'idle';
  const phase = session.parsed?.activePhase;
  return phase && phase !== 'idle' ? phase : 'running';
}

function summarizeSessionForList(s, pricingCatalog, modelsCache, modelFmtOpts) {
  const p = s.parsed;
  return {
    id: s.id,
    title: s.title,
    projectName: s.projectName,
    sourceKind: s.sourceKind,
    sourceLabel: s.sourceLabel,
    isSubagent: s.isSubagent,
    subagentRole: s.subagentRole,
    parentThreadId: s.parentThreadId,
    isRunning: s.isRunning,
    activePhase: sessionPhase(s),
    updatedAtMs: s.updatedAtMs,
    model: s.currentModel,
    modelLabel: pricingCatalog
      ? pricingCatalog.formatModelName(s.currentModel, { ...modelFmtOpts, effort: s.currentEffort, modelsCache })
      : s.currentModel,
    stepCount: p?.stepCount || 0,
    totalTokens: p?.totalUsage?.totalTokens || s.dbTokensUsed || 0,
    contextRatio: p?.context?.ratio || 0,
    latestTps: p?.latestTps ?? p?.lastKnownTps ?? null,
    latestTtftMs: p?.latestTtftMs ?? p?.lastKnownTtftMs ?? null,
    totalCostUsd: p?.totalCostUsd ?? null,
  };
}

/**
 * Diagnose deterministic prompt-cache cliff cause for a step relative to the previous step
 * on the same session/agent thread.
 */
function diagnoseStepCacheMiss(step, prevStep, { pricingCatalog, ttlMs }) {
  if (!prevStep || step.inputTokens < 8000) return null;
  const hit = Number(step.cacheHitRate || 0);
  const prevHit = Number(prevStep.cacheHitRate || 0);
  const sharpDrop = prevHit >= 0.65 && prevHit - hit >= 0.25;
  const lowHit = hit < 0.55 && prevStep.inputTokens >= 8000;
  if (!sharpDrop && !lowHit) return null;

  const gapMs = Math.max(0, (step.timestampMs || 0) - (prevStep.timestampMs || 0));
  let cause = 'upstream_miss';
  if (step.isCompaction || prevStep.isCompaction) {
    cause = 'compaction';
  } else if (
    step.model !== prevStep.model ||
    (step.effort && prevStep.effort && step.effort !== prevStep.effort)
  ) {
    cause = 'model_switch';
  } else if (gapMs > ttlMs) {
    cause = 'ttl_expired';
  } else if (
    step.inputTokens - prevStep.inputTokens > Math.max(12_000, prevStep.inputTokens * 0.35) ||
    step.inputTokens < prevStep.inputTokens * 0.7
  ) {
    cause = 'prefix_changed';
  }

  const uncached = Math.max(0, step.inputTokens - (step.cachedInputTokens || 0));
  const expectedCached = Math.min(step.inputTokens, Math.round(prevStep.inputTokens * 0.85));
  const missedTokens = Math.min(uncached, Math.max(0, expectedCached - (step.cachedInputTokens || 0)));
  const rate = pricingCatalog ? pricingCatalog.lookup(step.model) : null;
  const extraCostUsd =
    rate && missedTokens > 0
      ? Number(((missedTokens / 1_000_000) * Math.max(0, rate.input - rate.cache)).toFixed(4))
      : 0;

  return {
    cause,
    label: CACHE_MISS_LABELS[cause] || cause,
    missedTokens,
    extraCostUsd,
    gapSec: Math.round(gapMs / 1000),
    prevHitRate: Number(prevHit.toFixed(3)),
  };
}

function buildStepsPayload(activeSession, allSessions, { pricingCatalog, modelsCache, settings }) {
  const modelFmtOpts = buildModelFmtOpts(settings);
  const ttlMs = Math.max(60_000, (Number(settings.promptCacheTtlMinutes) || 5) * 60_000);
  const byId = new Map(allSessions.map((s) => [s.id, s]));
  const related = [];

  if (activeSession) {
    related.push({ sess: activeSession, agentLabel: '主代理', isSubagent: false });
    if (settings.showSubagentsInSteps && Array.isArray(activeSession.childThreadIds)) {
      for (const cid of activeSession.childThreadIds) {
        const child = byId.get(cid);
        if (child?.parsed?.steps?.length) {
          related.push({
            sess: child,
            agentLabel: child.subagentRole ? `子代理·${child.subagentRole}` : '子代理',
            isSubagent: true,
          });
        }
      }
    }
  }

  const mergedSteps = [];
  for (const item of related) {
    const steps = item.sess.parsed?.steps || [];
    let prevStep = null;
    for (const st of steps) {
      const cacheMiss = diagnoseStepCacheMiss(st, prevStep, { pricingCatalog, ttlMs });
      mergedSteps.push({
        ...st,
        sessionId: item.sess.id,
        agentLabel: item.agentLabel,
        isSubagent: item.isSubagent,
        cacheMiss,
        modelLabel: pricingCatalog
          ? pricingCatalog.formatModelName(st.model, {
              ...modelFmtOpts,
              effort: st.effort,
              modelsCache,
            })
          : st.model,
      });
      prevStep = st;
    }
  }
  mergedSteps.sort((a, b) => a.timestampMs - b.timestampMs);

  // Assign chronological displayIndex & turn group indices (for Turn Rail + By-Turn Rollup)
  const turnIdxMap = new Map();
  const turnRollupMap = new Map();
  let turnCounter = 0;

  for (let i = 0; i < mergedSteps.length; i += 1) {
    const s = mergedSteps[i];
    s.displayIndex = i + 1;
    const tKey = `${s.sessionId}:${s.rootTurnId || s.turnId || i}`;
    if (!turnIdxMap.has(tKey)) {
      turnCounter += 1;
      turnIdxMap.set(tKey, turnCounter);
    }
    const tNum = turnIdxMap.get(tKey);
    s.turnGroupIndex = tNum;

    let tr = turnRollupMap.get(tKey);
    if (!tr) {
      tr = {
        turnKey: tKey,
        turnIndex: tNum,
        turnId: s.rootTurnId || s.turnId || `t-${tNum}`,
        userPrompt: s.turnPrompt || s.userPrompt || '',
        modelLabel: s.modelLabel || s.model,
        startedAtMs: s.timestampMs,
        endedAtMs: s.timestampMs,
        elapsedMs: 0,
        stepCount: 0,
        startContextTokens: s.inputTokens || 0,
        endContextTokens: s.inputTokens || 0,
        netContextDelta: 0,
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
        costUsd: 0,
        hasCompaction: false,
        cacheAnomalyCount: 0,
        slowTtftCount: 0,
        hasSubagent: false,
        stepDisplayIndices: [],
      };
      turnRollupMap.set(tKey, tr);
    }
    if (!tr.userPrompt && (s.turnPrompt || s.userPrompt)) tr.userPrompt = s.turnPrompt || s.userPrompt;
    tr.endedAtMs = Math.max(tr.endedAtMs, s.timestampMs);
    tr.elapsedMs = Math.max(0, tr.endedAtMs - tr.startedAtMs) + (s.totalDurationMs && tr.stepCount === 0 ? s.totalDurationMs : 0);
    tr.stepCount += 1;
    tr.endContextTokens = s.inputTokens || tr.endContextTokens;
    tr.netContextDelta = tr.endContextTokens - tr.startContextTokens;
    tr.inputTokens += s.inputTokens || 0;
    tr.cachedInputTokens += s.cachedInputTokens || 0;
    tr.outputTokens += s.outputTokens || 0;
    tr.reasoningTokens += s.reasoningTokens || 0;
    tr.totalTokens += s.totalTokens || 0;
    if (s.costKnown && s.costUsd != null) tr.costUsd += s.costUsd;
    if (s.isCompaction) tr.hasCompaction = true;
    if (s.cacheMiss) tr.cacheAnomalyCount += 1;
    if (s.ttftMs != null && s.ttftMs > (settings.thresholdRules?.ttft?.warnAboveSec || 5) * 1000) {
      tr.slowTtftCount += 1;
    }
    if (s.isSubagent) tr.hasSubagent = true;
    tr.stepDisplayIndices.push(s.displayIndex);
  }

  const turns = [...turnRollupMap.values()]
    .map((tr) => ({
      ...tr,
      cacheHitRate: tr.inputTokens > 0 ? tr.cachedInputTokens / tr.inputTokens : 0,
    }))
    .reverse();

  // Diagnostic quick-filter counts & consolidated cache anomaly summary
  const ttftWarnMs = (settings.thresholdRules?.ttft?.warnAboveSec || 5) * 1000;
  const quickFilterCounts = {
    all: mergedSteps.length,
    slowTtft: 0,
    cacheAnomaly: 0,
    lowCache: 0,
    highOut: 0,
    reasoning: 0,
    compaction: 0,
    subagent: 0,
  };
  const cacheByCause = {};
  let totalCacheMissedTokens = 0;
  let totalCacheExtraCostUsd = 0;

  for (const s of mergedSteps) {
    if (s.ttftMs != null && s.ttftMs > ttftWarnMs) quickFilterCounts.slowTtft += 1;
    if (s.cacheMiss) {
      quickFilterCounts.cacheAnomaly += 1;
      cacheByCause[s.cacheMiss.cause] = (cacheByCause[s.cacheMiss.cause] || 0) + 1;
      totalCacheMissedTokens += s.cacheMiss.missedTokens || 0;
      totalCacheExtraCostUsd += s.cacheMiss.extraCostUsd || 0;
    }
    if (s.inputTokens > 0 && s.cacheHitRate < 0.5) quickFilterCounts.lowCache += 1;
    if (s.outputTokens > 2000) quickFilterCounts.highOut += 1;
    if (s.reasoningTokens > 0) quickFilterCounts.reasoning += 1;
    if (s.isCompaction) quickFilterCounts.compaction += 1;
    if (s.isSubagent) quickFilterCounts.subagent += 1;
  }

  const trendSeries = mergedSteps
    .filter((s) => !s.isCompaction && (s.tps != null || s.ttftMs != null))
    .slice(-80)
    .map((s) => ({
      index: s.displayIndex,
      model: s.modelLabel || s.model,
      tps: s.tps,
      ttftSec: s.ttftMs != null ? Number((s.ttftMs / 1000).toFixed(2)) : null,
      outputTokens: s.outputTokens,
    }));

  const modelMap = new Map();
  for (const s of mergedSteps) {
    const key = s.model || 'unknown';
    let entry = modelMap.get(key);
    if (!entry) {
      entry = {
        model: key,
        modelLabel: pricingCatalog
          ? pricingCatalog.formatModelName(key, { ...modelFmtOpts, modelsCache })
          : key,
        steps: 0,
        inputTokens: 0,
        cachedInputTokens: 0,
        uncachedInputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        textTokens: 0,
        totalTokens: 0,
        costUsd: 0,
        tpsWeightedOut: 0,
        tpsWeightedMs: 0,
        ttftSum: 0,
        ttftCount: 0,
        cacheAnomalyCount: 0,
      };
      modelMap.set(key, entry);
    }
    entry.steps += 1;
    entry.inputTokens += s.inputTokens;
    entry.cachedInputTokens += s.cachedInputTokens;
    entry.uncachedInputTokens += s.uncachedInputTokens ?? Math.max(0, s.inputTokens - s.cachedInputTokens);
    entry.outputTokens += s.outputTokens;
    entry.reasoningTokens += s.reasoningTokens;
    entry.textTokens += s.textTokens;
    entry.totalTokens += s.totalTokens;
    if (s.costKnown && s.costUsd != null) entry.costUsd += s.costUsd;
    if (s.cacheMiss) entry.cacheAnomalyCount += 1;
    if (!s.isCompaction && s.tps != null && s.genDurationMs > 0 && s.outputTokens > 0) {
      entry.tpsWeightedOut += s.outputTokens;
      entry.tpsWeightedMs += s.genDurationMs;
    }
    if (!s.isCompaction && s.ttftMs != null) { entry.ttftSum += s.ttftMs; entry.ttftCount += 1; }
  }

  const byModel = [...modelMap.values()]
    .map((m) => ({
      ...m,
      cacheHitRate: m.inputTokens > 0 ? m.cachedInputTokens / m.inputTokens : 0,
      avgTps: m.tpsWeightedMs > 0 ? Number((m.tpsWeightedOut / (m.tpsWeightedMs / 1000)).toFixed(1)) : null,
      avgTtftMs: m.ttftCount > 0 ? Math.round(m.ttftSum / m.ttftCount) : null,
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens);

  return {
    items: mergedSteps.slice(-300).reverse(),
    turns: turns.slice(0, 120),
    totalStepCount: mergedSteps.length,
    totalTurnCount: turns.length,
    quickFilterCounts,
    cacheAnomalySummary: {
      totalCount: quickFilterCounts.cacheAnomaly,
      totalMissedTokens: totalCacheMissedTokens,
      totalExtraCostUsd: Number(totalCacheExtraCostUsd.toFixed(4)),
      byCause: cacheByCause,
    },
    trendSeries,
    byModel,
  };
}

function buildQuotaPace(bucket, nowMs) {
  if (!bucket || !bucket.resetsAt || !bucket.windowMinutes) return null;
  const winMs = bucket.windowMinutes * 60 * 1000;
  const resetMs = bucket.resetsAt > 1e12 ? bucket.resetsAt : bucket.resetsAt * 1000;
  const startMs = resetMs - winMs;
  if (resetMs <= nowMs || startMs >= nowMs) return null;

  const elapsedMs = Math.max(0, nowMs - startMs);
  const remainingWindowMs = Math.max(0, resetMs - nowMs);
  const elapsedPct = Math.min(100, Math.max(0, Number(((elapsedMs / winMs) * 100).toFixed(1))));
  const remainingTimePct = Number((100 - elapsedPct).toFixed(1));
  const usedPct = Math.min(100, Math.max(0, Number(bucket.usedPercent) || 0));
  const remPct = Math.max(0, 100 - usedPct);

  const overPace = usedPct > 0 && elapsedPct > 0 && usedPct > elapsedPct + 2;
  let depleteInMs = null;
  let earlyByMs = null;
  if (overPace && usedPct >= 2 && elapsedMs >= 60_000 && remPct > 0) {
    const ratePerMs = usedPct / elapsedMs;
    depleteInMs = Math.round(remPct / ratePerMs);
    if (depleteInMs < remainingWindowMs) {
      earlyByMs = Math.max(0, remainingWindowMs - depleteInMs);
    }
  }

  return {
    elapsedPct,
    remainingTimePct,
    overPace,
    depleteInMs,
    earlyByMs,
  };
}

function buildPromptCacheState(activeParsed, settings, nowMs, skippedStepTsMs = 0) {
  const ttlMs = Math.max(60_000, (Number(settings.promptCacheTtlMinutes) || 5) * 60_000);
  const warnBeforeMs = Math.max(10_000, (Number(settings.promptCacheWarnBeforeSec) || 60) * 1000);
  const minCtxPct = Number(settings.promptCacheMinContextPct ?? 20);
  if (!activeParsed || !Array.isArray(activeParsed.steps) || activeParsed.steps.length === 0) {
    return { status: 'idle', eligible: false, lastStepAtMs: 0, ttlMs, expiresAtMs: 0, remainingMs: 0, warnBeforeMs, skipped: false };
  }

  let latestValidStep = null;
  for (let i = activeParsed.steps.length - 1; i >= 0; i -= 1) {
    const st = activeParsed.steps[i];
    if (!st.isCompaction && st.totalTokens > 0 && st.timestampMs > 0) {
      latestValidStep = st;
      break;
    }
  }
  if (!latestValidStep) {
    return { status: 'idle', eligible: false, lastStepAtMs: 0, ttlMs, expiresAtMs: 0, remainingMs: 0, warnBeforeMs, skipped: false };
  }

  const ctxPct = Math.round(((activeParsed.context?.ratio) || 0) * 100);
  const eligible = !activeParsed.isRunning && ctxPct >= minCtxPct;
  const lastStepAtMs = latestValidStep.timestampMs;
  const expiresAtMs = lastStepAtMs + ttlMs;
  const remainingMs = Math.max(0, expiresAtMs - nowMs);
  const skipped = skippedStepTsMs > 0 && skippedStepTsMs === lastStepAtMs;

  let status = 'fresh';
  if (remainingMs <= 0) status = 'expired';
  else if (remainingMs <= warnBeforeMs) status = 'warning';

  return {
    status,
    eligible,
    skipped,
    contextPct: ctxPct,
    lastStepAtMs,
    ttlMs,
    expiresAtMs,
    remainingMs,
    warnBeforeMs,
  };
}

export function buildTelemetrySnapshot({
  scanResult,
  pricingCatalog,
  settings,
  selectedSessionId = '',
  analyticsRange = '7d',
  hostState = null,
  bridgeStatus = null,
  skippedCacheStepTsMs = 0,
  analyticsCache = null,
  seq = 0,
}) {
  const nowMs = Date.now();
  const sessions = scanResult?.sessions || [];
  const modelsCache = scanResult?.modelsCache || new Map();
  const modelFmtOpts = buildModelFmtOpts(settings);

  const picked = pickActiveSession(sessions, {
    selectedSessionId,
    hostTitle: hostState?.title || '',
    hostThreadId: hostState?.threadId || '',
    hostUrlThreadId: hostState?.urlThreadId || '',
    isPendingNewSession: Boolean(hostState?.isPendingNewSession),
  });
  const active = picked.session;
  const isPendingNew = Boolean(picked.pendingNew);

  const byId = new Map(sessions.map((s) => [s.id, s]));
  const runningSessions = sessions
    .filter((s) => s.isRunning)
    .map((s) => ({
      ...summarizeSessionForList(s, pricingCatalog, modelsCache, modelFmtOpts),
      elapsedMs: s.activeTurnStartedMs ? Math.max(0, nowMs - s.activeTurnStartedMs) : 0,
    }));

  const activeParsed = active?.parsed || null;
  const subagents = [];
  if (active && Array.isArray(active.childThreadIds)) {
    for (const cid of active.childThreadIds) {
      const child = byId.get(cid);
      if (child?.parsed) {
        subagents.push({
          id: child.id,
          title: child.title,
          role: child.subagentRole || 'subagent',
          isRunning: child.isRunning,
          activePhase: child.parsed.activePhase || 'idle',
          stepCount: child.parsed.stepCount,
          modelLabel: pricingCatalog.formatModelName(child.currentModel, {
            ...modelFmtOpts,
            modelsCache,
          }),
          context: child.parsed.context,
          totalTokens: child.parsed.totalUsage.totalTokens,
          totalCostUsd: child.parsed.totalCostUsd,
        });
      }
    }
  }

  const resolvedTtftMs = activeParsed?.latestTtftMs ?? activeParsed?.lastKnownTtftMs ?? null;
  const latestTps = activeParsed?.latestTps ?? activeParsed?.lastKnownTps ?? null;
  const lastStepTotalTps = activeParsed?.lastStep?.totalTps ?? null;
  const promptCacheState = buildPromptCacheState(activeParsed, settings, nowMs, skippedCacheStepTsMs);

  const activeConversation = active
    ? {
        id: active.id,
        title: active.title,
        projectName: active.projectName,
        cwd: active.cwd,
        sourceKind: active.sourceKind,
        sourceLabel: active.sourceLabel,
        isPendingNew: false,
        isRunning: active.isRunning,
        activePhase: activeParsed?.activePhase || 'idle',
        activeTurnStartedMs: active.activeTurnStartedMs,
        updatedAtMs: active.updatedAtMs,
        compactionCount: activeParsed?.compactionCount || 0,
        model: active.currentModel,
        effort: active.currentEffort,
        modelLabel: pricingCatalog.formatModelName(active.currentModel, {
          ...modelFmtOpts,
          effort: active.currentEffort,
          modelsCache,
        }),
        stepCount: activeParsed?.stepCount || 0,
        latestTps,
        streamTps: latestTps,
        fullRequestTps: lastStepTotalTps,
        avgTps: activeParsed?.avgTps ?? null,
        latestTtftMs: resolvedTtftMs,
        isFallbackTtft: activeParsed?.latestTtftMs == null && activeParsed?.lastKnownTtftMs != null,
        avgTtftMs: activeParsed?.avgTtftMs ?? null,
        latestStepCostUsd: activeParsed?.latestStepCostUsd ?? null,
        totalCostKnown: Boolean(activeParsed?.totalCostKnown),
        totalCostUsd: activeParsed?.totalCostUsd ?? null,
        totalCacheSavedUsd: activeParsed?.totalCacheSavedUsd || 0,
        totalUsage: activeParsed?.totalUsage || {
          inputTokens: 0,
          cachedInputTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
          textTokens: 0,
          totalTokens: active.dbTokensUsed || 0,
          cacheHitRate: 0,
        },
        context: activeParsed?.context || {
          usedTokens: 0,
          limitTokens: 272000,
          ratio: 0,
          cachedTokens: 0,
          uncachedTokens: 0,
          cacheHitRate: 0,
          channels: [],
        },
        promptCacheState,
        subagents,
      }
    : isPendingNew
      ? buildPendingNewConversation({
          threadId: picked.pendingThreadId,
          title: picked.pendingTitle,
          nowMs,
          settings,
        })
      : null;

  const stepsPayload = buildStepsPayload(active, sessions, {
    pricingCatalog,
    modelsCache,
    settings,
  });

  const analytics = buildAnalytics(sessions, {
    range: analyticsRange,
    nowMs,
    pricingCatalog,
    modelsCache,
    modelNaming: settings.modelNaming,
    modelFmtOpts,
    visibleModules: settings.analyticsModules,
    cache: analyticsCache,
  });

  const rawRateLimits = scanResult?.rateLimits || activeParsed?.rateLimits || null;
  const cycleStats = buildCycleStats(sessions, rawRateLimits, nowMs);
  const rateEstOpts = {
    pricingCatalog,
    modelsCache,
    modelNaming: settings.modelNaming,
    modelFmtOpts,
  };
  const rateEstimate = analyticsCache && typeof analyticsCache.getQuotaRateEstimate === 'function'
    ? analyticsCache.getQuotaRateEstimate(sessions, rawRateLimits, cycleStats, rateEstOpts)
    : buildQuotaRateEstimate(sessions, rawRateLimits, cycleStats, rateEstOpts);
  const pace = {
    primary: buildQuotaPace(rawRateLimits?.primary, nowMs),
    secondary: buildQuotaPace(rawRateLimits?.secondary, nowMs),
  };
  const rateLimits = rawRateLimits
    ? { ...rawRateLimits, cycleStats, rateEstimate, pace }
    : { limitId: 'codex', primary: null, secondary: null, credits: null, updatedAtMs: 0, cycleStats, rateEstimate, pace };

  const recentSessions = sessions
    .filter((s) => !s.isSubagent)
    .slice(0, 40)
    .map((s) => summarizeSessionForList(s, pricingCatalog, modelsCache, modelFmtOpts));

  return {
    version: PLUGIN_VERSION,
    seq,
    generatedAtMs: nowMs,
    codexHome: scanResult?.codexHome || '',
    selectionMode: selectedSessionId ? 'manual' : 'auto',
    selectedSessionId: selectedSessionId || active?.id || (isPendingNew ? picked.pendingThreadId || '' : ''),
    runningCount: runningSessions.length,
    runningSessions,
    activeConversation,
    rateLimits,
    steps: stepsPayload,
    analytics,
    recentSessions,
    settings,
    bridgeStatus: bridgeStatus || { connected: false, port: null, targetTitle: '' },
  };
}
