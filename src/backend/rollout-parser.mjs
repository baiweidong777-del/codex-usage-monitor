/**
 * @fileoverview Incremental byte-offset JSONL parser for Codex rollout session files.
 * Extracts per-step token usage, exact TTFT, output tok/s, 8-channel context breakdown,
 * rate limits (5h / weekly), compaction markers, and turn lifecycle.
 */

import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { CONTEXT_CHANNELS } from '../shared/constants.mjs';

const CHARS_PER_TOKEN_EST = 3.6;
const RUNNING_FILE_GRACE_MS = 90_000;

function parseTsMs(ts) {
  if (typeof ts === 'number' && Number.isFinite(ts)) {
    return ts > 1e12 ? ts : ts * 1000;
  }
  if (!ts) return 0;
  const parsed = Date.parse(String(ts));
  return Number.isFinite(parsed) ? parsed : 0;
}

function estimateTokensFromObj(obj) {
  if (!obj) return 0;
  if (typeof obj === 'string') return Math.ceil(obj.length / CHARS_PER_TOKEN_EST);
  try {
    const str = JSON.stringify(obj);
    return Math.ceil(str.length / CHARS_PER_TOKEN_EST);
  } catch {
    return 0;
  }
}

function createEmptyChannelWeights() {
  return {
    systemPrompt: 0,
    toolsDef: 0,
    userInput: 0,
    assistantMsg: 0,
    reasoning: 0,
    toolCalls: 0,
    toolResults: 0,
    envContext: 0,
  };
}

function extractUserPromptText(content) {
  let raw = '';
  if (typeof content === 'string') {
    raw = content;
  } else if (Array.isArray(content)) {
    raw = content
      .map((part) => (typeof part === 'string' ? part : String(part?.text || part?.input_text || '')))
      .filter(Boolean)
      .join(' ');
  } else if (content && typeof content === 'object') {
    raw = String(content.text || content.input_text || '');
  }
  const clean = raw.trim();
  if (!clean) return '';
  const reqIdx = clean.indexOf('## My request:');
  const body = reqIdx >= 0 ? clean.slice(reqIdx + 14).trim() : clean;
  // Skip system/environment wrapper blocks
  const firstLine = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0 && !l.startsWith('<') && !l.startsWith('# Files mentioned'));
  const text = firstLine || body.replace(/\s+/g, ' ');
  return text.length > 72 ? `${text.slice(0, 72)}…` : text;
}

function createInitialState(filePath) {
  return {
    filePath,
    byteOffset: 0,
    mtimeMs: 0,
    fileSize: 0,
    remainder: '',

    sessionId: '',
    cwd: '',
    source: '',
    originator: '',
    modelProvider: 'openai',
    createdAtMs: 0,
    lastEventAtMs: 0,

    currentModel: '',
    currentEffort: '',
    currentTurnId: '',
    currentRootTurnId: '',
    currentUserPrompt: '',
    modelContextWindow: 0,

    // Turn & live step timing trackers
    activeTurnId: '',
    activeTurnStartedMs: 0,
    activePhase: 'idle', // idle | waiting | thinking | responding | tool
    requestReadyMs: 0,
    firstModelOutputMs: 0,
    lastModelOutputEndMs: 0,
    pendingToolCallsInStep: 0,
    pendingCompactionInStep: false,
    compactionCount: 0,
    hasTokenUsageRecords: false,
    lastTokenCountSignature: '',

    // Latest cumulative usage & rate limits
    totalUsage: {
      inputTokens: 0,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
    },
    lastUsage: {
      inputTokens: 0,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
    },
    rateLimits: null,
    rateLimitsUpdatedAtMs: 0,
    rateLimitEvents: [],

    // Rolling context channel weights since last compaction
    baseSystemPromptTokens: 0,
    baseToolsDefTokens: 0,
    channelWeights: createEmptyChannelWeights(),

    // Completed turns & per-step LLM call history
    turns: new Map(),
    steps: [],
  };
}

