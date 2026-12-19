/**
 * @fileoverview Shared constants, defaults, presets, threshold rules, and protocol identifiers
 * for Codex Usage & Speed Monitor v1.5.0.
 */

export const PLUGIN_ID = 'codex-usage-monitor';
export const PLUGIN_VERSION = '1.5.0';

export const DEFAULT_HTTP_HOST = '127.0.0.1';
export const DEFAULT_HTTP_PORT = 8789;
export const DEFAULT_CDP_PORTS = Object.freeze([9229, 9222, 9223, 9333]);

export const OVERLAY_GLOBAL_KEY = '__CODEX_USAGE_MONITOR_OVERLAY__';
export const OVERLAY_RPC_BINDING = '__codexUsageMonitorRpc';
export const CAPSULE_HOST_ID = 'cx-usage-monitor-capsule';
export const COMPOSER_HOST_ID = 'cx-usage-monitor-composer';
export const PORTAL_HOST_ID = 'cx-usage-monitor-portal';

export const AVAILABLE_CAPSULE_SLOTS = Object.freeze([
  'tps',
  'streamTps',
  'ttft',
  'context',
  'cache',
  'cacheTtl',
  'cost',
  'quotaAuto',
  'quota5h',
  'quotaWeek',
  'tokens',
  'avgTps',
]);

export const AVAILABLE_OVERVIEW_METRICS = Object.freeze([
  'tps',
  'streamTps',
  'ttft',
  'avgTps',
  'stepCost',
  'sessionCost',
  'cacheRate',
  'quota5h',
  'quotaWeek',
  'sessionTokens',
]);

export const AVAILABLE_ANALYTICS_MODULES = Object.freeze([
  'summary',
  'tokenBar',
  'trend',
  'congestion',
  'rankings',
  'sources',
  'monthly',
]);

export const ACCENT_THEMES = Object.freeze({
  blue: { label: '蔚蓝', color: 'hsl(217 82% 54%)', dark: 'hsl(215 92% 65%)' },
  emerald: { label: '翡翠', color: 'hsl(152 68% 38%)', dark: 'hsl(152 68% 52%)' },
  violet: { label: '紫罗兰', color: 'hsl(258 76% 58%)', dark: 'hsl(258 84% 70%)' },
  amber: { label: '琥珀', color: 'hsl(35 90% 48%)', dark: 'hsl(38 94% 58%)' },
  rose: { label: '玫红', color: 'hsl(346 78% 54%)', dark: 'hsl(346 84% 66%)' },
  slate: { label: '石墨', color: 'hsl(215 20% 42%)', dark: 'hsl(215 18% 66%)' },
});

export const CONTEXT_CHANNELS = Object.freeze([
  { id: 'systemPrompt', label: '系统与指令', colorVar: '--ctx-system-prompt' },
  { id: 'toolsDef', label: '工具定义', colorVar: '--ctx-system-tools' },
  { id: 'userInput', label: '用户消息', colorVar: '--ctx-user-input' },
  { id: 'assistantMsg', label: '模型回复', colorVar: '--ctx-assistant' },
  { id: 'reasoning', label: '推理思考', colorVar: '--ctx-reasoning' },
  { id: 'toolCalls', label: '工具调用', colorVar: '--ctx-tool-calls' },
  { id: 'toolResults', label: '工具结果', colorVar: '--ctx-tool-results' },
  { id: 'envContext', label: '环境与压缩', colorVar: '--ctx-checkpoint' },
]);

export const TOKEN_FORMAT_PRESETS = Object.freeze([
  { id: 'context:think:text', label: '上下文 / 思考 / 正文' },
  { id: 'in:out:cache', label: '输入 / 输出 / 缓存' },
  { id: 'context:new:cache', label: '上下文 / 新输入 / 缓存' },
  { id: 'in:cache:out', label: '输入 / 缓存 / 输出' },
]);

export const DEFAULT_THRESHOLD_RULES = Object.freeze({
  speed: { warnBelow: 25, fastAbove: 60, slowColor: '#d97706', okColor: '#16a34a', fastColor: '#0284c7' },
  ttft: { warnAboveSec: 5, dangerAboveSec: 12, okColor: '#16a34a', warnColor: '#d97706', dangerColor: '#dc2626' },
  context: { warnAbovePct: 65, dangerAbovePct: 85, okColor: '#2563eb', warnColor: '#d97706', dangerColor: '#dc2626' },
  quota: { warnAbovePct: 80, dangerAbovePct: 95, okColor: '#2563eb', warnColor: '#d97706', dangerColor: '#dc2626' },
  cache: { warnBelowPct: 65, goodAbovePct: 85, lowColor: '#dc2626', midColor: '#d97706', goodColor: '#16a34a' },
});

