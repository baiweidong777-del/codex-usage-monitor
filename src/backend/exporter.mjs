/**
 * @fileoverview Report exporter: Markdown summary & Excel-compatible UTF-8 BOM CSV.
 * v1.5.0: honors tokenUnitMode (SI K/M/B & CJK 万/亿), includes cache-miss diagnosis & congestion baseline.
 */

import {
  formatCacheHitPct,
  formatCost,
  formatLatencyMs,
  formatPercent,
  formatTimeHms,
  formatTokens,
  formatTps,
} from '../shared/formatters.mjs';

function csvEscape(val) {
  const s = String(val ?? '');
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function exportMarkdownReport(telemetry) {
  const settings = telemetry?.settings || {};
  const conv = telemetry?.activeConversation;
  const an = telemetry?.analytics;
  const rl = telemetry?.rateLimits;
  const st = telemetry?.steps;
  const unit = settings.tokenUnitMode || 'si';
  const lang = settings.language || 'zh-CN';
  const fmtTok = (n) => formatTokens(n, unit, lang);
  const costOpts = { currency: settings.currency || 'USD', fxUsdToCny: settings.fxUsdToCny || 7.25 };

  const lines = [];
  lines.push('# Codex 用量与速率监控报告');
  lines.push(`> 生成时间：${new Date(telemetry?.generatedAtMs || Date.now()).toLocaleString('zh-CN')}`);
  lines.push('');

  if (conv) {
    lines.push('## 当前会话概览');
    lines.push(`- **会话标题**：${conv.title}`);
    lines.push(`- **所属工作区**：${conv.projectName}`);
    lines.push(`- **当前模型**：${conv.modelLabel}`);
    lines.push(`- **最近速率 / 均速**：${formatTps(conv.latestTps)} / ${formatTps(conv.avgTps)}`);
    lines.push(`- **最近首字延迟 / 均延迟**：${formatLatencyMs(conv.latestTtftMs)} / ${formatLatencyMs(conv.avgTtftMs)}`);
    lines.push(`- **上下文占用**：${fmtTok(conv.context.usedTokens)} / ${fmtTok(conv.context.limitTokens)} (${formatPercent(conv.context.ratio, 1)})`);
    lines.push(`- **累计 Token**：${fmtTok(conv.totalUsage.totalTokens)}（缓存命中 ${formatCacheHitPct(conv.totalUsage.cacheHitRate)}）`);
    lines.push(`- **估算费用 / 缓存节省**：${formatCost(conv.totalCostUsd, costOpts)} / ${formatCost(conv.totalCacheSavedUsd, costOpts)}`);
    if (st?.cacheAnomalySummary?.totalCount > 0) {
      lines.push(
        `- **缓存失效诊断**：共 ${st.cacheAnomalySummary.totalCount} 次，丢失 ${fmtTok(st.cacheAnomalySummary.totalMissedTokens)}，多花约 ${formatCost(st.cacheAnomalySummary.totalExtraCostUsd, costOpts)}`
      );
    }
    lines.push('');
  }

  if (rl) {
    lines.push('## 配额池状态');
    if (rl.primary) lines.push(`- **5 小时窗口**：已用 ${rl.primary.usedPercent}%（剩余 ${rl.primary.remainingPercent}%）`);
    if (rl.secondary) lines.push(`- **每周窗口**：已用 ${rl.secondary.usedPercent}%（剩余 ${rl.secondary.remainingPercent}%）`);
    if (rl.rateEstimate?.models?.length) {
      lines.push('');
      lines.push('### 按模型实测倍率与满池参考');
      lines.push('| 模型 | 倍率 | 消耗率 | 5h 满池 | 周限满池 | 样本 |');
      lines.push('| :--- | ---: | ---: | ---: | ---: | ---: |');
      for (const m of rl.rateEstimate.models) {
        const mult = m.multiplier ? `${m.multiplier}x` : '-';
        const r = m.rate5hPctPerUsd ? `5h ${m.rate5hPctPerUsd}%/$` : '-';
        const c5 = m.eqFull5hUsd ? `${formatCost(m.eqFull5hUsd, costOpts)} (${fmtTok(m.eqFull5hTokens)})` : '-';
        const cw = m.eqFullWeeklyUsd ? `${formatCost(m.eqFullWeeklyUsd, costOpts)} (${fmtTok(m.eqFullWeeklyTokens)})` : '-';
        lines.push(`| ${m.model} | ${mult} | ${r} | ${c5} | ${cw} | ${m.samples} |`);
      }
    }
    lines.push('');
  }

  if (an?.summary) {
    lines.push(`## 历史用量汇总（${an.range}）`);
    lines.push(`- **会话数 / 调用步数**：${an.summary.sessionCount} / ${an.summary.stepCount}`);
    lines.push(`- **总 Token**：${fmtTok(an.summary.totalTokens)}（输出 ${fmtTok(an.summary.outputTokens)}，其中思考 ${fmtTok(an.summary.reasoningTokens)}）`);
    lines.push(`- **缓存命中率**：${formatCacheHitPct(an.summary.cacheHitRate)}`);
    lines.push(`- **估算总费用 / 缓存节省**：${formatCost(an.summary.costUsd, costOpts)} / ${formatCost(an.summary.cacheSavedUsd, costOpts)}`);
    lines.push('');
    if (an.models?.length) {
      lines.push('### 按模型分布');
      lines.push('| 模型 | 步数 | 总 Token | 输出 Token | 均速 | 估算费用 |');
      lines.push('| :--- | ---: | ---: | ---: | ---: | ---: |');
      for (const m of an.models) {
        lines.push(`| ${m.label} | ${m.steps} | ${fmtTok(m.totalTokens)} | ${fmtTok(m.outputTokens)} | ${formatTps(m.avgTps)} | ${formatCost(m.costUsd, costOpts)} |`);
      }
      lines.push('');
    }
  }

  return lines.join('\n');
}

export function exportStepsCsv(telemetry) {
  const settings = telemetry?.settings || {};
  const costOpts = { currency: settings.currency || 'USD', fxUsdToCny: settings.fxUsdToCny || 7.25 };
  const rows = telemetry?.steps?.items || [];
  const header = [
    '步骤',
    '时间',
    '代理',
    '轮次',
    '模型',
    '速率(t/s)',
    '首字延迟(ms)',
    '生成耗时(ms)',
    '输入Token',
    '缓存命中Token',
    '缓存命中率',
    '缓存异常原因',
    '缓存异常多花费用',
    '思考Token',
    '正文Token',
    '总输出Token',
    `估算费用(${costOpts.currency})`,
  ];
  const lines = ['\uFEFF' + header.map(csvEscape).join(',')];
  for (const s of rows) {
    lines.push(
      [
        s.displayIndex ?? s.index,
        formatTimeHms(s.timestampMs, Boolean(settings.stepTimeCompact)),
        s.agentLabel || '主代理',
        s.turnGroupIndex ?? '',
        s.modelLabel || s.model,
        s.tps ?? '',
        s.ttftMs ?? '',
        s.genDurationMs ?? '',
        s.inputTokens,
        s.cachedInputTokens,
        formatCacheHitPct(s.cacheHitRate),
        s.cacheMiss ? s.cacheMiss.label : '',
        s.cacheMiss && s.cacheMiss.extraCostUsd > 0 ? formatCost(s.cacheMiss.extraCostUsd, costOpts) : '',
        s.reasoningTokens,
        s.textTokens,
        s.outputTokens,
        s.costUsd != null ? formatCost(s.costUsd, costOpts) : '',
      ].map(csvEscape).join(',')
    );
  }
  return lines.join('\r\n');
}