function finalizeUsageObj(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const inputTokens = Math.max(0, Number(raw.input_tokens || 0));
  const cachedInputTokens = Math.min(inputTokens, Math.max(0, Number(raw.cached_input_tokens || 0)));
  const cacheWriteTokens = Math.max(0, Number(raw.cache_write_input_tokens || 0));
  const outputTokens = Math.max(0, Number(raw.output_tokens || 0));
  const reasoningTokens = Math.min(outputTokens, Math.max(0, Number(raw.reasoning_output_tokens || 0)));
  const totalTokens = Math.max(inputTokens + outputTokens, Number(raw.total_tokens || 0));
  return {
    inputTokens,
    cachedInputTokens,
    cacheWriteTokens,
    outputTokens,
    reasoningTokens,
    totalTokens,
  };
}

function normalizeRateLimits(raw, tsMs) {
  if (!raw || typeof raw !== 'object') return null;
  const normBucket = (b) => {
    if (!b || typeof b !== 'object') return null;
    const usedPercent = Number(b.used_percent);
    if (!Number.isFinite(usedPercent)) return null;
    const clampedUsed = Math.min(100, Math.max(0, usedPercent));
    return {
      usedPercent: clampedUsed,
      remainingPercent: Math.max(0, Number((100 - clampedUsed).toFixed(1))),
      windowMinutes: Number(b.window_minutes || 0),
      resetsAt: Number(b.resets_at || 0),
    };
  };
  const primary = normBucket(raw.primary);
  const secondary = normBucket(raw.secondary);
  if (!primary && !secondary) return null;
  return {
    limitId: String(raw.limit_id || 'codex'),
    limitName: raw.limit_name ? String(raw.limit_name) : null,
    planType: raw.plan_type ? String(raw.plan_type) : null,
    primary,
    secondary,
    credits: raw.credits && typeof raw.credits === 'object' ? {
      hasCredits: Boolean(raw.credits.has_credits),
      unlimited: Boolean(raw.credits.unlimited),
      balance: String(raw.credits.balance ?? '0'),
    } : null,
    updatedAtMs: tsMs || Date.now(),
  };
}

