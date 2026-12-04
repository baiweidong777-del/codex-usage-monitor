/**
 * @fileoverview Report exporter: Markdown summary & Excel-compatible UTF-8 BOM CSV.
 */

import { formatCost, formatLatencyMs, formatPercent, formatTimeHms, formatTokens, formatTps } from '../shared/formatters.mjs';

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
    lines.push(`- **上下文占用**：${formatTokens(conv.context.usedTokens)} / ${formatTokens(conv.context.limitTokens)} (${formatPercent(conv.context.ratio, 1)})`);
    lines.push(`- **累计 Token**：${formatTokens(conv.totalUsage.totalTokens)}（缓存命中 ${formatPercent(conv.totalUsage.cacheHitRate, 1)}）`);
    lines.push(`- **估算费用 / 缓存节省**：${formatCost(conv.totalCostUsd, costOpts)} / ${formatCost(conv.totalCacheSavedUsd, costOpts)}`);
    lines.push('');
  }

  if (rl) {
    lines.push('## 配额池状态');
    if (rl.primary) lines.push(`- **5 小时窗口**：已用 ${rl.primary.usedPercent}%（剩余 ${rl.primary.remainingPercent}%）`);
    if (rl.secondary) lines.push(`- **每周窗口**：已用 ${rl.secondary.usedPercent}%（剩余 ${rl.secondary.remainingPercent}%）`);
    lines.push('');
  }

  if (an?.summary) {
    lines.push(`## 历史用量汇总（${an.range}）`);
    lines.push(`- **会话数 / 调用步数**：${an.summary.sessionCount} / ${an.summary.stepCount}`);
    lines.push(`- **总 Token**：${formatTokens(an.summary.totalTokens)}（输出 ${formatTokens(an.summary.outputTokens)}，其中思考 ${formatTokens(an.summary.reasoningTokens)}）`);
    lines.push(`- **缓存命中率**：${formatPercent(an.summary.cacheHitRate, 1)}`);
    lines.push(`- **估算总费用 / 缓存节省**：${formatCost(an.summary.costUsd, costOpts)} / ${formatCost(an.summary.cacheSavedUsd, costOpts)}`);
    lines.push('');
    if (an.models?.length) {
      lines.push('### 按模型分布');
      lines.push('| 模型 | 步数 | 总 Token | 输出 Token | 均速 | 估算费用 |');
      lines.push('| :--- | ---: | ---: | ---: | ---: | ---: |');
      for (const m of an.models) {
        lines.push(`| ${m.label} | ${m.steps} | ${formatTokens(m.totalTokens)} | ${formatTokens(m.outputTokens)} | ${formatTps(m.avgTps)} | ${formatCost(m.costUsd, costOpts)} |`);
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
    '模型',
    '速率(t/s)',
    '首字延迟(ms)',
    '生成耗时(ms)',
    '输入Token',
    '缓存命中Token',
    '缓存命中率',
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
        formatTimeHms(s.timestampMs),
        s.agentLabel || '主代理',
        s.modelLabel || s.model,
        s.tps ?? '',
        s.ttftMs ?? '',
        s.genDurationMs ?? '',
        s.inputTokens,
        s.cachedInputTokens,
        formatPercent(s.cacheHitRate, 1),
        s.reasoningTokens,
        s.textTokens,
        s.outputTokens,
        s.costUsd != null ? formatCost(s.costUsd, costOpts) : '',
      ].map(csvEscape).join(',')
    );
  }
  return lines.join('\r\n');
}
