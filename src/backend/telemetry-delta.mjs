/**
 * @fileoverview Incremental telemetry delta & step/turn list patch generator/applier
 * (`displayDelta=1&listPatches=1`) for low-bandwidth CDP & HTTP/SSE updates.
 */

function fastEq(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

function buildReverseListPatch(prevList, nextList, keyFn, maxItems) {
  if (!Array.isArray(prevList) || !Array.isArray(nextList)) return null;
  if (prevList.length === 0 || nextList.length < prevList.length) return null;

  const added = nextList.length - prevList.length;
  // Verify suffix stability starting at prevList[1] (allowing prevList[0] to be updated in place)
  const checkStartPrev = prevList.length > 1 ? 1 : 0;
  const checkStartNext = added + checkStartPrev;
  if (checkStartNext > nextList.length) return null;

  // Quick anchor checks at start, middle, and end of preserved suffix
  const suffixLen = prevList.length - checkStartPrev;
  if (suffixLen > 0) {
    const probes = [0, suffixLen >> 1, suffixLen - 1];
    for (const off of probes) {
      if (keyFn(prevList[checkStartPrev + off]) !== keyFn(nextList[checkStartNext + off])) {
        return null;
      }
    }
  }

  // Check if prevList[0] itself changed in place
  const headUnchanged =
    prevList.length > 0 &&
    added < nextList.length &&
    fastEq(prevList[0], nextList[added]);

  const replaceHeadCount = headUnchanged ? 0 : Math.min(1, prevList.length);
  const patchSliceLen = added + replaceHeadCount;
  if (patchSliceLen === 0) return { mode: 'unchanged' };
  // Only emit patch when it meaningfully shrinks payload
  if (patchSliceLen > Math.max(12, Math.floor(nextList.length * 0.5))) return null;

  return {
    mode: 'prepend',
    replaceHeadCount,
    items: nextList.slice(0, patchSliceLen),
    maxItems,
  };
}

function applyReverseListPatch(prevList, patch) {
  if (!patch || patch.mode === 'unchanged') return prevList || [];
  if (patch.mode !== 'prepend') return patch.items || prevList || [];
  const base = Array.isArray(prevList) ? prevList : [];
  const tail = base.slice(patch.replaceHeadCount || 0);
  const merged = [...(patch.items || []), ...tail];
  return patch.maxItems > 0 && merged.length > patch.maxItems
    ? merged.slice(0, patch.maxItems)
    : merged;
}

function stepKey(s) {
  if (!s) return '';
  return `${s.displayIndex}:${s.timestampMs}:${s.totalTokens}:${s.cacheMiss?.cause || ''}`;
}

function turnKey(t) {
  if (!t) return '';
  return `${t.turnKey}:${t.stepCount}:${t.totalTokens}:${t.cacheAnomalyCount}`;
}

/**
 * Compute minimal delta between prevSnap and nextSnap.
 */
export function computeTelemetryDelta(prevSnap, nextSnap, { listPatches = true } = {}) {
  if (!nextSnap) return null;
  if (
    !prevSnap ||
    prevSnap.version !== nextSnap.version ||
    typeof prevSnap.seq !== 'number' ||
    typeof nextSnap.seq !== 'number'
  ) {
    return { kind: 'full', seq: nextSnap.seq || 0, snapshot: nextSnap };
  }

  const patch = {};
  let changed = false;

  const scalarKeys = ['selectionMode', 'selectedSessionId', 'runningCount'];
  for (const k of scalarKeys) {
    if (prevSnap[k] !== nextSnap[k]) {
      patch[k] = nextSnap[k];
      changed = true;
    }
  }

  const sectionKeys = [
    'settings',
    'bridgeStatus',
    'rateLimits',
    'analytics',
    'recentSessions',
    'runningSessions',
    'activeConversation',
  ];
  for (const k of sectionKeys) {
    if (!fastEq(prevSnap[k], nextSnap[k])) {
      patch[k] = nextSnap[k];
      changed = true;
    }
  }

  // Incremental list patch for steps.items and steps.turns when active conversation is unchanged
  const sameConv =
    prevSnap.activeConversation?.id &&
    prevSnap.activeConversation.id === nextSnap.activeConversation?.id;

  if (!fastEq(prevSnap.steps, nextSnap.steps)) {
    changed = true;
    const prevSteps = prevSnap.steps;
    const nextSteps = nextSnap.steps;
    if (listPatches && sameConv && prevSteps && nextSteps) {
      const itemsPatch = buildReverseListPatch(prevSteps.items, nextSteps.items, stepKey, 300);
      const turnsPatch = buildReverseListPatch(prevSteps.turns, nextSteps.turns, turnKey, 120);
      if (itemsPatch && turnsPatch) {
        patch.stepsPatch = {
          totalStepCount: nextSteps.totalStepCount,
          totalTurnCount: nextSteps.totalTurnCount,
          quickFilterCounts: nextSteps.quickFilterCounts,
          cacheAnomalySummary: nextSteps.cacheAnomalySummary,
          trendSeries: nextSteps.trendSeries,
          byModel: nextSteps.byModel,
          itemsPatch,
          turnsPatch,
        };
      } else {
        patch.steps = nextSteps;
      }
    } else {
      patch.steps = nextSteps;
    }
  }

  if (!changed) {
    return {
      kind: 'noop',
      baseSeq: prevSnap.seq,
      seq: nextSnap.seq,
      generatedAtMs: nextSnap.generatedAtMs,
    };
  }

  patch.generatedAtMs = nextSnap.generatedAtMs;
  return {
    kind: 'delta',
    baseSeq: prevSnap.seq,
    seq: nextSnap.seq,
    patch,
  };
}

/**
 * Apply a delta produced by `computeTelemetryDelta` onto `baseSnap`.
 * Returns `null` when `baseSeq` mismatches so the caller can request a full resync.
 */
export function applyTelemetryDelta(baseSnap, delta) {
  if (!delta) return baseSnap;
  if (delta.kind === 'full') return delta.snapshot;
  if (!baseSnap || baseSnap.seq !== delta.baseSeq) return null;
  if (delta.kind === 'noop') {
    return { ...baseSnap, seq: delta.seq, generatedAtMs: delta.generatedAtMs ?? baseSnap.generatedAtMs };
  }

  const p = delta.patch || {};
  const next = { ...baseSnap, seq: delta.seq };
  for (const [k, v] of Object.entries(p)) {
    if (k === 'stepsPatch') continue;
    next[k] = v;
  }

  if (p.stepsPatch && baseSnap.steps) {
    const sp = p.stepsPatch;
    next.steps = {
      ...baseSnap.steps,
      totalStepCount: sp.totalStepCount,
      totalTurnCount: sp.totalTurnCount,
      quickFilterCounts: sp.quickFilterCounts,
      cacheAnomalySummary: sp.cacheAnomalySummary,
      trendSeries: sp.trendSeries,
      byModel: sp.byModel,
      items: applyReverseListPatch(baseSnap.steps.items, sp.itemsPatch),
      turns: applyReverseListPatch(baseSnap.steps.turns, sp.turnsPatch),
    };
  }

  return next;
}