function recordStep(state, {
  tsMs,
  turnId,
  rootTurnId,
  responseId,
  usage,
  pricingCatalog,
}) {
  const stepEndMs = tsMs || state.lastEventAtMs || Date.now();
  const reqStart = state.requestReadyMs || state.activeTurnStartedMs || 0;
  let firstOut = state.firstModelOutputMs || 0;
  let ttftMs = null;

  if (reqStart > 0 && firstOut >= reqStart && firstOut <= stepEndMs + 1000) {
    ttftMs = Math.max(0, firstOut - reqStart);
  } else if (reqStart > 0 && stepEndMs >= reqStart) {
    // Fallback if item_completed lacked started_at_ms
    const turn = state.turns.get(turnId || state.currentTurnId);
    if (turn && turn.stepCount === 0 && Number.isFinite(turn.officialTtftMs)) {
      ttftMs = turn.officialTtftMs;
    }
  }

  let totalDurationMs = null;
  if (reqStart > 0 && stepEndMs >= reqStart) {
    totalDurationMs = Math.max(50, stepEndMs - reqStart);
  }

  let genDurationMs = null;
  const outputEnd = state.lastModelOutputEndMs > firstOut && state.lastModelOutputEndMs <= stepEndMs + 500
    ? Math.max(state.lastModelOutputEndMs, stepEndMs)
    : stepEndMs;
  if (firstOut > 0 && outputEnd > firstOut) {
    genDurationMs = Math.max(100, outputEnd - firstOut);
  } else if (totalDurationMs != null && ttftMs != null && totalDurationMs > ttftMs) {
    genDurationMs = Math.max(100, totalDurationMs - ttftMs);
  } else if (totalDurationMs != null) {
    genDurationMs = Math.max(100, totalDurationMs);
  }

  // Guard against degenerate sub-300ms windows (e.g. tool-call-only step missing stream start)
  if (
    genDurationMs != null &&
    totalDurationMs != null &&
    totalDurationMs > genDurationMs &&
    genDurationMs < 350 &&
    usage.outputTokens > 60
  ) {
    genDurationMs = totalDurationMs;
  }

  // Guard against multi-hour idle pauses inflating duration
  if (totalDurationMs != null && totalDurationMs > 30 * 60 * 1000) {
    totalDurationMs = null;
    genDurationMs = null;
    ttftMs = null;
  }
  if (genDurationMs != null && genDurationMs > 20 * 60 * 1000) {
    genDurationMs = null;
  }

  const outTokens = usage.outputTokens;
  const reasoningTokens = usage.reasoningTokens;
  const textTokens = Math.max(0, outTokens - reasoningTokens);
  const tps = genDurationMs && outTokens > 0 ? outTokens / (genDurationMs / 1000) : null;
  const totalTps = totalDurationMs && outTokens > 0 ? outTokens / (totalDurationMs / 1000) : null;
  const cacheHitRate = usage.inputTokens > 0 ? usage.cachedInputTokens / usage.inputTokens : 0;

  const model = state.currentModel || 'unknown';
  const effort = state.currentEffort || '';
  const cost = pricingCatalog
    ? pricingCatalog.estimateCost({
        modelId: model,
        inputTokens: usage.inputTokens,
        cachedInputTokens: usage.cachedInputTokens,
        outputTokens: outTokens,
      })
    : { known: false, totalUsd: null, cacheSavedUsd: 0 };

  const step = {
    index: state.steps.length + 1,
    timestampMs: stepEndMs,
    turnId: turnId || state.currentTurnId || '',
    rootTurnId: rootTurnId || state.currentRootTurnId || turnId || '',
    turnPrompt: state.turns.get(turnId || state.currentTurnId)?.userPrompt || state.currentUserPrompt || '',
    responseId: responseId || '',
    model,
    effort,
    inputTokens: usage.inputTokens,
    cachedInputTokens: usage.cachedInputTokens,
    uncachedInputTokens: Math.max(0, usage.inputTokens - usage.cachedInputTokens),
    cacheWriteTokens: usage.cacheWriteTokens,
    outputTokens: outTokens,
    reasoningTokens,
    textTokens,
    totalTokens: usage.totalTokens,
    cacheHitRate,
    ttftMs: ttftMs != null ? Math.round(ttftMs) : null,
    genDurationMs: genDurationMs != null ? Math.round(genDurationMs) : null,
    totalDurationMs: totalDurationMs != null ? Math.round(totalDurationMs) : null,
    tps: tps != null && Number.isFinite(tps) && tps < 2000 ? Number(tps.toFixed(1)) : null,
    totalTps: totalTps != null && Number.isFinite(totalTps) && totalTps < 2000 ? Number(totalTps.toFixed(1)) : null,
    costKnown: cost.known,
    costUsd: cost.totalUsd,
    cacheSavedUsd: cost.cacheSavedUsd || 0,
    isCompaction: state.pendingCompactionInStep,
    toolCallCount: state.pendingToolCallsInStep,
  };

  state.steps.push(step);

  const turn = state.turns.get(step.turnId);
  if (turn) {
    turn.stepCount += 1;
    turn.lastStepIndex = step.index;
  }

  // Advance timing baseline for the next step in the same turn
  state.requestReadyMs = stepEndMs;
  state.firstModelOutputMs = 0;
  state.lastModelOutputEndMs = 0;
  state.pendingToolCallsInStep = 0;
  state.pendingCompactionInStep = false;
}

