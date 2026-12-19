#!/usr/bin/env node
/**
 * @fileoverview Zero-daemon, zero-quota terminal usage viewer & FTS5 session search CLI
 * for OpenAI Codex Desktop & CLI (`codex-usage-monitor v1.5.0`).
 *
 * Usage:
 *   node bin/cli-usage.mjs [overview|history|models|steps|quota|search] [args]
 *   Options: --range today|1d|7d|14d|30d|all  --units si|cjk  --currency USD|CNY  --json  --no-color
 */

import { PLUGIN_VERSION } from '../src/shared/constants.mjs';
import {
  formatCacheHitPct,
  formatCost,
  formatLatencyMs,
  formatPercent,
  formatRelativeTime,
  formatResetCountdown,
  formatTimeHms,
  formatTokens,
  formatTps,
} from '../src/shared/formatters.mjs';
import { CodexScanner } from '../src/backend/codex-scanner.mjs';
import { resolveDataDir, SettingsStore } from '../src/backend/config.mjs';
import { PricingCatalog } from '../src/backend/pricing.mjs';
import { SessionSearchIndex } from '../src/backend/session-search.mjs';
import { buildTelemetrySnapshot } from '../src/backend/telemetry-builder.mjs';

process.stdout.on('error', (err) => {
  if (err && err.code === 'EPIPE') process.exit(0);
});

const SPARK_CHARS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];

function parseCliArgs(argv) {
  const opts = {
    command: 'overview',
    positional: [],
    range: '7d',
    units: '',
    currency: '',
    json: false,
    noColor: Boolean(process.env.NO_COLOR),
    help: false,
  };
  const cmds = new Set(['overview', 'history', 'models', 'steps', 'session', 'quota', 'search']);
  let i = 0;
  if (argv[0] && cmds.has(argv[0].toLowerCase())) {
    opts.command = argv[0].toLowerCase();
    i = 1;
  }
  for (; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--no-color') opts.noColor = true;
    else if ((a === '--range' || a === '-r') && argv[i + 1]) opts.range = String(argv[++i]);
    else if ((a === '--units' || a === '-u') && argv[i + 1]) opts.units = String(argv[++i]);
    else if ((a === '--currency' || a === '-c') && argv[i + 1]) opts.currency = String(argv[++i]).toUpperCase();
    else opts.positional.push(a);
  }
  return opts;
}

function makeColor(noColor) {
  if (noColor) {
    return { bold: (s) => s, dim: (s) => s, cyan: (s) => s, green: (s) => s, amber: (s) => s, red: (s) => s };
  }
  const wrap = (code) => (s) => `\x1b[${code}m${s}\x1b[0m`;
  return {
    bold: wrap('1'),
    dim: wrap('38;2;148;163;184'),
    cyan: wrap('38;2;56;189;248'),
    green: wrap('38;2;34;197;94'),
    amber: wrap('38;2;245;158;11'),
    red: wrap('38;2;248;113;113'),
  };
}

function renderBar(pct, width = 20) {
  const clamped = Math.min(100, Math.max(0, Number(pct) || 0));
  const filled = Math.round((clamped / 100) * width);
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, width - filled));
}

function renderSparkline(values) {
  if (!values.length) return '';
  const max = Math.max(1, ...values);
  return values
    .map((v) => {
      if (v <= 0) return SPARK_CHARS[0];
      const idx = Math.min(SPARK_CHARS.length - 1, Math.floor((v / max) * (SPARK_CHARS.length - 1)));
      return SPARK_CHARS[idx];
    })
    .join('');
}

