/**
 * @fileoverview Settings normalization, schema migration, threshold/preset sanitization, and atomic JSON persistence.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import {
  ACCENT_THEMES,
  AVAILABLE_ANALYTICS_MODULES,
  AVAILABLE_CAPSULE_SLOTS,
  AVAILABLE_OVERVIEW_METRICS,
  DEFAULT_SETTINGS,
  DEFAULT_THRESHOLD_RULES,
} from '../shared/constants.mjs';

const VALID_TOKEN_PARTS = new Set(['context', 'in', 'new', 'cache', 'out', 'think', 'text']);
const HEX_OR_CSS_COLOR_RE = /^(?:#[0-9a-fA-F]{3,8}|(?:rgb|hsl)a?\([^)]{3,40}\))$/;

export function resolveDataDir(env = process.env, homeDir = homedir()) {
  const explicit = String(env?.CODEX_USAGE_MONITOR_DATA_DIR || '').trim();
  if (explicit) return explicit;
  return join(homeDir, '.codex', 'usage-monitor-data');
}

export function writeFileAtomicSync(filePath, content) {
  const dir = dirname(filePath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpPath, content, 'utf8');
  renameSync(tmpPath, filePath);
}

export function normalizeTokenFormat(raw, legacyMode) {
  if (typeof raw === 'string' && raw.trim()) {
    const parts = raw
      .trim()
      .toLowerCase()
      .split(/[:/,\s]+/)
      .filter((p) => VALID_TOKEN_PARTS.has(p));
    if (parts.length >= 2 && parts.length <= 4) {
      return parts.join(':');
    }
  }
  if (legacyMode === 'in_out_cache') return 'in:out:cache';
  return DEFAULT_SETTINGS.tokenFormat;
}

function clampColor(val, fallback) {
  const s = String(val || '').trim();
  return HEX_OR_CSS_COLOR_RE.test(s) ? s : fallback;
}

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

export function normalizeThresholdRules(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const d = DEFAULT_THRESHOLD_RULES;
  const sp = src.speed && typeof src.speed === 'object' ? src.speed : {};
  const tt = src.ttft && typeof src.ttft === 'object' ? src.ttft : {};
  const cx = src.context && typeof src.context === 'object' ? src.context : {};
  const qt = src.quota && typeof src.quota === 'object' ? src.quota : {};
  const ca = src.cache && typeof src.cache === 'object' ? src.cache : {};

  const warnBelow = clampNum(sp.warnBelow, 1, 200, d.speed.warnBelow);
  const fastAbove = Math.max(warnBelow + 5, clampNum(sp.fastAbove, 5, 500, d.speed.fastAbove));
  const ttWarn = clampNum(tt.warnAboveSec, 0.5, 60, d.ttft.warnAboveSec);
  const ttDanger = Math.max(ttWarn + 1, clampNum(tt.dangerAboveSec, 1, 180, d.ttft.dangerAboveSec));
  const cxWarn = clampNum(cx.warnAbovePct, 10, 95, d.context.warnAbovePct);
  const cxDanger = Math.max(cxWarn + 5, clampNum(cx.dangerAbovePct, 20, 99, d.context.dangerAbovePct));
  const qtWarn = clampNum(qt.warnAbovePct, 20, 95, d.quota.warnAbovePct);
  const qtDanger = Math.max(qtWarn + 2, clampNum(qt.dangerAbovePct, 30, 100, d.quota.dangerAbovePct));
  const caWarn = clampNum(ca.warnBelowPct, 5, 90, d.cache.warnBelowPct);
  const caGood = Math.max(caWarn + 5, clampNum(ca.goodAbovePct, 15, 99, d.cache.goodAbovePct));

  return {
    speed: {
      warnBelow,
      fastAbove,
      slowColor: clampColor(sp.slowColor, d.speed.slowColor),
      okColor: clampColor(sp.okColor, d.speed.okColor),
      fastColor: clampColor(sp.fastColor, d.speed.fastColor),
    },
    ttft: {
      warnAboveSec: ttWarn,
      dangerAboveSec: ttDanger,
      okColor: clampColor(tt.okColor, d.ttft.okColor),
      warnColor: clampColor(tt.warnColor, d.ttft.warnColor),
      dangerColor: clampColor(tt.dangerColor, d.ttft.dangerColor),
    },
    context: {
      warnAbovePct: cxWarn,
      dangerAbovePct: cxDanger,
      okColor: clampColor(cx.okColor, d.context.okColor),
      warnColor: clampColor(cx.warnColor, d.context.warnColor),
      dangerColor: clampColor(cx.dangerColor, d.context.dangerColor),
    },
    quota: {
      warnAbovePct: qtWarn,
      dangerAbovePct: qtDanger,
      okColor: clampColor(qt.okColor, d.quota.okColor),
      warnColor: clampColor(qt.warnColor, d.quota.warnColor),
      dangerColor: clampColor(qt.dangerColor, d.quota.dangerColor),
    },
    cache: {
      warnBelowPct: caWarn,
      goodAbovePct: caGood,
      lowColor: clampColor(ca.lowColor, d.cache.lowColor),
      midColor: clampColor(ca.midColor, d.cache.midColor),
      goodColor: clampColor(ca.goodColor, d.cache.goodColor),
    },
  };
}

function normalizePresets(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id || '').trim().slice(0, 48);
    const name = String(item.name || '').trim().slice(0, 32);
    if (!id || !name || seen.has(id) || !item.patch || typeof item.patch !== 'object') continue;
    seen.add(id);
    out.push({ id, name, savedAtMs: Number(item.savedAtMs) || Date.now(), patch: item.patch });
    if (out.length >= 8) break;
  }
  return out;
}

export function normalizeSettings(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const capsuleSlots = Array.isArray(src.capsuleSlots)
    ? [...new Set(src.capsuleSlots.filter((s) => AVAILABLE_CAPSULE_SLOTS.includes(s)))].slice(0, 6)
    : [...DEFAULT_SETTINGS.capsuleSlots];
  if (capsuleSlots.length === 0) capsuleSlots.push('tps', 'ttft', 'context');

  const composerSlots = Array.isArray(src.composerSlots)
    ? [...new Set(src.composerSlots.filter((s) => AVAILABLE_CAPSULE_SLOTS.includes(s)))].slice(0, 6)
    : [...DEFAULT_SETTINGS.composerSlots];
  if (composerSlots.length === 0) composerSlots.push('tps', 'context', 'cache');

  let overviewMetrics = Array.isArray(src.overviewMetrics)
    ? [...new Set(src.overviewMetrics.filter((m) => AVAILABLE_OVERVIEW_METRICS.includes(m)))].slice(0, 8)
    : [...DEFAULT_SETTINGS.overviewMetrics];
  const schemaVersion = Number(src.settingsSchemaVersion || 1);
  if (
    schemaVersion < 2 &&
    overviewMetrics.length === 4 &&
    overviewMetrics[0] === 'tps' &&
    overviewMetrics[1] === 'ttft' &&
    overviewMetrics[2] === 'cacheRate' &&
    overviewMetrics[3] === 'sessionCost'
  ) {
    overviewMetrics = [...DEFAULT_SETTINGS.overviewMetrics];
  }
  if (overviewMetrics.length === 0) overviewMetrics.push(...DEFAULT_SETTINGS.overviewMetrics);

  const kpiSpans = {};
  if (src.kpiSpans && typeof src.kpiSpans === 'object') {
    for (const [k, v] of Object.entries(src.kpiSpans)) {
      if (AVAILABLE_OVERVIEW_METRICS.includes(k) && (v === 1 || v === 2)) {
        kpiSpans[k] = v;
      }
    }
  }

  const analyticsModules = Array.isArray(src.analyticsModules)
    ? [...new Set(src.analyticsModules.filter((m) => AVAILABLE_ANALYTICS_MODULES.includes(m)))]
    : [...DEFAULT_SETTINGS.analyticsModules];

  const themeMode = ['auto', 'light', 'dark'].includes(src.themeMode)
    ? src.themeMode
    : DEFAULT_SETTINGS.themeMode;
  const accentTheme = Object.prototype.hasOwnProperty.call(ACCENT_THEMES, src.accentTheme)
    ? src.accentTheme
    : DEFAULT_SETTINGS.accentTheme;
  const fontScale = ['sm', 'md', 'lg', 'xl'].includes(src.fontScale)
    ? src.fontScale
    : DEFAULT_SETTINGS.fontScale;
  const currency = ['USD', 'CNY'].includes(src.currency) ? src.currency : DEFAULT_SETTINGS.currency;
  const tokenUnitMode = ['si', 'cjk', 'auto'].includes(src.tokenUnitMode)
    ? src.tokenUnitMode
    : DEFAULT_SETTINGS.tokenUnitMode;
  const mountMode = ['topbar', 'composer', 'both', 'floating', 'disabled'].includes(src.mountMode)
    ? src.mountMode
    : DEFAULT_SETTINGS.mountMode;
  const popoverWidthMode = ['auto', 'fixed'].includes(src.popoverWidthMode)
    ? src.popoverWidthMode
    : DEFAULT_SETTINGS.popoverWidthMode;
  const capsuleClickAction = ['panel', 'overview', 'analytics', 'steps', 'refresh'].includes(src.capsuleClickAction)
    ? src.capsuleClickAction
    : DEFAULT_SETTINGS.capsuleClickAction;
  const quotaSlotWindowMode = ['both', '5h', 'weekly'].includes(src.quotaSlotWindowMode)
    ? src.quotaSlotWindowMode
    : DEFAULT_SETTINGS.quotaSlotWindowMode;
  const contextLegendLayout = ['two_col', 'one_col', 'hidden'].includes(src.contextLegendLayout)
    ? src.contextLegendLayout
    : DEFAULT_SETTINGS.contextLegendLayout;
  const quotaDisplayMode = ['remaining', 'used'].includes(src.quotaDisplayMode)
    ? src.quotaDisplayMode
    : DEFAULT_SETTINGS.quotaDisplayMode;
  const quotaResetTimeFormat = ['relative', 'exact'].includes(src.quotaResetTimeFormat)
    ? src.quotaResetTimeFormat
    : DEFAULT_SETTINGS.quotaResetTimeFormat;
  const quotaPaceMarker = ['off', 'overpace', 'weekly', 'all'].includes(src.quotaPaceMarker)
    ? src.quotaPaceMarker
    : DEFAULT_SETTINGS.quotaPaceMarker;

  // Migrate legacy modelNaming -> modelDisplayBase + modelCodeMode cleanly
  const modelNaming = ['short', 'raw', 'display'].includes(src.modelNaming)
    ? src.modelNaming
    : DEFAULT_SETTINGS.modelNaming;
  let modelDisplayBase = ['official', 'raw'].includes(src.modelDisplayBase)
    ? src.modelDisplayBase
    : modelNaming === 'raw'
      ? 'raw'
      : DEFAULT_SETTINGS.modelDisplayBase;
  const modelCodeMode = ['off', 'append', 'code_only'].includes(src.modelCodeMode)
    ? src.modelCodeMode
    : DEFAULT_SETTINGS.modelCodeMode;

  const tokenFormat = normalizeTokenFormat(src.tokenFormat, src.tokenColumnMode);

  const popoverWidth = Math.round(clampNum(src.popoverWidth, 440, 1040, DEFAULT_SETTINGS.popoverWidth));
  const fxUsdToCny = Number(clampNum(src.fxUsdToCny, 0.1, 100, DEFAULT_SETTINGS.fxUsdToCny).toFixed(4));
  const pollIntervalMs = Math.round(clampNum(src.pollIntervalMs, 500, 10000, DEFAULT_SETTINGS.pollIntervalMs));

  const promptCacheTtlMinutes = clampNum(src.promptCacheTtlMinutes, 1, 120, DEFAULT_SETTINGS.promptCacheTtlMinutes);
  const promptCacheWarnBeforeSec = Math.round(
    clampNum(src.promptCacheWarnBeforeSec, 10, 600, DEFAULT_SETTINGS.promptCacheWarnBeforeSec)
  );
  const promptCacheMinContextPct = Math.round(
    clampNum(src.promptCacheMinContextPct, 0, 95, DEFAULT_SETTINGS.promptCacheMinContextPct)
  );

  const cdpPorts = Array.isArray(src.cdpPorts)
    ? src.cdpPorts
        .map((p) => Number(p))
        .filter((p) => Number.isInteger(p) && p >= 1024 && p <= 65535)
    : [...DEFAULT_SETTINGS.cdpPorts];

  return {
    settingsSchemaVersion: 3,
    language: src.language === 'en' ? 'en' : 'zh-CN',
    modernUi: src.modernUi !== false,
    themeMode,
    accentTheme,
    fontScale,
    currency,
    fxUsdToCny,
    tokenUnitMode,
    mountMode,
    popoverWidthMode,
    popoverWidth,
    showRunningBadge: src.showRunningBadge !== false,
    capsuleSlots,
    composerSlots,
    capsuleClickAction,
    quotaSlotWindowMode,
    overviewMetrics,
    kpiSpans,
    contextLegendLayout,
    contextHideZero: Boolean(src.contextHideZero),
    contextShowPercent: src.contextShowPercent !== false,
    quotaDisplayMode,
    quotaResetTimeFormat,
    quotaPaceMarker,
    modelNaming: modelDisplayBase === 'raw' ? 'raw' : modelNaming,
    modelDisplayBase,
    modelCodeMode,
    hideVendorPrefix: Boolean(src.hideVendorPrefix),
    hideReasoningEffort: Boolean(src.hideReasoningEffort),
    tokenFormat,
    showTurnRail: src.showTurnRail !== false,
    colorizeTps: src.colorizeTps !== false,
    showSubagentsInSteps: src.showSubagentsInSteps !== false,
    showTimeColumn: Boolean(src.showTimeColumn),
    stepIndexCompact: Boolean(src.stepIndexCompact),
    stepTimeCompact: Boolean(src.stepTimeCompact),
    promptCacheAlertEnabled: Boolean(src.promptCacheAlertEnabled),
    promptCacheTtlMinutes,
    promptCacheWarnBeforeSec,
    promptCacheMinContextPct,
    promptCacheEdgeGlow: src.promptCacheEdgeGlow !== false,
    promptCacheComposerBanner: src.promptCacheComposerBanner !== false,
    promptCacheOsNotify: Boolean(src.promptCacheOsNotify),
    promptCacheAutoCompact: Boolean(src.promptCacheAutoCompact),
    analyticsModules,
    thresholdRules: normalizeThresholdRules(src.thresholdRules),
    layoutPresets: normalizePresets(src.layoutPresets),
    activePresetId: String(src.activePresetId || '').slice(0, 48),
    cdpPorts: cdpPorts.length ? cdpPorts : [...DEFAULT_SETTINGS.cdpPorts],
    pollIntervalMs,
  };
}

export class SettingsStore {
  constructor(dataDir = resolveDataDir()) {
    this.dataDir = dataDir;
    this.filePath = join(dataDir, 'settings.json');
    this.settings = this.load();
  }

  load() {
    try {
      if (existsSync(this.filePath)) {
        const parsed = JSON.parse(readFileSync(this.filePath, 'utf8'));
        return normalizeSettings(parsed);
      }
    } catch {
      // Fallback to defaults if corrupted
    }
    return normalizeSettings({});
  }

  get() {
    return { ...this.settings };
  }

  update(patch = {}) {
    const merged = { ...this.settings, ...(patch && typeof patch === 'object' ? patch : {}) };
    this.settings = normalizeSettings(merged);
    try {
      writeFileAtomicSync(this.filePath, JSON.stringify(this.settings, null, 2));
    } catch {
      // Keep in-memory state even if disk is read-only
    }
    return this.get();
  }

  replace(fullSettings = {}) {
    this.settings = normalizeSettings(fullSettings);
    try {
      writeFileAtomicSync(this.filePath, JSON.stringify(this.settings, null, 2));
    } catch {}
    return this.get();
  }

  reset() {
    this.settings = normalizeSettings({});
    try {
      writeFileAtomicSync(this.filePath, JSON.stringify(this.settings, null, 2));
    } catch {
      // Ignore write failures
    }
    return this.get();
  }
}