function processLine(state, line, pricingCatalog) {
  if (!line || line[0] !== '{') return;
  let obj;
  try {
    obj = JSON.parse(line);
  } catch {
    return;
  }

  const tsMs = parseTsMs(obj.timestamp);
  if (tsMs > 0) {
    if (!state.createdAtMs || tsMs < state.createdAtMs) state.createdAtMs = tsMs;
    if (tsMs > state.lastEventAtMs) state.lastEventAtMs = tsMs;
  }

  const type = obj.type;
  const payload = obj.payload;

  if (type === 'session_meta' && payload) {
    state.sessionId = String(payload.session_id || payload.id || state.sessionId || '');
    state.cwd = String(payload.cwd || state.cwd || '');
    state.source = typeof payload.source === 'string'
      ? payload.source
      : payload.source
        ? JSON.stringify(payload.source)
        : state.source;
    state.originator = String(payload.originator || state.originator || '');
    state.modelProvider = String(payload.model_provider || state.modelProvider || 'openai');
    if (Number(payload.context_window) > 0 && !state.modelContextWindow) {
      state.modelContextWindow = Number(payload.context_window);
    }
    if (payload.base_instructions) {
      const est = estimateTokensFromObj(payload.base_instructions);
      state.baseSystemPromptTokens = Math.max(state.baseSystemPromptTokens, est);
      state.channelWeights.systemPrompt = Math.max(state.channelWeights.systemPrompt, est);
    }
    return;
  }

  if (type === 'turn_context' && payload) {
    if (payload.turn_id) state.currentTurnId = String(payload.turn_id);
    if (payload.root_turn_id) state.currentRootTurnId = String(payload.root_turn_id);
    if (payload.model) state.currentModel = String(payload.model);
    if (payload.effort) state.currentEffort = String(payload.effort);
    else if (payload.collaboration_mode?.settings?.reasoning_effort) {
      state.currentEffort = String(payload.collaboration_mode.settings.reasoning_effort);
    }
    const devInst = payload.collaboration_mode?.settings?.developer_instructions;
    if (devInst) {
      const est = estimateTokensFromObj(devInst);
      state.channelWeights.systemPrompt = Math.max(
        state.channelWeights.systemPrompt,
        state.baseSystemPromptTokens + est
      );
    }
    return;
  }

  if (type === 'world_state' && payload) {
    state.channelWeights.envContext += Math.min(20000, estimateTokensFromObj(payload));
    return;
  }

  if (type === 'compacted' || (type === 'event_msg' && payload?.type === 'context_compacted')) {
    const summaryEst = estimateTokensFromObj(payload) || 4000;
    state.channelWeights = createEmptyChannelWeights();
    state.channelWeights.systemPrompt = state.baseSystemPromptTokens;
    state.channelWeights.toolsDef = state.baseToolsDefTokens;
    state.channelWeights.envContext = summaryEst;
    state.pendingCompactionInStep = true;
    state.compactionCount += 1;
    return;
  }

  if (type === 'response_item' && payload) {
    const pt = payload.type;
    if (pt === 'additional_tools') {
      const est = estimateTokensFromObj(payload);
      state.baseToolsDefTokens += est;
      state.channelWeights.toolsDef += est;
    } else if (pt === 'message') {
      const role = String(payload.role || '').toLowerCase();
      const est = estimateTokensFromObj(payload.content);
      if (role === 'user') {
        state.channelWeights.userInput += est;
        const promptPreview = extractUserPromptText(payload.content);
        if (promptPreview) {
          state.currentUserPrompt = promptPreview;
          const activeTurn = state.turns.get(state.currentTurnId);
          if (activeTurn && !activeTurn.userPrompt) {
            activeTurn.userPrompt = promptPreview;
          }
        }
        if (tsMs > 0) state.requestReadyMs = tsMs;
        if (state.activeTurnId) state.activePhase = 'waiting';
      } else if (role === 'developer' || role === 'system') {
        state.channelWeights.systemPrompt += est;
      } else {
        state.channelWeights.assistantMsg += est;
        if (tsMs > 0) {
          state.lastModelOutputEndMs = Math.max(state.lastModelOutputEndMs, tsMs);
        }
        if (state.activeTurnId) state.activePhase = 'responding';
      }
    } else if (pt === 'reasoning') {
      state.channelWeights.reasoning += estimateTokensFromObj(payload.summary || payload.content || payload);
      if (tsMs > 0) {
        state.lastModelOutputEndMs = Math.max(state.lastModelOutputEndMs, tsMs);
      }
      if (state.activeTurnId) state.activePhase = 'thinking';
    } else if (pt === 'function_call' || pt === 'custom_tool_call') {
      state.channelWeights.toolCalls += estimateTokensFromObj(payload);
      state.pendingToolCallsInStep += 1;
      if (tsMs > 0) {
        state.lastModelOutputEndMs = Math.max(state.lastModelOutputEndMs, tsMs);
      }
      if (state.activeTurnId) state.activePhase = 'tool';
    } else if (pt === 'function_call_output' || pt === 'custom_tool_call_output') {
      state.channelWeights.toolResults += estimateTokensFromObj(payload.output || payload);
      // Tool output sent back to model marks start of next LLM request!
      if (tsMs > 0) {
        state.requestReadyMs = tsMs;
        state.firstModelOutputMs = 0;
        state.lastModelOutputEndMs = 0;
      }
      if (state.activeTurnId) state.activePhase = 'waiting';
    }
    return;
  }

  if (type === 'token_usage_record' && payload) {
    state.hasTokenUsageRecords = true;
    const stepUsage = finalizeUsageObj(payload.usage);
    const threadUsage = finalizeUsageObj(payload.thread_token_usage);
    if (threadUsage) state.totalUsage = threadUsage;
    if (stepUsage) {
      state.lastUsage = stepUsage;
      recordStep(state, {
        tsMs,
        turnId: payload.turn_id,
        rootTurnId: payload.root_turn_id,
        responseId: payload.response_id,
        usage: stepUsage,
        pricingCatalog,
      });
    }
    return;
  }

  if (type === 'event_msg' && payload) {
    const pt = payload.type;
    if (pt === 'task_started') {
      const turnId = String(payload.turn_id || '');
      const startedMs = parseTsMs(payload.started_at) || tsMs;
      state.activeTurnId = turnId;
      state.currentTurnId = turnId;
      state.currentRootTurnId = String(payload.root_turn_id || turnId);
      state.activeTurnStartedMs = startedMs;
      state.activePhase = 'waiting';
      state.requestReadyMs = startedMs;
      state.firstModelOutputMs = 0;
      state.lastModelOutputEndMs = 0;
      if (Number(payload.model_context_window) > 0) {
        state.modelContextWindow = Number(payload.model_context_window);
      }
      state.turns.set(turnId, {
        turnId,
        rootTurnId: state.currentRootTurnId,
        userPrompt: '',
        startedAtMs: startedMs,
        completedAtMs: 0,
        durationMs: null,
        officialTtftMs: null,
        status: 'inProgress',
        stepCount: 0,
        lastStepIndex: 0,
      });
      return;
    }

    if (pt === 'task_complete') {
      const turnId = String(payload.turn_id || state.activeTurnId || '');
      const turn = state.turns.get(turnId);
      const completedAtMs = parseTsMs(payload.completed_at) || tsMs;
      const officialTtftMs = Number.isFinite(Number(payload.time_to_first_token_ms))
        ? Number(payload.time_to_first_token_ms)
        : null;
      if (turn) {
        turn.completedAtMs = completedAtMs;
        turn.durationMs = Number.isFinite(Number(payload.duration_ms)) ? Number(payload.duration_ms) : null;
        turn.officialTtftMs = officialTtftMs;
        turn.status = 'completed';
        // Backfill official TTFT onto first step of this turn if it had none
        if (officialTtftMs != null && turn.stepCount > 0) {
          const firstTurnStep = state.steps.find((s) => s.turnId === turnId);
          if (firstTurnStep && firstTurnStep.ttftMs == null) {
            firstTurnStep.ttftMs = Math.round(officialTtftMs);
          }
        }
      }
      if (state.activeTurnId === turnId) {
        state.activeTurnId = '';
        state.activePhase = 'idle';
      }
      return;
    }

    if (pt === 'item_completed') {
      const itemType = String(payload.item?.type || '');
      const startedMs = parseTsMs(payload.started_at_ms);
      const completedMs = parseTsMs(payload.completed_at_ms) || tsMs;
      if (itemType === 'UserMessage') {
        if (completedMs > 0) {
          state.requestReadyMs = completedMs;
          state.firstModelOutputMs = 0;
          state.lastModelOutputEndMs = 0;
        }
      } else if (itemType === 'Reasoning' || itemType === 'AgentMessage') {
        if (startedMs > 0 && (!state.firstModelOutputMs || startedMs < state.firstModelOutputMs)) {
          state.firstModelOutputMs = startedMs;
        }
        if (completedMs > 0) {
          state.lastModelOutputEndMs = Math.max(state.lastModelOutputEndMs, completedMs);
        }
      } else if (itemType === 'CommandExecution' || itemType === 'FileChange') {
        if (completedMs > 0 && completedMs > state.requestReadyMs) {
          state.requestReadyMs = completedMs;
          state.firstModelOutputMs = 0;
          state.lastModelOutputEndMs = 0;
        }
      }
      return;
    }

    if (pt === 'token_count') {
      const info = payload.info;
      if (info && typeof info === 'object') {
        if (Number(info.model_context_window) > 0) {
          state.modelContextWindow = Number(info.model_context_window);
        }
        const total = finalizeUsageObj(info.total_token_usage);
        const last = finalizeUsageObj(info.last_token_usage);
        if (total) state.totalUsage = total;
        if (last) state.lastUsage = last;

        // Fallback for older rollouts that emit only token_count without token_usage_record
        if (!state.hasTokenUsageRecords && last && total) {
          const sig = `${total.totalTokens}:${last.totalTokens}:${last.inputTokens}:${last.outputTokens}`;
          if (sig !== state.lastTokenCountSignature && last.totalTokens > 0) {
            state.lastTokenCountSignature = sig;
            recordStep(state, {
              tsMs,
              turnId: state.currentTurnId,
              rootTurnId: state.currentRootTurnId,
              responseId: '',
              usage: last,
              pricingCatalog,
            });
          }
        }
      }
      if (payload.rate_limits) {
        const rl = normalizeRateLimits(payload.rate_limits, tsMs);
        if (rl) {
          if (rl.updatedAtMs >= state.rateLimitsUpdatedAtMs) {
            state.rateLimits = rl;
            state.rateLimitsUpdatedAtMs = rl.updatedAtMs;
          }
          const pUsed = rl.primary ? rl.primary.usedPercent : null;
          const pReset = rl.primary ? rl.primary.resetsAt : 0;
          const sUsed = rl.secondary ? rl.secondary.usedPercent : null;
          const sReset = rl.secondary ? rl.secondary.resetsAt : 0;
          const prevEv = state.rateLimitEvents.length
            ? state.rateLimitEvents[state.rateLimitEvents.length - 1]
            : null;
          if (
            !prevEv ||
            prevEv.pUsed !== pUsed ||
            prevEv.sUsed !== sUsed ||
            Math.abs((prevEv.pReset || 0) - pReset) > 120 ||
            Math.abs((prevEv.sReset || 0) - sReset) > 120
          ) {
            state.rateLimitEvents.push({
              tsMs: rl.updatedAtMs,
              pUsed,
              pReset,
              sUsed,
              sReset,
              model: state.currentModel || '',
            });
            if (state.rateLimitEvents.length > 600) {
              state.rateLimitEvents.splice(0, state.rateLimitEvents.length - 600);
            }
          }
        }
      }
    }
  }
}

