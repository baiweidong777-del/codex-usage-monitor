/**
 * @fileoverview Assembles the complete telemetry snapshot consumed by the Overlay Capsule,
 * Hover Quick-View, 4-Tab Panel, Standalone Web UI, and CLI StatusLine.
 */

import { PLUGIN_VERSION } from '../shared/constants.mjs';
import { buildAnalytics, buildCycleStats, buildQuotaRateEstimate } from './analytics.mjs';

function pickActiveSession(sessions, { selectedSessionId = '', hostTitle = '', hostThreadId = '' } = {}) {
  const nonEmpty = sessions.filter((s) => s.parsed && s.parsed.stepCount > 0);
  const pool = nonEmpty.length > 0 ? nonEmpty : sessions;
  if (pool.length === 0) return null;

  if (selectedSessionId) {
    const exact = sessions.find((s) => s.id === selectedSessionId);
    if (exact) return exact;
  }

  const cleanTitle = String(hostTitle || '').trim();
  if (cleanTitle && !['codex', 'chatgpt', '新聊天', 'new chat'].includes(cleanTitle.toLowerCase())) {
    const nameMatches = sessions.filter(
      (s) => !s.isSubagent && (s.name === cleanTitle || s.title === cleanTitle)
    );
    if (nameMatches.length === 1) return nameMatches[0];
    if (nameMatches.length > 1) {
      if (hostThreadId) {
        const byId = nameMatches.find((s) => s.id === hostThreadId);
        if (byId) return byId;
      }
      return nameMatches[0];
    }
  }

  if (hostThreadId) {
    const byId = sessions.find((s) => s.id === hostThreadId);
    if (byId) return byId;
  }

  const primary = pool.find((s) => !s.isSubagent);
  return primary || pool[0];
}

function summarizeSessionForList(s, pricingCatalog, modelsCache, naming) {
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
    activePhase: p?.activePhase || 'idle',
    updatedAtMs: s.updatedAtMs,
    model: s.currentModel,
    modelLabel: pricingCatalog
      ? pricingCatalog.formatModelName(s.currentModel, { naming, effort: s.currentEffort, modelsCache })
      : s.currentModel,
    stepCount: p?.stepCount || 0,
    totalTokens: p?.totalUsage?.totalTokens || s.dbTokensUsed || 0,
    contextRatio: p?.context?.ratio || 0,
    latestTps: p?.latestTps ?? p?.lastKnownTps ?? null,
    latestTtftMs: p?.latestTtftMs ?? p?.lastKnownTtftMs ?? null,
    totalCostUsd: p?.totalCostUsd ?? null,
  };
}

