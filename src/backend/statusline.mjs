/**
 * @fileoverview Single-line 24-bit ANSI statusLine renderer for Codex CLI terminals.
 */

import { formatCost, formatPercent, formatShortSec, formatTps } from '../shared/formatters.mjs';

export class MonitorServiceFallbackError extends Error {}

const RESET = '\x1b[0m';
const DIM = '\x1b[38;2;148;163;184m';
const GREEN = '\x1b[38;2;34;197;94m';
const AMBER = '\x1b[38;2;245;158;11m';
const RED = '\x1b[38;2;239;68;68m';
const BLUE = '\x1b[38;2;59;130;246m';
const BOLD = '\x1b[1m';
const PILL_BG = '\x1b[48;2;30;34;42m';

function pickCtxColor(ratio) {
  if (ratio >= 0.85) return RED;
  if (ratio >= 0.65) return AMBER;
  return BLUE;
}

export function printStatusLine(telemetry, { style = 'pill' } = {}) {
  const conv = telemetry?.activeConversation;
  const running = Number(telemetry?.runningCount || 0);
  const settings = telemetry?.settings || {};

  const tps = formatTps(conv?.latestTps);
  const ttft = formatShortSec(conv?.latestTtftMs);
  const ctxRatio = conv?.context?.ratio || 0;
  const ctxPct = formatPercent(ctxRatio, 0);
  const cost = formatCost(conv?.totalCostUsd, {
    currency: settings.currency,
    fxUsdToCny: settings.fxUsdToCny,
  });
  const q5 = telemetry?.rateLimits?.primary;
  const q5Text = q5 ? `5h ${q5.remainingPercent}%` : '';

  if (style === 'plain') {
    return `${running} 运行中 | ${tps} | ${ttft} | 上下文 ${ctxPct} | ${cost}${q5Text ? ` | ${q5Text}` : ''}`;
  }

  const dotColor = running > 0 ? BLUE : DIM;
  const ctxColor = pickCtxColor(ctxRatio);

  if (style === 'compact') {
    return `${dotColor}● ${running}${RESET} ${GREEN}${tps}${RESET} ${DIM}|${RESET} ${ttft} ${DIM}|${RESET} ${ctxColor}◔ ${ctxPct}${RESET}`;
  }

  return `${dotColor}●${RESET} ${running} 运行中  ${PILL_BG} ${GREEN}${BOLD}${tps}${RESET}${PILL_BG} ${DIM}|${RESET}${PILL_BG} ${ttft} ${DIM}|${RESET}${PILL_BG} ${ctxColor}◔ ${BOLD}${ctxPct}${RESET}${PILL_BG} ${RESET}`;
}