function buildContextBreakdown(state, modelsCache) {
  const usedTokens = state.lastUsage.inputTokens || 0;
  const cachedTokens = state.lastUsage.cachedInputTokens || 0;
  let limitTokens = state.modelContextWindow || 0;
  if (!limitTokens && state.currentModel && modelsCache instanceof Map) {
    const mc = modelsCache.get(state.currentModel.toLowerCase());
    if (mc) limitTokens = mc.effectiveContextWindow || mc.contextWindow || 0;
  }
  if (!limitTokens) limitTokens = 272000;

  const rawWeights = { ...state.channelWeights };
  const sumRaw = Object.values(rawWeights).reduce((acc, v) => acc + Math.max(0, v), 0);

  const channels = CONTEXT_CHANNELS.map((ch) => {
    let tokens = 0;
    if (usedTokens > 0 && sumRaw > 0) {
      tokens = Math.round((Math.max(0, rawWeights[ch.id] || 0) / sumRaw) * usedTokens);
    }
    return {
      id: ch.id,
      label: ch.label,
      colorVar: ch.colorVar,
      tokens,
      percentOfUsed: usedTokens > 0 ? tokens / usedTokens : 0,
      percentOfLimit: limitTokens > 0 ? tokens / limitTokens : 0,
    };
  });

  // Adjust rounding drift into largest channel so sum matches usedTokens exactly
  if (usedTokens > 0) {
    const sumScaled = channels.reduce((a, c) => a + c.tokens, 0);
    const diff = usedTokens - sumScaled;
    if (diff !== 0) {
      const largest = channels.reduce((best, c) => (c.tokens > best.tokens ? c : best), channels[0]);
      largest.tokens = Math.max(0, largest.tokens + diff);
      largest.percentOfUsed = largest.tokens / usedTokens;
      largest.percentOfLimit = limitTokens > 0 ? largest.tokens / limitTokens : 0;
    }
  }

  return {
    usedTokens,
    limitTokens,
    ratio: limitTokens > 0 ? Math.min(1, usedTokens / limitTokens) : 0,
    cachedTokens,
    uncachedTokens: Math.max(0, usedTokens - cachedTokens),
    cacheHitRate: usedTokens > 0 ? cachedTokens / usedTokens : 0,
    channels: channels.filter((c) => c.tokens > 0).sort((a, b) => b.tokens - a.tokens),
  };
}

