/**
 * @fileoverview Settings normalization and atomic JSON persistence.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import {
  ACCENT_THEMES,
  AVAILABLE_CAPSULE_SLOTS,
  AVAILABLE_OVERVIEW_METRICS,
  DEFAULT_SETTINGS,
} from '../shared/constants.mjs';

const VALID_TOKEN_PARTS = new Set(['context', 'in', 'new', 'cache', 'out', 'think', 'text']);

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

export function normalizeSettings(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const capsuleSlots = Array.isArray(src.capsuleSlots)
    ? [...new Set(src.capsuleSlots.filter((s) => AVAILABLE_CAPSULE_SLOTS.includes(s)))].slice(0, 5)
    : [...DEFAULT_SETTINGS.capsuleSlots];
  if (capsuleSlots.length === 0) capsuleSlots.push('tps', 'ttft', 'context');

  let overviewMetrics = Array.isArray(src.overviewMetrics)
    ? [...new Set(src.overviewMetrics.filter((m) => AVAILABLE_OVERVIEW_METRICS.includes(m)))].slice(0, 9)
    : [...DEFAULT_SETTINGS.overviewMetrics];
  // Migrate untouched v1.0/v1.2 default 4-card set to Antigravity-aligned default 4-card set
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
  const mountMode = ['topbar', 'floating', 'disabled'].includes(src.mountMode)
    ? src.mountMode
    : DEFAULT_SETTINGS.mountMode;
  const popoverWidthMode = ['auto', 'fixed'].includes(src.popoverWidthMode)
    ? src.popoverWidthMode
    : DEFAULT_SETTINGS.popoverWidthMode;
  const quotaDisplayMode = ['remaining', 'used'].includes(src.quotaDisplayMode)
    ? src.quotaDisplayMode
    : DEFAULT_SETTINGS.quotaDisplayMode;
  const modelNaming = ['short', 'raw', 'display'].includes(src.modelNaming)
    ? src.modelNaming
    : DEFAULT_SETTINGS.modelNaming;
  const tokenFormat = normalizeTokenFormat(src.tokenFormat, src.tokenColumnMode);

  const popoverWidthNum = Number(src.popoverWidth);
  const popoverWidth = Number.isFinite(popoverWidthNum)
    ? Math.min(960, Math.max(440, Math.round(popoverWidthNum)))
    : DEFAULT_SETTINGS.popoverWidth;

  const fxNum = Number(src.fxUsdToCny);
  const fxUsdToCny = Number.isFinite(fxNum) && fxNum > 0.1 && fxNum < 100
    ? Number(fxNum.toFixed(4))
    : DEFAULT_SETTINGS.fxUsdToCny;

  const pollNum = Number(src.pollIntervalMs);
  const pollIntervalMs = Number.isFinite(pollNum)
    ? Math.min(10000, Math.max(500, Math.round(pollNum)))
    : DEFAULT_SETTINGS.pollIntervalMs;

  const cdpPorts = Array.isArray(src.cdpPorts)
    ? src.cdpPorts
        .map((p) => Number(p))
        .filter((p) => Number.isInteger(p) && p >= 1024 && p <= 65535)
    : [...DEFAULT_SETTINGS.cdpPorts];

  return {
    settingsSchemaVersion: 2,
    language: src.language === 'en' ? 'en' : 'zh-CN',
    modernUi: src.modernUi !== false,
    themeMode,
    accentTheme,
    fontScale,
    currency,
    fxUsdToCny,
    mountMode,
    popoverWidthMode,
    popoverWidth,
    showRunningBadge: src.showRunningBadge !== false,
    capsuleSlots,
    overviewMetrics,
    quotaDisplayMode,
    modelNaming,
    tokenFormat,
    showTurnRail: src.showTurnRail !== false,
    colorizeTps: src.colorizeTps !== false,
    showSubagentsInSteps: src.showSubagentsInSteps !== false,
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