function buildStepsPayload(activeSession, allSessions, { pricingCatalog, modelsCache, settings }) {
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
    for (const st of steps) {
      mergedSteps.push({
        ...st,
        sessionId: item.sess.id,
        agentLabel: item.agentLabel,
        isSubagent: item.isSubagent,
        modelLabel: pricingCatalog
          ? pricingCatalog.formatModelName(st.model, {
              naming: settings.modelNaming,
              effort: st.effort,
              modelsCache,
            })
          : st.model,
      });
    }
  }
  mergedSteps.sort((a, b) => a.timestampMs - b.timestampMs);

  // Assign chronological displayIndex & turn group indices (for Turn Rail)
  const turnIdxMap = new Map();
  let turnCounter = 0;
  for (let i = 0; i < mergedSteps.length; i += 1) {
    const s = mergedSteps[i];
    s.displayIndex = i + 1;
    const tKey = `${s.sessionId}:${s.rootTurnId || s.turnId || i}`;
    if (!turnIdxMap.has(tKey)) {
      turnCounter += 1;
      turnIdxMap.set(tKey, turnCounter);
    }
    s.turnGroupIndex = turnIdxMap.get(tKey);
  }

  // Diagnostic quick-filter counts (matches Antigravity StepInspector)
  const quickFilterCounts = {
    all: mergedSteps.length,
    slowTtft: 0,
    lowCache: 0,
    highOut: 0,
    reasoning: 0,
    compaction: 0,
    subagent: 0,
  };
  for (const s of mergedSteps) {
    if (s.ttftMs != null && s.ttftMs > 5000) quickFilterCounts.slowTtft += 1;
    if (s.inputTokens > 0 && s.cacheHitRate < 0.5) quickFilterCounts.lowCache += 1;
    if (s.outputTokens > 2000) quickFilterCounts.highOut += 1;
    if (s.reasoningTokens > 0) quickFilterCounts.reasoning += 1;
    if (s.isCompaction) quickFilterCounts.compaction += 1;
    if (s.isSubagent) quickFilterCounts.subagent += 1;
  }

  // Chronological speed/TTFT trend series (last 80 non-compaction steps for Summary chart)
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

  // Model summary within this session
  const modelMap = new Map();
  for (const s of mergedSteps) {
    const key = s.model || 'unknown';
    let entry = modelMap.get(key);
    if (!entry) {
      entry = {
        model: key,
        modelLabel: pricingCatalog
          ? pricingCatalog.formatModelName(key, { naming: settings.modelNaming, modelsCache })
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
    totalStepCount: mergedSteps.length,
    quickFilterCounts,
    trendSeries,
    byModel,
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
}) {
  const nowMs = Date.now();
  const sessions = scanResult?.sessions || [];
  const modelsCache = scanResult?.modelsCache || new Map();

  const active = pickActiveSession(sessions, {
    selectedSessionId,
    hostTitle: hostState?.title || '',
    hostThreadId: hostState?.threadId || '',
  });

  const byId = new Map(sessions.map((s) => [s.id, s]));
  const runningSessions = sessions
    .filter((s) => s.isRunning)
    .map((s) => ({
      ...summarizeSessionForList(s, pricingCatalog, modelsCache, settings.modelNaming),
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
            naming: settings.modelNaming,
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
  const activeConversation = active
    ? {
        id: active.id,
        title: active.title,
        projectName: active.projectName,
        cwd: active.cwd,
        sourceKind: active.sourceKind,
        sourceLabel: active.sourceLabel,
        isRunning: active.isRunning,
        activePhase: activeParsed?.activePhase || 'idle',
        activeTurnStartedMs: active.activeTurnStartedMs,
        updatedAtMs: active.updatedAtMs,
        compactionCount: activeParsed?.compactionCount || 0,
        model: active.currentModel,
        effort: active.currentEffort,
        modelLabel: pricingCatalog.formatModelName(active.currentModel, {
          naming: settings.modelNaming,
          effort: active.currentEffort,
          modelsCache,
        }),
        stepCount: activeParsed?.stepCount || 0,
        latestTps: activeParsed?.latestTps ?? activeParsed?.lastKnownTps ?? null,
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
        subagents,
      }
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
  });

  const rawRateLimits = scanResult?.rateLimits || activeParsed?.rateLimits || null;
  const cycleStats = buildCycleStats(sessions, rawRateLimits, nowMs);
  const rateEstimate = buildQuotaRateEstimate(sessions, rawRateLimits, cycleStats, {
    pricingCatalog,
    modelsCache,
    modelNaming: settings.modelNaming,
  });
  const rateLimits = rawRateLimits
    ? { ...rawRateLimits, cycleStats, rateEstimate }
    : { limitId: 'codex', primary: null, secondary: null, credits: null, updatedAtMs: 0, cycleStats, rateEstimate };

  const recentSessions = sessions
    .filter((s) => !s.isSubagent)
    .slice(0, 40)
    .map((s) => summarizeSessionForList(s, pricingCatalog, modelsCache, settings.modelNaming));

  return {
    version: PLUGIN_VERSION,
    generatedAtMs: nowMs,
    codexHome: scanResult?.codexHome || '',
    selectionMode: selectedSessionId ? 'manual' : 'auto',
    selectedSessionId: selectedSessionId || active?.id || '',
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