export class RolloutParserCache {
  constructor({ pricingCatalog = null, modelsCache = null } = {}) {
    this.pricingCatalog = pricingCatalog;
    this.modelsCache = modelsCache;
    this.cache = new Map();
  }

  setModelsCache(modelsCache) {
    this.modelsCache = modelsCache;
  }

  parseFile(filePath) {
    if (!filePath) return null;
    let stat;
    try {
      stat = statSync(filePath);
    } catch {
      this.cache.delete(filePath);
      return null;
    }

    let state = this.cache.get(filePath);
    if (state && state.fileSize === stat.size && state.mtimeMs === stat.mtimeMs) {
      if (state.summary.isRunning && Date.now() - state.mtimeMs >= RUNNING_FILE_GRACE_MS) {
        state.summary = this.#buildSummary(state);
      }
      return state.summary;
    }

    // If file shrank or was rewritten, restart from byte 0
    if (!state || stat.size < state.byteOffset) {
      state = createInitialState(filePath);
      this.cache.set(filePath, state);
    }

    const bytesToRead = stat.size - state.byteOffset;
    if (bytesToRead > 0) {
      let fd;
      try {
        fd = openSync(filePath, 'r');
        const chunkSize = 256 * 1024;
        let offset = state.byteOffset;
        let remaining = bytesToRead;
        while (remaining > 0) {
          const len = Math.min(chunkSize, remaining);
          const buf = Buffer.allocUnsafe(len);
          const bytesRead = readSync(fd, buf, 0, len, offset);
          if (bytesRead <= 0) break;
          offset += bytesRead;
          remaining -= bytesRead;

          const text = state.remainder + buf.subarray(0, bytesRead).toString('utf8');
          const lines = text.split('\n');
          state.remainder = lines.pop() ?? '';
          for (let i = 0; i < lines.length; i += 1) {
            const line = lines[i].trim();
            if (line) processLine(state, line, this.pricingCatalog);
          }
        }
        state.byteOffset = offset;
      } catch {
        // Return partial state on transient read error
      } finally {
        if (fd !== undefined) {
          try { closeSync(fd); } catch {}
        }
      }
    }

    state.fileSize = stat.size;
    state.mtimeMs = stat.mtimeMs;
    state.summary = this.#buildSummary(state);
    return state.summary;
  }

