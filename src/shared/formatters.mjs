/**
 * @fileoverview Pure formatting helpers for tokens, speed, latency, cost, percentages, and durations.
 */

export function formatTokens(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num < 0) return '0';
  if (num >= 1_000_000_000) return `${(num / 1_000_000_000).toFixed(2)}B`;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 10_000) return `${(num / 1_000).toFixed(1)}K`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(2)}K`;
  return String(Math.round(num));
}

export function formatTps(tps) {
  const num = Number(tps);
  if (!Number.isFinite(num) || num <= 0) return '-- t/s';
  if (num >= 100) return `${num.toFixed(0)} t/s`;
  return `${num.toFixed(1)} t/s`;
}

export function formatLatencyMs(ms) {
  const num = Number(ms);
  if (!Number.isFinite(num) || num < 0) return '--';
  if (num < 1000) return `${Math.round(num)}ms`;
  const sec = num / 1000;
  if (sec < 10) return `${sec.toFixed(2)}s`;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${m}m${rem}s`;
}

export function formatShortSec(ms) {
  const num = Number(ms);
  if (!Number.isFinite(num) || num < 0) return '--';
  const sec = num / 1000;
  if (sec < 1) return `${sec.toFixed(2)}s`;
  if (sec < 100) return `${sec.toFixed(1)}s`;
  return `${Math.round(sec)}s`;
}

export function formatPercent(ratio, digits = 0) {
  const num = Number(ratio);
  if (!Number.isFinite(num) || num < 0) return '0%';
  const pct = Math.min(100, Math.max(0, num * 100));
  return `${pct.toFixed(digits)}%`;
}

export function formatCost(usd, { currency = 'USD', fxUsdToCny = 7.25 } = {}) {
  const num = Number(usd);
  if (!Number.isFinite(num) || num < 0) return '待定';
  const isCny = currency === 'CNY';
  const val = isCny ? num * (Number(fxUsdToCny) || 7.25) : num;
  const sym = isCny ? '¥' : '$';
  if (val === 0) return `${sym}0.00`;
  if (val < 0.001) return `${sym}${val.toFixed(4)}`;
  if (val < 0.1) return `${sym}${val.toFixed(3)}`;
  if (val < 100) return `${sym}${val.toFixed(2)}`;
  return `${sym}${val.toFixed(1)}`;
}

export function formatResetCountdown(epochSec, nowMs = Date.now()) {
  const ts = Number(epochSec);
  if (!Number.isFinite(ts) || ts <= 0) return '--';
  const targetMs = ts > 1e12 ? ts : ts * 1000;
  const diffSec = Math.max(0, Math.floor((targetMs - nowMs) / 1000));
  if (diffSec === 0) return '已重置';
  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  if (days > 0) return `${days}天 ${hours}时`;
  if (hours > 0) return `${hours}时 ${mins}分`;
  return `${Math.max(1, mins)}分`;
}

export function formatRelativeTime(tsMs, nowMs = Date.now()) {
  const num = Number(tsMs);
  if (!Number.isFinite(num) || num <= 0) return '--';
  const diff = Math.max(0, Math.floor((nowMs - num) / 1000));
  if (diff < 5) return '刚刚';
  if (diff < 60) return `${diff}秒前`;
  if (diff < 3600) return `${Math.floor(diff / 60)}分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}小时前`;
  return `${Math.floor(diff / 86400)}天前`;
}

export function formatTimeHms(tsMs) {
  const num = Number(tsMs);
  if (!Number.isFinite(num) || num <= 0) return '--:--:--';
  const d = new Date(num);
  const pad = (v) => String(v).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