export function runCliUsage(argv = process.argv.slice(2), { codexHome, dataDir } = {}) {
  const opts = parseCliArgs(argv);
  if (opts.help) {
    return `Codex Usage CLI v${PLUGIN_VERSION} (零守护只读终端查账与 FTS5 搜索)
用法:
  node bin/cli-usage.mjs <子命令> [参数] [选项]

子命令:
  overview              当前会话速率/延迟/上下文 + 配额池 + 近 7 天汇总（默认）
  history               历史用量汇总、14 天趋势星火图、项目与会话排行
  models                按模型分布（占比、Token、缓存命中、均速、TTFT、费用）
  steps [会话前缀]      查看当前或指定会话的轮次与单步调用明细（含缓存失效归因）
  quota                 5h/周限配额进度、耗尽预测与各模型实测倍率满池预估
  search <关键词>       SQLite FTS5 全文搜索历史会话（标题/提问/路径/模型）

选项:
  --range <r>           时间窗: today | 1d | 7d | 14d | 30d | all（默认 7d）
  --units <si|cjk>      Token 单位: si (K/M/B) 或 cjk (万/亿)
  --currency <USD|CNY>  显示币种
  --json                以 JSON 格式输出
  --no-color            关闭 ANSI 彩色输出`;
  }

  const resolvedDataDir = dataDir || resolveDataDir();
  const settings = new SettingsStore(resolvedDataDir).get();
  if (opts.units === 'si' || opts.units === 'cjk' || opts.units === 'auto') {
    settings.tokenUnitMode = opts.units;
  }
  if (opts.currency === 'USD' || opts.currency === 'CNY') {
    settings.currency = opts.currency;
  }

  const pricingCatalog = new PricingCatalog();
  const scanner = new CodexScanner({ codexHome, pricingCatalog });
  const scanResult = scanner.scan({ maxHistoryRollouts: opts.command === 'overview' ? 80 : 200 });

  let selectedSessionId = '';
  if ((opts.command === 'steps' || opts.command === 'session') && opts.positional[0]) {
    const q = opts.positional[0].toLowerCase();
    const match = scanResult.sessions.find(
      (s) =>
        s.id.toLowerCase().startsWith(q) ||
        String(s.title || '').toLowerCase().includes(q)
    );
    if (match) selectedSessionId = match.id;
  }

  if (opts.command === 'search') {
    const query = opts.positional.join(' ').trim();
    const idx = new SessionSearchIndex({ dataDir: resolvedDataDir });
    idx.sync(scanResult.sessions);
    const hits = idx.search(query, { limit: 25 });
    idx.close();
    if (opts.json) return JSON.stringify({ query, count: hits.length, items: hits }, null, 2);
    const C = makeColor(opts.noColor);
    const unit = settings.tokenUnitMode;
    const costOpts = { currency: settings.currency, fxUsdToCny: settings.fxUsdToCny };
    const lines = [C.bold(`Codex FTS5 会话搜索`) + C.dim(` · 关键词: "${query || '*'}" · 命中 ${hits.length} 条`)];
    if (hits.length === 0) {
      lines.push(C.dim('  未找到匹配的历史会话。'));
    } else {
      for (const h of hits) {
        lines.push(
          `  ${C.cyan(h.sessionId.slice(0, 8))} ${C.bold(h.title)} ${C.dim(`[${h.projectName || '-'} · ${h.model || '-'}]`)}`
        );
        lines.push(
          `    ${C.dim(`${h.stepCount} 步 · ${formatTokens(h.totalTokens, unit)} · ${formatCost(h.costUsd, costOpts)} · ${formatRelativeTime(h.updatedAtMs)}`)}`
        );
        if (h.snippet) lines.push(`    ${C.dim(h.snippet)}`);
      }
    }
    return lines.join('\n');
  }

  const snap = buildTelemetrySnapshot({
    scanResult,
    pricingCatalog,
    settings,
    selectedSessionId,
    analyticsRange: opts.range,
  });

  if (opts.json) {
    return JSON.stringify(snap, null, 2);
  }

  const C = makeColor(opts.noColor);
  const unit = settings.tokenUnitMode;
  const costOpts = { currency: settings.currency, fxUsdToCny: settings.fxUsdToCny };
  const fmtTok = (n) => formatTokens(n, unit, settings.language);
  const lines = [];

  if (opts.command === 'overview') {
    const conv = snap.activeConversation;
    const rl = snap.rateLimits;
    const an = snap.analytics;
    lines.push(C.bold(`Codex Usage Monitor v${PLUGIN_VERSION}`) + C.dim(` · 实时概览 (${opts.range})`));
    if (conv) {
      lines.push(`  会话 : ${C.bold(conv.title)} ${C.cyan(`[${conv.modelLabel}]`)} ${C.dim(`(${conv.projectName})`)}`);
      lines.push(
        `  速率 : ${C.green(formatTps(conv.latestTps))} ${C.dim(`(均速 ${formatTps(conv.avgTps)})`)} · TTFT ${C.bold(formatLatencyMs(conv.latestTtftMs))} · 费用 ${C.bold(formatCost(conv.totalCostUsd, costOpts))}`
      );
      lines.push(
        `  上下文: [${renderBar((conv.context?.ratio || 0) * 100, 16)}] ${fmtTok(conv.context?.usedTokens)} / ${fmtTok(conv.context?.limitTokens)} (${formatPercent(conv.context?.ratio, 0)}) · 缓存命中 ${C.cyan(formatCacheHitPct(conv.totalUsage?.cacheHitRate))}`
      );
    }
    if (rl?.primary) {
      lines.push(
        `  5h池 : [${renderBar(rl.primary.usedPercent, 16)}] 已用 ${rl.primary.usedPercent}% · ${formatResetCountdown(rl.primary.resetsAt)}后重置`
      );
    }
    if (rl?.secondary) {
      lines.push(
        `  周限 : [${renderBar(rl.secondary.usedPercent, 16)}] 已用 ${rl.secondary.usedPercent}% · ${formatResetCountdown(rl.secondary.resetsAt)}后重置`
      );
    }
    if (an?.summary) {
      lines.push(
        `  ${opts.range}汇总: ${an.summary.sessionCount} 会话 · ${an.summary.stepCount} 步 · ${C.bold(fmtTok(an.summary.totalTokens))} · ${C.bold(formatCost(an.summary.costUsd, costOpts))} ${C.dim(`(缓存省 ${formatCost(an.summary.cacheSavedUsd, costOpts)})`)}`
      );
    }
    return lines.join('\n');
  }

  if (opts.command === 'history') {
    const an = snap.analytics;
    const sum = an.summary;
    const last14 = (an.heatmap || []).slice(-14).map((c) => c.totalTokens);
    lines.push(C.bold(`历史用量统计 (${an.range})`));
    lines.push(
      `  总计 : ${C.bold(fmtTok(sum.totalTokens))} · ${C.bold(formatCost(sum.costUsd, costOpts))} · 缓存命中 ${C.cyan(formatCacheHitPct(sum.cacheHitRate))} (省 ${formatCost(sum.cacheSavedUsd, costOpts)})`
    );
    lines.push(
      `  构成 : 新输入 ${fmtTok(sum.uncachedInputTokens)} · 缓存 ${fmtTok(sum.cachedInputTokens)} · 思考 ${fmtTok(sum.reasoningTokens)} · 正文 ${fmtTok(sum.textTokens)}`
    );
    if (last14.length) lines.push(`  近14天: ${C.cyan(renderSparkline(last14))}`);
    if (an.projects?.length) {
      lines.push(C.bold('\n  Top 工作区:'));
      for (const p of an.projects.slice(0, 6)) {
        lines.push(`    - ${p.label.padEnd(20)} ${fmtTok(p.totalTokens).padStart(9)}  ${formatCost(p.costUsd, costOpts).padStart(8)}  ${C.dim(`${p.sessionCount}会话/${p.steps}步`)}`);
      }
    }
    if (an.sessions?.length) {
      lines.push(C.bold('\n  Top 会话:'));
      for (const s of an.sessions.slice(0, 6)) {
        lines.push(`    - ${s.title.slice(0, 28).padEnd(28)} ${fmtTok(s.totalTokens).padStart(9)}  ${formatCost(s.costUsd, costOpts).padStart(8)}`);
      }
    }
    return lines.join('\n');
  }

  if (opts.command === 'models') {
    const an = snap.analytics;
    lines.push(C.bold(`模型消耗分布 (${an.range})`));
    for (const m of an.models || []) {
      lines.push(
        `  ${C.cyan(m.label.padEnd(18))} ${formatPercent(m.share, 1).padStart(6)}  ${fmtTok(m.totalTokens).padStart(9)}  ${formatCost(m.costUsd, costOpts).padStart(8)}  ${C.green(formatTps(m.avgTps).padStart(9))}  TTFT ${formatLatencyMs(m.avgTtftMs).padStart(6)}  缓存 ${formatCacheHitPct(m.cacheHitRate)}`
      );
    }
    if (an.congestionRadar?.models?.length) {
      lines.push(C.bold('\n  分模型 P50 首字延迟基线:'));
      for (const cm of an.congestionRadar.models) {
        lines.push(`    - ${cm.label.padEnd(18)} P50 ${formatLatencyMs(cm.baselineTtftMs)} (${cm.sampleCount} 样本)`);
      }
    }
    return lines.join('\n');
  }

  if (opts.command === 'quota') {
    const rl = snap.rateLimits;
    const est = rl?.rateEstimate;
    lines.push(C.bold('Codex 配额池与实测倍率预估'));
    if (rl?.primary) {
      const p = rl.pace?.primary;
      lines.push(
        `  5h   : [${renderBar(rl.primary.usedPercent, 20)}] 已用 ${rl.primary.usedPercent}% · ${formatResetCountdown(rl.primary.resetsAt)}后重置${p?.overPace ? C.amber(` (超速·周期已过${p.elapsedPct}%)`) : ''}`
      );
    }
    if (rl?.secondary) {
      const p = rl.pace?.secondary;
      lines.push(
        `  周限 : [${renderBar(rl.secondary.usedPercent, 20)}] 已用 ${rl.secondary.usedPercent}% · ${formatResetCountdown(rl.secondary.resetsAt)}后重置${p?.overPace ? C.amber(` (超速·周期已过${p.elapsedPct}%)`) : ''}`
      );
    }
    if (est?.models?.length) {
      lines.push(C.bold('\n  按模型实测倍率与等效满池:'));
      for (const m of est.models) {
        const mult = m.multiplier ? `${m.multiplier}x` : '-';
        const c5 = m.eqFull5hUsd ? `5h≈${formatCost(m.eqFull5hUsd, costOpts)} (${fmtTok(m.eqFull5hTokens)})` : '';
        const cw = m.eqFullWeeklyUsd ? `周限≈${formatCost(m.eqFullWeeklyUsd, costOpts)} (${fmtTok(m.eqFullWeeklyTokens)})` : '';
        lines.push(`    - ${C.cyan(m.model.padEnd(16))} ${C.amber(mult.padEnd(5))} ${c5}  ${cw}  ${C.dim(`${m.samples}样本`)}`);
      }
    } else if (est?.eqFull5hUsd || est?.eqFullWeeklyUsd) {
      lines.push(
        `\n  池综合均值: 5h≈${formatCost(est.eqFull5hUsd, costOpts)} (${fmtTok(est.eqFull5hTokens)}) · 周限≈${formatCost(est.eqFullWeeklyUsd, costOpts)} (${fmtTok(est.eqFullWeeklyTokens)})`
      );
    }
    return lines.join('\n');
  }

  // steps / session
  const conv = snap.activeConversation;
  const st = snap.steps;
  lines.push(C.bold(`调用明细: ${conv?.title || '无会话'}`) + C.dim(` (${st.totalTurnCount} 轮 / ${st.totalStepCount} 步)`));
  if (st.cacheAnomalySummary?.totalCount > 0) {
    lines.push(
      C.amber(
        `  缓存异常: ${st.cacheAnomalySummary.totalCount} 次 · 丢失 ${fmtTok(st.cacheAnomalySummary.totalMissedTokens)} · 多花约 ${formatCost(st.cacheAnomalySummary.totalExtraCostUsd, costOpts)}`
      )
    );
  }
  for (const s of (st.items || []).slice(0, 20)) {
    const missTag = s.cacheMiss ? C.amber(` [${s.cacheMiss.label}]`) : '';
    lines.push(
      `  #${String(s.displayIndex).padEnd(3)} ${formatTimeHms(s.timestampMs, true)}  ${C.cyan((s.modelLabel || s.model).slice(0, 16).padEnd(16))}  ${C.green(formatTps(s.tps).padStart(9))}  TTFT ${formatLatencyMs(s.ttftMs).padStart(6)}  缓存 ${formatCacheHitPct(s.cacheHitRate).padStart(5)}  ${formatCost(s.costUsd, costOpts).padStart(7)}${missTag}`
    );
  }
  return lines.join('\n');
}

const isMain =
  process.argv[1] &&
  import.meta.url.toLowerCase().endsWith(process.argv[1].replace(/\\/g, '/').toLowerCase());
if (isMain) {
  process.stdout.write(`${runCliUsage(process.argv.slice(2))}\n`);
}