  #buildSummary(state) {
    const steps = state.steps;
    const lastStep = steps.length > 0 ? steps[steps.length - 1] : null;
    const nonCompactionSteps = steps.filter((s) => !s.isCompaction);

    let tpsWeightedOut = 0;
    let tpsWeightedMs = 0;
    let ttftSum = 0;
    let ttftCount = 0;
    let totalCostUsd = 0;
    let hasKnownCost = false;
    let totalCacheSavedUsd = 0;
    let sumOutput = 0;
    let sumReasoning = 0;
    let sumInput = 0;
    let sumCached = 0;

    for (const s of steps) {
      sumOutput += s.outputTokens;
      sumReasoning += s.reasoningTokens;
      sumInput += s.inputTokens;
      sumCached += s.cachedInputTokens;
      if (s.costKnown && s.costUsd != null) {
        totalCostUsd += s.costUsd;
        hasKnownCost = true;
      }
      totalCacheSavedUsd += s.cacheSavedUsd || 0;
    }

    for (const s of nonCompactionSteps) {
      if (s.tps != null && s.tps > 0 && s.genDurationMs > 0 && s.outputTokens > 0) {
        tpsWeightedOut += s.outputTokens;
        tpsWeightedMs += s.genDurationMs;
      }
      if (s.ttftMs != null && s.ttftMs >= 0) {
        ttftSum += s.ttftMs;
        ttftCount += 1;
      }
    }

    const activeTurn = state.activeTurnId ? state.turns.get(state.activeTurnId) : null;
    const nowMs = Date.now();
    const recentlyModified = nowMs - state.mtimeMs < RUNNING_FILE_GRACE_MS;
    const isRunning = Boolean(activeTurn && activeTurn.status === 'inProgress' && recentlyModified);

