/**
 * @fileoverview Shared constants, defaults, and protocol identifiers for Codex Usage & Speed Monitor.
 */

export const PLUGIN_ID = 'codex-usage-monitor';
export const PLUGIN_VERSION = '1.4.0';

export const DEFAULT_HTTP_HOST = '127.0.0.1';
export const DEFAULT_HTTP_PORT = 8789;
export const DEFAULT_CDP_PORTS = Object.freeze([9229, 9222, 9223, 9333]);

export const OVERLAY_GLOBAL_KEY = '__CODEX_USAGE_MONITOR_OVERLAY__';
export const OVERLAY_RPC_BINDING = '__codexUsageMonitorRpc';
export const CAPSULE_HOST_ID = 'cx-usage-monitor-capsule';
export const PORTAL_HOST_ID = 'cx-usage-monitor-portal';

export const AVAILABLE_CAPSULE_SLOTS = Object.freeze([
  'tps',
  'ttft',
  'context',
  'cache',
  'cost',
  'quota5h',
  'quotaWeek',
  'tokens',
  'avgTps',
]);

export const AVAILABLE_OVERVIEW_METRICS = Object.freeze([
  'tps',
  'ttft',
  'avgTps',
  'stepCost',
  'sessionCost',
  'cacheRate',
  'quota5h',
  'quotaWeek',
  'sessionTokens',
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

export const DEFAULT_SETTINGS = Object.freeze({
  language: 'zh-CN',
  modernUi: true,
  themeMode: 'auto', // auto | light | dark
  accentTheme: 'blue', // blue | emerald | violet | amber | rose | slate
  fontScale: 'md', // sm | md | lg | xl
  currency: 'USD', // USD | CNY
  fxUsdToCny: 7.25,
  mountMode: 'topbar', // topbar | floating | disabled
  popoverWidthMode: 'auto', // auto | fixed
  popoverWidth: 560,
  showRunningBadge: true,
  capsuleSlots: ['tps', 'ttft', 'context'],
  overviewMetrics: ['tps', 'ttft', 'avgTps', 'stepCost'],
  quotaDisplayMode: 'used', // used | remaining
  modelNaming: 'short', // short | raw | display
  tokenFormat: 'context:think:text', // custom colon-separated tokens: context, in, new, cache, out, think, text
  showTurnRail: true,
  colorizeTps: true,
  showSubagentsInSteps: true,
  cdpPorts: [9229, 9222],
  pollIntervalMs: 1200,
});