export const BUILTIN_LAYOUT_PRESETS = Object.freeze([
  {
    id: 'default',
    name: '标准均衡',
    builtin: true,
    patch: {
      mountMode: 'topbar',
      capsuleSlots: ['tps', 'ttft', 'context'],
      composerSlots: ['tps', 'context', 'cache'],
      overviewMetrics: ['tps', 'ttft', 'avgTps', 'stepCost'],
      kpiSpans: {},
      contextLegendLayout: 'two_col',
      contextHideZero: false,
      contextShowPercent: true,
      quotaPaceMarker: 'overpace',
      showTimeColumn: false,
      stepIndexCompact: false,
      stepTimeCompact: false,
      analyticsModules: ['summary', 'tokenBar', 'trend', 'congestion', 'rankings', 'sources', 'monthly'],
    },
  },
  {
    id: 'compact',
    name: '极简专注',
    builtin: true,
    patch: {
      mountMode: 'topbar',
      capsuleSlots: ['tps', 'context'],
      composerSlots: ['tps', 'context'],
      overviewMetrics: ['tps', 'ttft', 'stepCost'],
      kpiSpans: {},
      contextLegendLayout: 'one_col',
      contextHideZero: true,
      contextShowPercent: false,
      quotaPaceMarker: 'off',
      showTimeColumn: false,
      stepIndexCompact: true,
      stepTimeCompact: true,
      analyticsModules: ['summary', 'trend', 'rankings'],
    },
  },
  {
    id: 'diagnostic',
    name: '深度诊断',
    builtin: true,
    patch: {
      mountMode: 'both',
      capsuleSlots: ['tps', 'ttft', 'context', 'cache', 'quotaAuto'],
      composerSlots: ['tps', 'ttft', 'cache', 'cacheTtl'],
      overviewMetrics: ['tps', 'ttft', 'cacheRate', 'stepCost'],
      kpiSpans: {},
      contextLegendLayout: 'two_col',
      contextHideZero: false,
      contextShowPercent: true,
      quotaPaceMarker: 'all',
      promptCacheAlertEnabled: true,
      showTimeColumn: true,
      stepIndexCompact: false,
      stepTimeCompact: false,
      showTurnRail: true,
      analyticsModules: ['summary', 'tokenBar', 'congestion', 'trend', 'rankings', 'sources', 'monthly'],
    },
  },
]);

export const DEFAULT_SETTINGS = Object.freeze({
  language: 'zh-CN',
  modernUi: true,
  themeMode: 'auto', // auto | light | dark
  accentTheme: 'blue', // blue | emerald | violet | amber | rose | slate
  fontScale: 'md', // sm | md | lg | xl
  currency: 'USD', // USD | CNY
  fxUsdToCny: 7.25,
  tokenUnitMode: 'si', // si (K/M/B) | cjk (万/亿) | auto
  mountMode: 'topbar', // topbar | composer | both | floating | disabled
  popoverWidthMode: 'auto', // auto | fixed
  popoverWidth: 580,
  showRunningBadge: true,
  capsuleSlots: ['tps', 'ttft', 'context'],
  composerSlots: ['tps', 'context', 'cache'],
  capsuleClickAction: 'panel', // panel | overview | analytics | steps | refresh
  quotaSlotWindowMode: 'both', // both | 5h | weekly
  overviewMetrics: ['tps', 'ttft', 'avgTps', 'stepCost'],
  kpiSpans: {}, // { [metricId]: 1 | 2 }
  contextLegendLayout: 'two_col', // two_col | one_col | hidden
  contextHideZero: false,
  contextShowPercent: true,
  quotaDisplayMode: 'used', // used | remaining
  quotaResetTimeFormat: 'relative', // relative | exact
  quotaPaceMarker: 'overpace', // off | overpace | weekly | all
  modelNaming: 'short', // legacy alias kept for backwards compatibility
  modelDisplayBase: 'official', // official | raw
  modelCodeMode: 'off', // off | append | code_only
  hideVendorPrefix: false,
  hideReasoningEffort: false,
  tokenFormat: 'context:think:text',
  showTurnRail: true,
  colorizeTps: true,
  showSubagentsInSteps: true,
  showTimeColumn: false,
  stepIndexCompact: false,
  stepTimeCompact: false,
  // Prompt Cache Expiry Alert (opt-in)
  promptCacheAlertEnabled: false,
  promptCacheTtlMinutes: 5,
  promptCacheWarnBeforeSec: 60,
  promptCacheMinContextPct: 20,
  promptCacheEdgeGlow: true,
  promptCacheComposerBanner: true,
  promptCacheOsNotify: false,
  promptCacheAutoCompact: false,
  // Analytics customizable modules
  analyticsModules: ['summary', 'tokenBar', 'trend', 'congestion', 'rankings', 'sources', 'monthly'],
  // Global 5-family threshold & color rules
  thresholdRules: DEFAULT_THRESHOLD_RULES,
  // User-saved layout presets (up to 8)
  layoutPresets: [],
  activePresetId: 'default',
  cdpPorts: [9229, 9222],
  pollIntervalMs: 1200,
});