    let lastKnownTtftMs = null;
    let lastKnownTps = null;
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      if (lastKnownTtftMs == null && steps[i].ttftMs != null && steps[i].ttftMs >= 0) {
        lastKnownTtftMs = steps[i].ttftMs;
      }
      if (lastKnownTps == null && !steps[i].isCompaction && steps[i].tps != null && steps[i].tps > 0) {
        lastKnownTps = steps[i].tps;
      }
      if (lastKnownTtftMs != null && lastKnownTps != null) break;
    }

    return {
      filePath: state.filePath,
      fileSize: state.fileSize,
      mtimeMs: state.mtimeMs,
      sessionId: state.sessionId,
      cwd: state.cwd,
      source: state.source,
      originator: state.originator,
      modelProvider: state.modelProvider,
      createdAtMs: state.createdAtMs,
      lastEventAtMs: state.lastEventAtMs || state.mtimeMs,
      currentModel: state.currentModel || lastStep?.model || '',
      currentEffort: state.currentEffort || lastStep?.effort || '',
      isRunning,
      activeTurnId: isRunning ? state.activeTurnId : '',
      activeTurnStartedMs: isRunning ? state.activeTurnStartedMs : 0,
      activePhase: isRunning ? state.activePhase || 'waiting' : 'idle',
      compactionCount: state.compactionCount,

      stepCount: steps.length,
      steps,
      lastStep,

      avgTps: tpsWeightedMs > 0 ? Number((tpsWeightedOut / (tpsWeightedMs / 1000)).toFixed(1)) : null,
      avgTtftMs: ttftCount > 0 ? Math.round(ttftSum / ttftCount) : null,
      latestTps: lastStep?.tps ?? null,
      lastKnownTps,
      latestTtftMs: lastStep?.ttftMs ?? null,
      lastKnownTtftMs,
      latestStepCostUsd: lastStep?.costUsd ?? null,

      totalUsage: {
        inputTokens: Math.max(state.totalUsage.inputTokens, sumInput),
        cachedInputTokens: Math.max(state.totalUsage.cachedInputTokens, sumCached),
        outputTokens: Math.max(state.totalUsage.outputTokens, sumOutput),
        reasoningTokens: Math.max(state.totalUsage.reasoningTokens, sumReasoning),
        textTokens: Math.max(0, Math.max(state.totalUsage.outputTokens, sumOutput) - Math.max(state.totalUsage.reasoningTokens, sumReasoning)),
        totalTokens: Math.max(state.totalUsage.totalTokens, sumInput + sumOutput),
        cacheHitRate: sumInput > 0 ? sumCached / sumInput : 0,
      },
      totalCostKnown: hasKnownCost,
      totalCostUsd: hasKnownCost ? totalCostUsd : null,
      totalCacheSavedUsd,

      context: buildContextBreakdown(state, this.modelsCache),
      rateLimits: state.rateLimits,
      rateLimitsUpdatedAtMs: state.rateLimitsUpdatedAtMs,
      rateLimitEvents: state.rateLimitEvents,
    };
  }
}

export function parseRolloutContentForTest(jsonlText, pricingCatalog = null, modelsCache = null) {
  const state = createInitialState('<memory>');
  const lines = String(jsonlText || '').split(/\r?\n/);
  for (const l of lines) {
    const trimmed = l.trim();
    if (trimmed) processLine(state, trimmed, pricingCatalog);
  }
  state.mtimeMs = Date.now();
  const cache = new RolloutParserCache({ pricingCatalog, modelsCache });
  // Reuse internal summary via temporary fileless build
  const steps = state.steps;
  const lastStep = steps.length ? steps[steps.length - 1] : null;
  const nonComp = steps.filter((s) => !s.isCompaction);
  const tpsList = nonComp.map((s) => s.tps).filter((v) => v != null && v > 0);
  const ttftList = nonComp.map((s) => s.ttftMs).filter((v) => v != null && v >= 0);
  return {
    sessionId: state.sessionId,
    currentModel: state.currentModel,
    currentEffort: state.currentEffort,
    steps,
    lastStep,
    avgTps: tpsList.length ? Number((tpsList.reduce((a, b) => a + b, 0) / tpsList.length).toFixed(1)) : null,
    avgTtftMs: ttftList.length ? Math.round(ttftList.reduce((a, b) => a + b, 0) / ttftList.length) : null,
    context: buildContextBreakdown(state, modelsCache),
    rateLimits: state.rateLimits,
    rateLimitEvents: state.rateLimitEvents,
    totalUsage: state.totalUsage,
  };
}
