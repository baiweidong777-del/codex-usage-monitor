/*
 * Codex Usage & Speed Monitor v1.2 — Frontend Runtime (CDP Shadow DOM Overlay + Standalone Web UI)
 * Aligned with Antigravity Usage & Speed Monitor UX:
 * - Anti-jitter fixed capsule slots, quota ring, adaptive narrow-window collapse, signature-diffed rendering
 * - Modern Borderless UI & Classic Hairline toggle, auto-wide popover mode, live elapsed timer
 * - 8-channel context bar + headroom, 5h/weekly quota pools (used/remaining + reset clock + cycle footer)
 * - 4-segment consumption bars, trend area chart, 98-day calendar heatmap, 12-month stacked bars, client sources
 * - Turn guide rail + user prompt preview, quick filter counts, session speed/TTFT trend chart, custom token format
 */
(function () {
  'use strict';

  const OVERLAY_KEY = '__CODEX_USAGE_MONITOR_OVERLAY__';
  const CAPSULE_ID = 'cx-usage-monitor-capsule';
  const PORTAL_ID = 'cx-usage-monitor-portal';
  const RING_R = 5.2;
  const RING_C = +(2 * Math.PI * RING_R).toFixed(2);

  const boot = window.__CODEX_USAGE_MONITOR_BOOT__ || { mode: 'web', bundleVersion: '1.2.0' };
  const isCdpMode = boot.mode === 'cdp';

  if (isCdpMode && window[OVERLAY_KEY] && typeof window[OVERLAY_KEY].dispose === 'function') {
    try { window[OVERLAY_KEY].dispose(); } catch {}
  }

  // ==================== Formatters ====================
  function esc(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtTokens(n) {
    const num = Number(n);
    if (!Number.isFinite(num) || num < 0) return '0';
    if (num >= 1e9) return (num / 1e9).toFixed(2) + 'B';
    if (num >= 1e6) return (num / 1e6).toFixed(2) + 'M';
    if (num >= 1e4) return (num / 1e3).toFixed(1) + 'K';
    if (num >= 1e3) return (num / 1e3).toFixed(2) + 'K';
    return String(Math.round(num));
  }

  function fmtTps(tps) {
    const num = Number(tps);
    if (!Number.isFinite(num) || num <= 0) return '-- t/s';
    return (num >= 100 ? num.toFixed(0) : num.toFixed(1)) + ' t/s';
  }

  function fmtSec(ms) {
    const num = Number(ms);
    if (!Number.isFinite(num) || num < 0) return '--';
    const s = num / 1000;
    if (s < 1) return s.toFixed(2) + 's';
    if (s < 100) return s.toFixed(1) + 's';
    return Math.round(s) + 's';
  }

  function fmtDuration(ms) {
    const num = Number(ms);
    if (!Number.isFinite(num) || num < 0) return '--';
    if (num < 1000) return Math.round(num) + 'ms';
    const s = num / 1000;
    if (s < 60) return s.toFixed(s < 10 ? 2 : 1) + 's';
    return Math.floor(s / 60) + 'm' + Math.round(s % 60) + 's';
  }

  function fmtPct(ratio, digits) {
    const num = Number(ratio);
    if (!Number.isFinite(num) || num < 0) return '0%';
    return Math.min(100, Math.max(0, num * 100)).toFixed(digits || 0) + '%';
  }

  function fmtCost(usd, settings) {
    const num = Number(usd);
    if (!Number.isFinite(num) || num < 0) return '待定';
    const isCny = settings && settings.currency === 'CNY';
    const fx = Number(settings && settings.fxUsdToCny) || 7.25;
    const val = isCny ? num * fx : num;
    const sym = isCny ? '¥' : '$';
    if (val === 0) return sym + '0.00';
    if (val < 0.001) return sym + val.toFixed(4);
    if (val < 0.1) return sym + val.toFixed(3);
    if (val < 100) return sym + val.toFixed(2);
    return sym + val.toFixed(1);
  }

  function fmtCountdown(epochSec) {
    const ts = Number(epochSec);
    if (!Number.isFinite(ts) || ts <= 0) return '未知重置时间';
    const targetMs = ts > 1e12 ? ts : ts * 1000;
    const diff = Math.max(0, Math.floor((targetMs - Date.now()) / 1000));
    if (diff === 0) return '已重置';
    const d = Math.floor(diff / 86400);
    const h = Math.floor((diff % 86400) / 3600);
    const m = Math.floor((diff % 3600) / 60);
    if (d > 0) return d + '天 ' + h + '小时后重置';
    if (h > 0) return h + '小时 ' + m + '分后重置';
    return Math.max(1, m) + '分后重置';
  }

  function fmtResetClock(epochSec) {
    const ts = Number(epochSec);
    if (!Number.isFinite(ts) || ts <= 0) return '';
    const d = new Date(ts > 1e12 ? ts : ts * 1000);
    const pad = (x) => String(x).padStart(2, '0');
    const now = new Date();
    const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    if (sameDay) return pad(d.getHours()) + ':' + pad(d.getMinutes());
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function fmtTimeHms(tsMs) {
    const num = Number(tsMs);
    if (!Number.isFinite(num) || num <= 0) return '--:--:--';
    const d = new Date(num);
    const pad = (x) => String(x).padStart(2, '0');
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function phaseLabel(phase) {
    if (phase === 'thinking') return '思考中';
    if (phase === 'responding') return '输出中';
    if (phase === 'tool') return '调用工具';
    if (phase === 'waiting') return '等待首字';
    return '空闲';
  }

  function tpsToneClass(tps, colorize) {
    const n = Number(tps);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (!colorize) return 'cx-tps-good';
    if (n >= 55) return 'cx-tps-fast';
    if (n >= 22) return 'cx-tps-good';
    return 'cx-tps-slow';
  }

  function formatStepTokenCombo(step, tokenFormat) {
    const fmt = String(tokenFormat || 'context:think:text');
    const parts = fmt.split(':');
    const map = {
      context: step.inputTokens,
      in: step.inputTokens,
      new: step.uncachedInputTokens ?? Math.max(0, step.inputTokens - step.cachedInputTokens),
      cache: step.cachedInputTokens,
      out: step.outputTokens,
      think: step.reasoningTokens,
      text: step.textTokens,
    };
    return parts.map((k) => fmtTokens(map[k] ?? 0)).join(' / ');
  }

  function tokenFormatHeader(tokenFormat) {
    const labels = {
      context: '上下文',
      in: '输入',
      new: '新入',
      cache: '缓存',
      out: '输出',
      think: '思考',
      text: '正文',
    };
    return String(tokenFormat || 'context:think:text')
      .split(':')
      .map((k) => labels[k] || k)
      .join('/');
  }

  function renderFourSegmentBar(uncachedIn, cachedIn, reasoning, text, thin) {
    const u = Math.max(0, Number(uncachedIn) || 0);
    const c = Math.max(0, Number(cachedIn) || 0);
    const r = Math.max(0, Number(reasoning) || 0);
    const t = Math.max(0, Number(text) || 0);
    const sum = u + c + r + t;
    if (sum <= 0) return '<div class="cx-stack-bar' + (thin ? ' is-thin' : '') + '"></div>';
    const seg = (val, colorVar, name) => {
      if (val <= 0) return '';
      const pct = (val / sum) * 100;
      return '<div class="cx-stack-seg" style="width:' + Math.max(0.8, pct).toFixed(2) + '%;background:var(' + colorVar + ')" title="' + name + ': ' + fmtTokens(val) + ' (' + pct.toFixed(1) + '%)"></div>';
    };
    return (
      '<div class="cx-stack-bar' + (thin ? ' is-thin' : '') + '">' +
      seg(u, '--seg-new', '新输入') +
      seg(c, '--seg-cache', '缓存命中') +
      seg(r, '--seg-think', '推理思考') +
      seg(t, '--seg-text', '正文输出') +
      '</div>'
    );
  }

  // ==================== Metadata ====================
  const SLOT_META = {
    tps: { label: '输出速率 (t/s)' },
    ttft: { label: '首字延迟 (TTFT)' },
    context: { label: '上下文占比环 (%)' },
    cache: { label: '缓存命中率' },
    cost: { label: '会话费用' },
    quota5h: { label: '5小时配额环' },
    quotaWeek: { label: '每周配额环' },
    tokens: { label: '累计 Token' },
    avgTps: { label: '会话均速' },
  };

  const METRIC_META = {
    tps: { label: '输出速度' },
    ttft: { label: '首字延迟' },
    avgTps: { label: '平均速度' },
    stepCost: { label: '本次费用' },
    sessionCost: { label: '会话费用' },
    cacheRate: { label: '缓存命中' },
    quota5h: { label: '5h 配额' },
    quotaWeek: { label: '周限配额' },
    sessionTokens: { label: '已用 Token' },
  };

  const ACCENTS = [
    { id: 'blue', label: '蔚蓝', bg: 'hsl(217 82% 54%)' },
    { id: 'emerald', label: '翡翠', bg: 'hsl(152 68% 42%)' },
    { id: 'violet', label: '紫罗兰', bg: 'hsl(258 76% 60%)' },
    { id: 'amber', label: '琥珀', bg: 'hsl(35 90% 50%)' },
    { id: 'rose', label: '玫红', bg: 'hsl(346 78% 55%)' },
    { id: 'slate', label: '石墨', bg: 'hsl(215 20% 48%)' },
  ];

  // ==================== Transport ====================
  const pendingRpc = new Map();
  let rpcSeq = 1;

  function callAction(action, payload) {
    if (isCdpMode) {
      const fn = window[boot.rpcBinding || '__codexUsageMonitorRpc'];
      if (typeof fn !== 'function') return Promise.reject(new Error('CDP RPC unavailable'));
      const reqId = 'r' + (rpcSeq++);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingRpc.delete(reqId);
          reject(new Error('RPC timeout'));
        }, 8000);
        pendingRpc.set(reqId, { resolve, reject, timer });
        fn(JSON.stringify({ reqId, action, payload: payload || {} }));
      });
    }
    return fetch('/api/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, payload: payload || {} }),
    })
      .then((r) => r.json())
      .then((res) => {
        if (!res.ok) throw new Error(res.error || 'Action failed');
        return res.data;
      });
  }

  function resolveRpc(resp) {
    if (!resp || !resp.reqId) return;
    const entry = pendingRpc.get(resp.reqId);
    if (!entry) return;
    pendingRpc.delete(resp.reqId);
    clearTimeout(entry.timer);
    if (resp.ok) entry.resolve(resp.data);
    else entry.reject(new Error(resp.error || 'RPC error'));
  }

  // ==================== Client State ====================
  const state = {
    telemetry: null,
    activeTab: 'overview',
    ctxAgentId: 'main',
    analyticsChartMode: 'trend', // trend | heatmap
    analyticsMetric: 'totalTokens',
    rankMode: 'models',
    stepsSubView: 'steps',
    stepsSearch: '',
    stepsFilter: 'all',
    stepsSortKey: 'displayIndex',
    stepsSortDir: 'desc',
    hoverChartIdx: -1,
    sessionChartMetric: 'tps', // tps | ttft

    panelOpen: false,
    hoverOpen: false,
    runningHoverOpen: false,
    runningPinned: false,
    ratePopOpen: false,
    ratePopPinned: false,
    toastMsg: '',
    toastTimer: null,
    floatingPos: null,
    dragging: false,
    suppressNextClick: false,
    lastCapsuleHtml: '',
    lastPortalMode: '',
    lastPortalInnerHtml: '',
  };

  let hoverCloseTimer = null;
  let runningCloseTimer = null;
  let ratePopCloseTimer = null;
  let disposed = false;
  let dockObserver = null;
  let themeObserver = null;
  let sseSource = null;
  let liveTickTimer = null;

  let capsuleHost = null;
  let capsuleShadow = null;
  let portalHost = null;
  let portalShadow = null;
  let webRoot = null;

  function detectHostTheme() {
    if (!isCdpMode) {
      return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    const dt = String(
      document.documentElement.getAttribute('data-theme') ||
      document.documentElement.getAttribute('data-color-scheme') ||
      ''
    ).toLowerCase();
    if (dt === 'dark') return 'dark';
    if (dt === 'light') return 'light';
    const cs = String(getComputedStyle(document.documentElement).colorScheme || '').toLowerCase();
    return cs.includes('dark') ? 'dark' : 'light';
  }

  function resolveTheme(settings) {
    const mode = settings && settings.themeMode;
    if (mode === 'dark' || mode === 'light') return mode;
    return detectHostTheme();
  }

  function applyThemeAttrs(el, settings) {
    if (!el) return;
    const s = settings || {};
    el.setAttribute('data-theme', resolveTheme(s));
    el.setAttribute('data-accent', s.accentTheme || 'blue');
    el.setAttribute('data-font-scale', s.fontScale || 'md');
    el.setAttribute('data-modern-ui', s.modernUi === false ? 'false' : 'true');
  }

  function showToast(msg) {
    state.toastMsg = msg;
    if (state.toastTimer) clearTimeout(state.toastTimer);
    renderToast();
    state.toastTimer = setTimeout(() => {
      state.toastMsg = '';
      renderToast();
    }, 2400);
  }

  function downloadFile(filename, mimeType, content) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 500);
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {}
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      return true;
    } catch {
      return false;
    }
  }

  // ==================== Adaptive Capsule Layout ====================
  function computeCapsuleLayoutMode() {
    if (!isCdpMode) return 'wide';
    const vw = window.innerWidth || 1200;
    if (vw < 620) return 'ring-only';
    if (vw < 860) return 'compact';
    return 'wide';
  }

  function renderRingSvg(ratio, extraClass) {
    const clamped = Math.min(1, Math.max(0, Number(ratio) || 0));
    const offset = +(RING_C * (1 - clamped)).toFixed(2);
    return (
      '<svg class="cx-ring-svg" viewBox="0 0 14 14" aria-hidden="true">' +
      '<circle class="cx-ring-track" cx="7" cy="7" r="' + RING_R + '"></circle>' +
      '<circle class="cx-ring-fill' + (extraClass || '') + '" cx="7" cy="7" r="' + RING_R + '" stroke-dasharray="' + RING_C + '" stroke-dashoffset="' + offset + '"></circle>' +
      '</svg>'
    );
  }

  function renderSlotHtml(slotId, telemetry) {
    const conv = telemetry && telemetry.activeConversation;
    const rl = telemetry && telemetry.rateLimits;
    const settings = (telemetry && telemetry.settings) || {};

    if (slotId === 'tps') {
      const val = conv ? conv.latestTps : null;
      let cls = 'cx-slot cx-slot-w-tps cx-slot-tps';
      if (!val || val <= 0) cls += ' is-muted';
      else if (settings.colorizeTps !== false) {
        if (val >= 55) cls += ' is-fast';
        else if (val < 22) cls += ' is-slow';
      }
      return '<span class="' + cls + '">' + esc(fmtTps(val)) + '</span>';
    }
    if (slotId === 'avgTps') {
      const val = conv ? conv.avgTps : null;
      return '<span class="cx-slot cx-slot-w-tps cx-slot-tps">' + esc(val ? fmtTps(val) : '-- t/s') + '</span>';
    }
    if (slotId === 'ttft') {
      const ms = conv ? conv.latestTtftMs : null;
      const slow = ms != null && ms >= 20000 ? ' is-slow' : '';
      const fb = conv && conv.isFallbackTtft ? ' is-fallback' : '';
      return '<span class="cx-slot cx-slot-w-ttft cx-slot-ttft' + slow + fb + '">' + esc(fmtSec(ms)) + '</span>';
    }
    if (slotId === 'context') {
      const ratio = conv && conv.context ? conv.context.ratio : 0;
      const pct = Math.min(100, Math.max(0, Math.round(ratio * 100)));
      const sev = pct >= 85 ? ' is-danger' : pct >= 70 ? ' is-warn' : '';
      return '<span class="cx-slot cx-slot-w-ctx cx-slot-ctx' + sev + '">' + renderRingSvg(ratio, sev) + '<span>' + pct + '%</span></span>';
    }
    if (slotId === 'quota5h' || slotId === 'quotaWeek') {
      const bucket = rl && (slotId === 'quota5h' ? rl.primary : rl.secondary);
      const prefix = slotId === 'quota5h' ? '5h' : '周';
      if (!bucket) return '<span class="cx-slot cx-slot-w-quota"><span class="cx-slot-prefix">' + prefix + '</span><span>--</span></span>';
      const usedMode = settings.quotaDisplayMode === 'used';
      const pct = Math.round(usedMode ? bucket.usedPercent : bucket.remainingPercent);
      const ratio = pct / 100;
      const sev = bucket.usedPercent >= 85 ? ' is-danger' : bucket.usedPercent >= 65 ? ' is-warn' : ' is-ok';
      return '<span class="cx-slot cx-slot-w-quota">' + renderRingSvg(ratio, sev) + '<span class="cx-slot-prefix">' + prefix + '</span><span>' + pct + '%</span></span>';
    }
    if (slotId === 'cache') {
      const r = conv && conv.totalUsage ? conv.totalUsage.cacheHitRate : 0;
      return '<span class="cx-slot cx-slot-w-cache">' + esc(fmtPct(r, 0)) + '</span>';
    }
    if (slotId === 'cost') {
      return '<span class="cx-slot cx-slot-w-cost">' + esc(fmtCost(conv ? conv.totalCostUsd : null, settings)) + '</span>';
    }
    if (slotId === 'tokens') {
      const tok = conv && conv.totalUsage ? conv.totalUsage.totalTokens : 0;
      return '<span class="cx-slot cx-slot-w-tok">' + esc(fmtTokens(tok)) + '</span>';
    }
    return '';
  }

  function buildCapsuleInnerHtml(telemetry, { draggable = false, layoutMode = 'wide' } = {}) {
    const settings = (telemetry && telemetry.settings) || {};
    let slots = Array.isArray(settings.capsuleSlots) && settings.capsuleSlots.length
      ? settings.capsuleSlots
      : ['tps', 'ttft', 'context'];
    if (layoutMode === 'ring-only') {
      slots = ['context'];
    } else if (layoutMode === 'compact' && slots.length > 3) {
      slots = slots.slice(0, 3);
    }

    const runningCount = Number(telemetry && telemetry.runningCount) || 0;
    const showRunning = settings.showRunningBadge !== false && layoutMode !== 'ring-only';

    const runningHtml = showRunning
      ? '<button type="button" class="cx-running-btn' + (runningCount > 0 ? ' is-running' : '') + '" data-act="toggle-running" title="悬停或点击查看运行中的 Codex 会话">' +
        '<span class="cx-running-dot"></span><span>' + runningCount + ' 运行中</span></button>'
      : '';

    const slotParts = slots.map((id) => renderSlotHtml(id, telemetry)).filter(Boolean);
    const gripHtml = draggable ? '<span class="cx-drag-grip" data-act="drag" title="拖动胶囊位置">⋮⋮</span>' : '';

    return (
      '<div class="cx-capsule-wrap">' +
      runningHtml +
      '<button type="button" class="cx-pill-btn" data-act="toggle-panel" title="左键展开四标签监控面板 · 右键强制刷新">' +
      gripHtml +
      slotParts.join('<span class="cx-pill-sep"></span>') +
      '</button>' +
      '</div>'
    );
  }

  // ==================== Hover Quick-Glance & Running Popovers ====================
  function buildHoverCardHtml(telemetry) {
    const conv = telemetry && telemetry.activeConversation;
    const rl = telemetry && telemetry.rateLimits;
    const settings = (telemetry && telemetry.settings) || {};
    if (!conv) return '<div class="cx-hover-card"><div class="cx-empty">等待加载 Codex 会话数据…</div></div>';

    const metrics = Array.isArray(settings.overviewMetrics) && settings.overviewMetrics.length
      ? settings.overviewMetrics.slice(0, 4)
      : ['tps', 'ttft', 'avgTps', 'stepCost'];
    const colsCls = metrics.length <= 3 ? ' cols-' + metrics.length : '';
    const kpiHtml = metrics.map((id) => {
      const m = buildMetricCard(id, telemetry);
      return (
        '<div class="cx-kpi-cell" title="' + esc(m.tip) + '">' +
        '<span class="cx-kpi-label">' + esc(m.label) + '</span>' +
        '<div class="cx-kpi-val-line">' +
        '<span class="cx-kpi-num ' + m.cls + '">' + esc(m.num) + '</span>' +
        (m.unit ? '<span class="cx-kpi-unit">' + esc(m.unit) + '</span>' : '') +
        '</div>' +
        '</div>'
      );
    }).join('');

    const ctxPct = Math.round((conv.context.ratio || 0) * 100);
    const ctxRem = Math.max(0, (conv.context.limitTokens || 0) - (conv.context.usedTokens || 0));
    const channels = (conv.context && conv.context.channels) || [];
    const stackSegments = channels.length
      ? channels.map((ch) => {
          const w = Math.max(0.6, ch.percentOfLimit * 100);
          return '<div class="cx-stack-seg" style="width:' + w.toFixed(2) + '%;background:var(' + ch.colorVar + ')" title="' + esc(ch.label) + ': ' + esc(fmtTokens(ch.tokens)) + ' (' + esc(fmtPct(ch.percentOfUsed, 1)) + ')"></div>';
        }).join('')
      : '<div class="cx-stack-seg" style="width:' + ctxPct + '%;background:var(--accent-primary)"></div>';

    const ctxLegendRows = channels.length
      ? '<div class="cx-legend-grid">' + channels.map((ch) => (
          '<div class="cx-legend-row">' +
          '<span class="cx-legend-left"><span class="cx-swatch" style="background:var(' + ch.colorVar + ')"></span><span>' + esc(ch.label) + '</span></span>' +
          '<span class="cx-legend-val">' + esc(fmtTokens(ch.tokens)) + ' · ' + esc(fmtPct(ch.percentOfUsed, 0)) + '</span>' +
          '</div>'
        )).join('') + '</div>'
      : '';

    const isRemainingMode = settings.quotaDisplayMode === 'remaining';
    const runningCount = Number(telemetry && telemetry.runningCount) || 0;
    const cyc = rl && rl.cycleStats;
    const est = rl && rl.rateEstimate;

    const renderMiniQ = (title, bucket, cycleData, eqUsdEst, eqTokEst) => {
      if (!bucket) return '';
      const used = Number(bucket.usedPercent) || 0;
      const rem = Number(bucket.remainingPercent) || Math.max(0, 100 - used);
      const val = isRemainingMode ? rem : used;
      const pctStr = (+val).toFixed(val % 1 === 0 ? 0 : 1) + '%';
      const barW = Math.min(100, Math.max(0, val));
      const rsvW = !isRemainingMode && runningCount > 0 && barW < 99
        ? Math.min(100 - barW, Math.max(1.4, runningCount * 1.6))
        : 0;
      const sev = !isRemainingMode
        ? (used >= 97 ? ' is-danger' : used >= 90 ? ' is-warn' : '')
        : (rem <= 5 ? ' is-danger' : rem <= 15 ? ' is-warn' : '');
      const inlineUsage = cycleData
        ? '· ' + fmtTokens(cycleData.totalTokens) + ' (' + fmtCost(cycleData.costUsd, settings) + ')'
        : '';
      const fullUsd = eqUsdEst ?? (cycleData && cycleData.eqFullUsd);
      const fullTok = eqTokEst ?? (cycleData && cycleData.eqFullTokens);
      const miniTip = cycleData
        ? title + '：' + fmtTokens(cycleData.totalTokens) + ' · ' + fmtCost(cycleData.costUsd, settings) +
          (fullUsd > 0 ? ' · 满池约 ' + fmtCost(fullUsd, settings) + (fullTok > 0 ? ' (' + fmtTokens(fullTok) + ')' : '') : '')
        : '';
      return (
        '<div class="cx-quota-row">' +
        '<div class="cx-quota-head">' +
        '<span class="cx-quota-left" title="' + esc(miniTip) + '"><span class="cx-quota-title">' + esc(title) + '</span>' +
        (inlineUsage ? '<span class="cx-quota-inline-usage">' + esc(inlineUsage) + '</span>' : '') + '</span>' +
        '<span class="cx-quota-meta">' + esc(fmtCountdown(bucket.resetsAt)) + ' · ' + (isRemainingMode ? '剩余 ' : '已用 ') + '<b>' + pctStr + '</b></span>' +
        '</div>' +
        '<div class="cx-progress-track">' +
        '<div class="cx-progress-fill' + sev + (rsvW > 0 ? ' has-reserved' : '') + '" style="width:' + barW.toFixed(1) + '%"></div>' +
        (rsvW > 0 ? '<div class="cx-progress-reserved" style="width:' + rsvW.toFixed(1) + '%"></div>' : '') +
        '</div>' +
        '</div>'
      );
    };

    const quotaHtml = rl && (rl.primary || rl.secondary)
      ? '<div style="display:flex;flex-direction:column;gap:8px;padding-top:8px;border-top:1px solid var(--border-hairline)">' +
        renderMiniQ('5h (Codex)', rl.primary, cyc && cyc.primary5h, est && est.eqFull5hUsd, est && est.eqFull5hTokens) +
        renderMiniQ('周限 (Codex)', rl.secondary, cyc && cyc.weekly, est && est.eqFullWeeklyUsd, est && est.eqFullWeeklyTokens) +
        '<div class="cx-quota-legend">' +
        '<span class="cx-q-legend-items">' +
        '<span class="cx-q-legend-item"><span class="cx-q-legend-dash"></span>' + (isRemainingMode ? '剩余' : '实占') + '</span>' +
        '<span class="cx-q-legend-item"><span class="cx-q-legend-dash is-reserved"></span>预占</span>' +
        '</span>' +
        '<span>会话累计 ' + esc(fmtCost(conv.totalCostUsd, settings)) + ' · 缓存 ' + esc(fmtPct(conv.totalUsage.cacheHitRate, 1)) + '</span>' +
        '</div>' +
        '</div>'
      : '';

    const phaseChip = conv.isRunning
      ? '<span class="cx-badge is-ok">' + esc(phaseLabel(conv.activePhase)) + '</span>'
      : '';

    return (
      '<div class="cx-hover-card">' +
      '<div class="cx-row-between">' +
      '<div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:290px" title="' + esc(conv.title) + '">' + esc(conv.title) + '</div>' +
      '<div class="cx-row">' + phaseChip + '<span class="cx-badge is-accent">' + esc(conv.modelLabel || '未知') + '</span></div>' +
      '</div>' +
      '<div class="cx-kpi-matrix' + colsCls + '">' + kpiHtml + '</div>' +
      '<div class="cx-quota-row">' +
      '<div class="cx-quota-head"><span class="cx-quota-left"><span class="cx-quota-title">上下文窗口</span><span class="cx-quota-inline-usage">· 剩余 ' + esc(fmtTokens(ctxRem)) + '</span></span>' +
      '<span class="cx-quota-meta"><b>' + esc(fmtTokens(conv.context.usedTokens)) + '</b> / ' + esc(fmtTokens(conv.context.limitTokens)) + ' (' + ctxPct + '%)</span></div>' +
      '<div class="cx-stack-bar">' + stackSegments + '</div>' +
      ctxLegendRows +
      '</div>' +
      quotaHtml +
      '<div class="cx-row-between" style="font-size:11px;color:var(--text-muted)"><span>左键打开完整四标签面板</span><span>右键立即刷新</span></div>' +
      '</div>'
    );
  }

  function buildRunningCardHtml(telemetry) {
    const running = (telemetry && telemetry.runningSessions) || [];
    if (running.length === 0) {
      return (
        '<div class="cx-running-card">' +
        '<div class="cx-card-head"><span class="cx-card-title">运行中任务</span><span class="cx-badge">0 活跃</span></div>' +
        '<div class="cx-empty" style="padding:12px 6px">当前没有正在执行的 Codex 会话</div>' +
        '</div>'
      );
    }
    const items = running.map((s) => (
      '<div class="cx-rank-item is-clickable" data-select-session="' + esc(s.id) + '">' +
      '<div class="cx-rank-top"><span class="cx-rank-name">' + esc(s.title) + '</span>' +
      '<span class="cx-badge is-ok">' + esc(phaseLabel(s.activePhase)) + ' · ' + esc(fmtDuration(s.elapsedMs)) + '</span></div>' +
      '<div class="cx-rank-meta"><span>' + esc(s.modelLabel || 'Codex') + ' · ' + esc(s.projectName) + '</span>' +
      '<span>' + esc(fmtTps(s.latestTps)) + ' · ' + Math.round((s.contextRatio || 0) * 100) + '%</span></div>' +
      '</div>'
    )).join('');
    return (
      '<div class="cx-running-card">' +
      '<div class="cx-card-head"><span class="cx-card-title">运行中任务</span><span class="cx-badge is-ok">' + running.length + ' 活跃</span></div>' +
      '<div class="cx-rank-list">' + items + '</div>' +
      '</div>'
    );
  }

  // ==================== View 1: Live Overview (1:1 Aligned with Antigravity) ====================
  function fmtNumOnlyTps(tps) {
    const n = Number(tps);
    if (!Number.isFinite(n) || n <= 0) return { num: '--', unit: 'tok/s' };
    return { num: n >= 100 ? n.toFixed(0) : n.toFixed(1), unit: 'tok/s' };
  }

  function fmtNumOnlySec(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n < 0) return { num: '--', unit: 's' };
    const s = n / 1000;
    if (s < 1) return { num: s.toFixed(2), unit: 's' };
    if (s < 100) return { num: s.toFixed(1), unit: 's' };
    return { num: String(Math.round(s)), unit: 's' };
  }

  function buildMetricCard(metricId, telemetry) {
    const conv = telemetry && telemetry.activeConversation;
    const rl = telemetry && telemetry.rateLimits;
    const settings = (telemetry && telemetry.settings) || {};
    const isRemainingMode = settings.quotaDisplayMode === 'remaining';

    switch (metricId) {
      case 'tps': {
        const f = fmtNumOnlyTps(conv && conv.latestTps);
        const cls = conv && conv.latestTps > 0 ? 'is-ok' : '';
        return { label: '输出速度', num: f.num, unit: f.unit, cls, tip: '最近单步生成速度 · 会话均速 ' + fmtTps(conv && conv.avgTps) };
      }
      case 'ttft': {
        const f = fmtNumOnlySec(conv && conv.latestTtftMs);
        return { label: '首字延迟', num: f.num, unit: f.unit, cls: '', tip: '最近首字延迟 · 平均 ' + fmtSec(conv && conv.avgTtftMs) + (conv && conv.isFallbackTtft ? ' (沿用最近有效值)' : '') };
      }
      case 'avgTps': {
        const f = fmtNumOnlyTps(conv && conv.avgTps);
        const cls = conv && conv.avgTps > 0 ? 'is-ok' : '';
        return { label: '平均速度', num: f.num, unit: f.unit, cls, tip: '当前会话 Token 加权平均生成速度（不含压缩步）' };
      }
      case 'stepCost':
        return { label: '本次费用', num: fmtCost(conv && conv.latestStepCostUsd, settings), unit: '', cls: '', tip: '最近一次调用估算费用 · 会话累计 ' + fmtCost(conv && conv.totalCostUsd, settings) };
      case 'sessionCost':
        return { label: '会话费用', num: fmtCost(conv && conv.totalCostUsd, settings), unit: '', cls: '', tip: '会话累计估算费用 · 缓存已省 ' + fmtCost(conv && conv.totalCacheSavedUsd, settings) };
      case 'cacheRate': {
        const r = conv && conv.totalUsage ? conv.totalUsage.cacheHitRate : 0;
        return { label: '缓存命中', num: Math.min(100, Math.max(0, r * 100)).toFixed(1), unit: '%', cls: 'is-accent', tip: '缓存命中 ' + fmtTokens(conv && conv.totalUsage ? conv.totalUsage.cachedInputTokens : 0) + ' · 节省 ' + fmtCost(conv && conv.totalCacheSavedUsd, settings) };
      }
      case 'quota5h': {
        const b = rl && rl.primary;
        const val = b ? (isRemainingMode ? b.remainingPercent : b.usedPercent) : null;
        return {
          label: isRemainingMode ? '5h 剩余' : '5h 已用',
          num: val != null ? (+val).toFixed(val % 1 === 0 ? 0 : 1) : '--',
          unit: val != null ? '%' : '',
          cls: b && b.usedPercent >= 90 ? 'is-warn' : 'is-accent',
          tip: b ? fmtCountdown(b.resetsAt) : '等待上报',
        };
      }
      case 'quotaWeek': {
        const b = rl && rl.secondary;
        const val = b ? (isRemainingMode ? b.remainingPercent : b.usedPercent) : null;
        return {
          label: isRemainingMode ? '周限剩余' : '周限已用',
          num: val != null ? (+val).toFixed(val % 1 === 0 ? 0 : 1) : '--',
          unit: val != null ? '%' : '',
          cls: b && b.usedPercent >= 90 ? 'is-warn' : 'is-ok',
          tip: b ? fmtCountdown(b.resetsAt) : '等待上报',
        };
      }
      case 'sessionTokens':
        return {
          label: '已用 Token',
          num: fmtTokens(conv && conv.totalUsage ? conv.totalUsage.totalTokens : 0),
          unit: '',
          cls: '',
          tip: '输出 ' + fmtTokens(conv && conv.totalUsage ? conv.totalUsage.outputTokens : 0) + ' (思考 ' + fmtTokens(conv && conv.totalUsage ? conv.totalUsage.reasoningTokens : 0) + ')',
        };
      default:
        return { label: metricId, num: '--', unit: '', cls: '', tip: '' };
    }
  }

  function renderOverviewView(telemetry) {
    const conv = telemetry && telemetry.activeConversation;
    const rl = telemetry && telemetry.rateLimits;
    const settings = (telemetry && telemetry.settings) || {};
    const metrics = Array.isArray(settings.overviewMetrics) && settings.overviewMetrics.length
      ? settings.overviewMetrics
      : ['tps', 'ttft', 'avgTps', 'stepCost'];

    const colsCls = metrics.length <= 3 ? ' cols-' + metrics.length : '';
    const kpiHtml = metrics.map((id) => {
      const m = buildMetricCard(id, telemetry);
      return (
        '<div class="cx-kpi-cell" title="' + esc(m.tip) + '">' +
        '<span class="cx-kpi-label">' + esc(m.label) + '</span>' +
        '<div class="cx-kpi-val-line">' +
        '<span class="cx-kpi-num ' + m.cls + '">' + esc(m.num) + '</span>' +
        (m.unit ? '<span class="cx-kpi-unit">' + esc(m.unit) + '</span>' : '') +
        '</div>' +
        '</div>'
      );
    }).join('');

    // Context Window Card
    let ctxTarget = conv ? conv.context : null;
    const subagents = (conv && conv.subagents) || [];
    if (state.ctxAgentId !== 'main') {
      const foundSub = subagents.find((s) => s.id === state.ctxAgentId);
      if (foundSub) ctxTarget = foundSub.context;
      else state.ctxAgentId = 'main';
    }

    const agentChips = subagents.length > 0
      ? '<div class="cx-chip-row">' +
        '<button type="button" class="cx-chip' + (state.ctxAgentId === 'main' ? ' is-active' : '') + '" data-ctx-agent="main">主代理</button>' +
        subagents.slice(0, 6).map((sub) => (
          '<button type="button" class="cx-chip' + (state.ctxAgentId === sub.id ? ' is-active' : '') + '" data-ctx-agent="' + esc(sub.id) + '">' + esc(sub.role || '子代理') + ' (' + sub.stepCount + ')</button>'
        )).join('') +
        '</div>'
      : '';

    const ctxUsed = ctxTarget ? ctxTarget.usedTokens : 0;
    const ctxLimit = ctxTarget ? ctxTarget.limitTokens : 272000;
    const ctxRem = Math.max(0, ctxLimit - ctxUsed);
    const ctxPct = Math.round(((ctxTarget && ctxTarget.ratio) || 0) * 100);
    const channels = (ctxTarget && ctxTarget.channels) || [];

    const stackSegments = channels.map((ch) => {
      const w = Math.max(0.6, ch.percentOfLimit * 100);
      return '<div class="cx-stack-seg" style="width:' + w.toFixed(2) + '%;background:var(' + ch.colorVar + ')" title="' + esc(ch.label) + ': ' + esc(fmtTokens(ch.tokens)) + ' (' + esc(fmtPct(ch.percentOfUsed, 1)) + ')"></div>';
    }).join('');

    const legendRows = channels.length
      ? channels.map((ch) => (
          '<div class="cx-legend-row">' +
          '<span class="cx-legend-left"><span class="cx-swatch" style="background:var(' + ch.colorVar + ')"></span><span>' + esc(ch.label) + '</span></span>' +
          '<span class="cx-legend-val">' + esc(fmtTokens(ch.tokens)) + ' · ' + esc(fmtPct(ch.percentOfUsed, 0)) + '</span>' +
          '</div>'
        )).join('')
      : '<div class="cx-empty" style="padding:8px 0">暂无上下文明细</div>';

    // Quota Pools Card (1:1 Aligned with Antigravity `可用额度` + clickable `?` 实测倍率预估浮窗)
    const isRemainingMode = settings.quotaDisplayMode === 'remaining';
    const runningCount = Number(telemetry && telemetry.runningCount) || 0;
    const cyc = rl && rl.cycleStats;
    const est = rl && rl.rateEstimate;
    const planLabel = (rl && rl.planType) ? String(rl.planType) : 'OpenAI Codex';

    const fmtRateEqVal = (usd) => {
      const n = Number(usd);
      if (!Number.isFinite(n) || n <= 0) return '--';
      const isCny = settings && settings.currency === 'CNY';
      const fx = Number(settings && settings.fxUsdToCny) || 7.25;
      const v = isCny ? n * fx : n;
      const sym = isCny ? '¥' : '$';
      return v >= 10 ? sym + Math.round(v) : sym + Number(v.toFixed(1));
    };

    const fmtRatePerUsd = (r) => {
      const n = Number(r);
      if (!Number.isFinite(n) || n <= 0) return '--';
      return String(Number(n.toFixed(2)));
    };

    const buildRateRowHtml = ({
      name,
      isMutedName = false,
      isFallback = false,
      multiplier = null,
      rate5hPctPerUsd = null,
      rateWeeklyPctPerUsd = null,
      eqFull5hUsd = null,
      eqFullWeeklyUsd = null,
      eqFull5hTokens = null,
      eqFullWeeklyTokens = null,
      samples = 0,
      isPreliminary = false,
    }) => {
      const multNum = Number(multiplier);
      const multHtml = Number.isFinite(multNum) && multNum > 0
        ? '<span class="cx-qr-mult-badge' + (multNum >= 1.5 ? ' is-high' : '') + '">' + Number(multNum.toFixed(1)) + 'x</span>'
        : '';
      const has5hRate = rate5hPctPerUsd != null && Number(rate5hPctPerUsd) > 0;
      const primaryRate = has5hRate ? rate5hPctPerUsd : rateWeeklyPctPerUsd;
      const subParts = [];
      if (primaryRate != null && Number(primaryRate) > 0) {
        subParts.push((has5hRate ? '5h ' : '周限 ') + fmtRatePerUsd(primaryRate) + '%/$');
      }
      if (isPreliminary) {
        subParts.push('周期初估');
      } else if (Number(samples) > 0) {
        subParts.push(Number(samples) + ' 样本');
      }

      const eqCells = [];
      if (eqFull5hUsd != null && Number(eqFull5hUsd) > 0) {
        eqCells.push(
          '<div class="cx-qr-eq-cell">' +
          '<span class="cx-qr-eq-k">5h</span>' +
          '<span class="cx-qr-eq-v">≈ ' + esc(fmtRateEqVal(eqFull5hUsd)) + '</span>' +
          (Number(eqFull5hTokens) > 0 ? '<span class="cx-qr-eq-tok">· ' + esc(fmtTokens(eqFull5hTokens)) + '</span>' : '') +
          '</div>'
        );
      }
      if (eqFullWeeklyUsd != null && Number(eqFullWeeklyUsd) > 0) {
        eqCells.push(
          '<div class="cx-qr-eq-cell">' +
          '<span class="cx-qr-eq-k">周限</span>' +
          '<span class="cx-qr-eq-v">≈ ' + esc(fmtRateEqVal(eqFullWeeklyUsd)) + '</span>' +
          (Number(eqFullWeeklyTokens) > 0 ? '<span class="cx-qr-eq-tok">· ' + esc(fmtTokens(eqFullWeeklyTokens)) + '</span>' : '') +
          '</div>'
        );
      }

      return (
        '<div class="cx-qr-model-row' + (isFallback ? ' is-fallback' : '') + '">' +
        '<div class="cx-qr-row-top">' +
        '<div class="cx-qr-model-left">' +
        '<span class="cx-qr-model-name' + (isMutedName ? ' is-muted' : '') + '">' + esc(name) + '</span>' +
        multHtml +
        '</div>' +
        (subParts.length ? '<span class="cx-qr-meta">' + esc(subParts.join(' · ')) + '</span>' : '') +
        '</div>' +
        (eqCells.length ? '<div class="cx-qr-eq-grid">' + eqCells.join('') + '</div>' : '') +
        '</div>'
      );
    };

    let ratePopContentHtml = '<div class="cx-qr-empty">暂未采集到足够的单模型干净样本（5h / 周限有额度变化且满 2 次无抖动扣费后自动生成）。</div>';
    if (est && typeof est === 'object') {
      const models = Array.isArray(est.models) ? est.models : [];
      const hasPoolFallback =
        (est.eqFull5hUsd != null && Number(est.eqFull5hUsd) > 0) ||
        (est.eqFullWeeklyUsd != null && Number(est.eqFullWeeklyUsd) > 0);
      const anyModelHasWeekly = models.some((m) => m && m.eqFullWeeklyUsd != null);
      const rows = [];
      if (models.length > 0) {
        for (const m of models) {
          rows.push(buildRateRowHtml({
            name: m.model,
            multiplier: m.multiplier,
            rate5hPctPerUsd: m.rate5hPctPerUsd,
            rateWeeklyPctPerUsd: m.rateWeeklyPctPerUsd,
            eqFull5hUsd: m.eqFull5hUsd,
            eqFullWeeklyUsd: m.eqFullWeeklyUsd,
            eqFull5hTokens: m.eqFull5hTokens,
            eqFullWeeklyTokens: m.eqFullWeeklyTokens,
            samples: m.samples,
          }));
        }
        if (!anyModelHasWeekly && est.eqFullWeeklyUsd != null) {
          rows.push(buildRateRowHtml({
            name: '池综合均值',
            isMutedName: true,
            isFallback: true,
            rateWeeklyPctPerUsd: est.rateWeeklyPctPerUsd,
            eqFullWeeklyUsd: est.eqFullWeeklyUsd,
            eqFullWeeklyTokens: est.eqFullWeeklyTokens,
            samples: Number(est.samplesWeekly) || 0,
            isPreliminary: Boolean(est.isPreliminaryWeekly),
          }));
        }
      } else if (hasPoolFallback) {
        const primaryIs5h = est.rate5hPctPerUsd != null;
        rows.push(buildRateRowHtml({
          name: '池综合均值',
          isMutedName: true,
          isFallback: false,
          rate5hPctPerUsd: est.rate5hPctPerUsd,
          rateWeeklyPctPerUsd: est.rateWeeklyPctPerUsd,
          eqFull5hUsd: est.eqFull5hUsd,
          eqFullWeeklyUsd: est.eqFullWeeklyUsd,
          eqFull5hTokens: est.eqFull5hTokens,
          eqFullWeeklyTokens: est.eqFullWeeklyTokens,
          samples: Math.max(Number(est.samples5h) || 0, Number(est.samplesWeekly) || 0),
          isPreliminary: primaryIs5h ? Boolean(est.isPreliminary5h) : Boolean(est.isPreliminaryWeekly),
        }));
      }
      if (rows.length > 0) {
        ratePopContentHtml =
          '<div class="cx-qr-pool-group">' +
          '<div class="cx-qr-pool-label">Codex 配额池</div>' +
          '<div class="cx-qr-model-list">' + rows.join('') + '</div>' +
          '</div>';
      }
    }

    const ratePopoverHtml =
      '<div class="cx-quota-rate-popover' + (state.ratePopOpen ? ' is-open' : '') + '" data-rate-popover role="dialog" aria-label="实测倍率预估">' +
      '<div class="cx-qr-head">' +
      '<span class="cx-qr-title">实测倍率预估</span>' +
      '<span class="cx-qr-account" title="' + esc(planLabel) + '">' + esc(planLabel) + '</span>' +
      '</div>' +
      '<div class="cx-qr-body">' + ratePopContentHtml + '</div>' +
      '</div>';

    const pulseIconSvg = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="1 8 4 8 6 3 10 13 12 8 15 8"/></svg>';
    const helpCircleSvg = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';

    let quotaBody = '<div class="cx-empty" style="padding:8px 0">暂未捕获到 Codex 配额数据，发送一次消息后自动同步</div>';
    if (rl && (rl.primary || rl.secondary)) {
      const renderQuotaPool = (title, bucket, cycleData, eqUsdEst, eqTokEst) => {
        if (!bucket) return '';
        const used = Number(bucket.usedPercent) || 0;
        const rem = Number(bucket.remainingPercent) || Math.max(0, 100 - used);
        const displayPct = isRemainingMode ? rem : used;
        const pctStr = (+displayPct).toFixed(displayPct % 1 === 0 ? 0 : 1) + '%';
        const barW = Math.min(100, Math.max(0, displayPct));
        const rsvW = !isRemainingMode && runningCount > 0 && barW < 99
          ? Math.min(100 - barW, Math.max(1.4, runningCount * 1.6))
          : 0;
        const sev = !isRemainingMode
          ? (used >= 97 ? ' is-danger' : used >= 90 ? ' is-warn' : '')
          : (rem <= 5 ? ' is-danger' : rem <= 15 ? ' is-warn' : '');
        const inlineUsage = cycleData
          ? '· ' + fmtTokens(cycleData.totalTokens) + ' (' + fmtCost(cycleData.costUsd, settings) + ')'
          : '';
        const fullRefUsd = eqUsdEst ?? (cycleData && cycleData.eqFullUsd);
        const fullRefTok = eqTokEst ?? (cycleData && cycleData.eqFullTokens);
        const fullCapStr = fullRefUsd > 0
          ? ' · 满池约 ' + fmtRateEqVal(fullRefUsd) + (fullRefTok > 0 ? ' (' + fmtTokens(fullRefTok) + ')' : '')
          : '';
        const usageTip = cycleData
          ? title + ' 周期累计：' + fmtTokens(cycleData.totalTokens) + ' Tokens · ' + fmtCost(cycleData.costUsd, settings) + ' (' + cycleData.steps + ' 步)' + fullCapStr
          : '';
        const clk = fmtResetClock(bucket.resetsAt);
        const metaStr = fmtCountdown(bucket.resetsAt) + ' · ' + (isRemainingMode ? '剩余 ' : '已用 ') + pctStr;
        return (
          '<div class="cx-quota-row">' +
          '<div class="cx-quota-head">' +
          '<span class="cx-quota-left" title="' + esc(usageTip) + '"><span class="cx-quota-title">' + esc(title) + '</span>' +
          (inlineUsage ? '<span class="cx-quota-inline-usage">' + esc(inlineUsage) + '</span>' : '') + '</span>' +
          '<span class="cx-quota-meta" title="' + (clk ? '重置时刻 ' + esc(clk) : '') + '">' + esc(metaStr) + '</span>' +
          '</div>' +
          '<div class="cx-progress-track">' +
          '<div class="cx-progress-fill' + sev + (rsvW > 0 ? ' has-reserved' : '') + '" style="width:' + barW.toFixed(1) + '%"></div>' +
          (rsvW > 0 ? '<div class="cx-progress-reserved" style="width:' + rsvW.toFixed(1) + '%" title="当前有 ' + runningCount + ' 个活跃会话正在消耗配额"></div>' : '') +
          '</div>' +
          '</div>'
        );
      };

      const resetHint = rl.primary && rl.primary.resetsAt ? '5h 重置 ' + fmtResetClock(rl.primary.resetsAt) : '';
      quotaBody =
        renderQuotaPool('5h (Codex)', rl.primary, cyc && cyc.primary5h, est && est.eqFull5hUsd, est && est.eqFull5hTokens) +
        renderQuotaPool('周限 (Codex)', rl.secondary, cyc && cyc.weekly, est && est.eqFullWeeklyUsd, est && est.eqFullWeeklyTokens) +
        '<div class="cx-quota-legend">' +
        '<span class="cx-q-legend-items">' +
        '<span class="cx-q-legend-item"><span class="cx-q-legend-dash"></span>' + (isRemainingMode ? '剩余' : '实占') + '</span>' +
        '<span class="cx-q-legend-item"><span class="cx-q-legend-dash is-reserved"></span>预占</span>' +
        '</span>' +
        '<span>' + esc(resetHint) + '</span>' +
        '</div>';
    }

    const running = (telemetry && telemetry.runningSessions) || [];
    const activeBody = running.length
      ? '<div class="cx-rank-list">' + running.map((s) => (
          '<div class="cx-rank-item is-clickable" data-select-session="' + esc(s.id) + '">' +
          '<div class="cx-rank-top"><span class="cx-rank-name">' + esc(s.title) + '</span><span class="cx-badge is-ok">' + esc(phaseLabel(s.activePhase)) + ' · ' + esc(fmtDuration(s.elapsedMs)) + '</span></div>' +
          '<div class="cx-rank-meta"><span>' + esc(s.modelLabel) + ' · ' + esc(s.projectName) + '</span><span>' + esc(fmtTps(s.latestTps)) + '</span></div>' +
          '</div>'
        )).join('') + '</div>'
      : '<div class="cx-card-sub">当前无运行中会话 · 最近会话更新于 ' + esc(conv ? fmtTimeHms(conv.updatedAtMs) : '--') + '</div>';

    return (
      '<div class="cx-kpi-matrix' + colsCls + '">' + kpiHtml + '</div>' +
      '<div class="cx-card">' +
      '<div class="cx-card-head">' +
      '<span class="cx-card-title">上下文窗口构成' + (conv && conv.compactionCount > 0 ? ' <span class="cx-badge is-accent">已压缩 ' + conv.compactionCount + ' 次</span>' : '') + '</span>' +
      '<span class="cx-card-sub"><b>' + esc(fmtTokens(ctxUsed)) + '</b> / ' + esc(fmtTokens(ctxLimit)) + ' (' + ctxPct + '%) · 剩余 ' + esc(fmtTokens(ctxRem)) + '</span>' +
      '</div>' +
      agentChips +
      '<div class="cx-stack-bar">' + stackSegments + '</div>' +
      '<div class="cx-legend-grid">' + legendRows + '</div>' +
      '</div>' +
      '<div class="cx-card cx-quota-card">' +
      '<div class="cx-card-head">' +
      '<span class="cx-card-title">' + pulseIconSvg + '<span>可用额度</span>' +
      '<button type="button" class="cx-quota-help-btn' + (state.ratePopOpen ? ' is-open' : '') + '" data-act="toggle-rate-pop" aria-label="查看实测倍率预估" aria-haspopup="true" aria-expanded="' + (state.ratePopOpen ? 'true' : 'false') + '">' + helpCircleSvg + '</button>' +
      '</span>' +
      '<div class="cx-row">' +
      '<span class="cx-card-sub">' + esc(planLabel) + '</span>' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + (!isRemainingMode ? ' is-active' : '') + '" data-set-qmode="used">已用</button>' +
      '<button type="button" class="cx-seg-btn' + (isRemainingMode ? ' is-active' : '') + '" data-set-qmode="remaining">剩余</button>' +
      '</div>' +
      '</div>' +
      '</div>' +
      ratePopoverHtml +
      quotaBody +
      '</div>' +
      '<div class="cx-card">' +
      '<div class="cx-card-head"><span class="cx-card-title">实时活跃任务与子代理</span><span class="cx-badge">' + running.length + ' 运行中 · ' + subagents.length + ' 子代理</span></div>' +
      activeBody +
      '</div>'
    );
  }

  // ==================== View 2: History Analytics ====================
  function buildTrendSvg(trend, metricKey, settings) {
    if (!Array.isArray(trend) || trend.length === 0) return '<div class="cx-empty">该时间窗内暂无调用记录</div>';
    const W = 480;
    const H = 132;
    const padL = 6, padR = 6, padT = 14, padB = 22;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const vals = trend.map((b) => Number(b[metricKey] || 0));
    const maxVal = Math.max(1e-6, ...vals);
    let peakIdx = 0;
    for (let i = 1; i < vals.length; i += 1) if (vals[i] > vals[peakIdx]) peakIdx = i;

    const pts = vals.map((v, i) => ({
      x: trend.length === 1 ? padL + plotW / 2 : padL + (i / (trend.length - 1)) * plotW,
      y: padT + plotH - (v / maxVal) * plotH,
      v,
      b: trend[i],
    }));

    let linePath = 'M ' + pts[0].x.toFixed(1) + ' ' + pts[0].y.toFixed(1);
    for (let i = 1; i < pts.length; i += 1) {
      const p0 = pts[i - 1], p1 = pts[i];
      const cx = ((p0.x + p1.x) / 2).toFixed(1);
      linePath += ' C ' + cx + ' ' + p0.y.toFixed(1) + ', ' + cx + ' ' + p1.y.toFixed(1) + ', ' + p1.x.toFixed(1) + ' ' + p1.y.toFixed(1);
    }
    const areaPath = linePath + ' L ' + pts[pts.length - 1].x.toFixed(1) + ' ' + (padT + plotH) + ' L ' + pts[0].x.toFixed(1) + ' ' + (padT + plotH) + ' Z';

    const labelStep = Math.max(1, Math.ceil(pts.length / 6));
    const xLabels = pts
      .filter((_, i) => i === 0 || i === pts.length - 1 || i % labelStep === 0)
      .map((p) => '<text x="' + p.x.toFixed(1) + '" y="' + (H - 4) + '" text-anchor="middle" fill="var(--text-muted)" font-size="10">' + esc(p.b.label) + '</text>')
      .join('');

    const hoverIdx = state.hoverChartIdx >= 0 && state.hoverChartIdx < pts.length ? state.hoverChartIdx : peakIdx;
    const activePt = pts[hoverIdx];
    const fmtVal = (v) => (metricKey === 'costUsd' ? fmtCost(v, settings) : fmtTokens(v));

    const hitRects = pts.map((p, i) => {
      const rw = plotW / Math.max(1, pts.length);
      return '<rect x="' + (p.x - rw / 2).toFixed(1) + '" y="0" width="' + rw.toFixed(1) + '" height="' + H + '" fill="transparent" data-chart-idx="' + i + '" />';
    }).join('');

    return (
      '<div class="cx-chart-box">' +
      '<div class="cx-chart-tip">' + (hoverIdx === peakIdx ? '峰值 ' : '') + '<b>' + esc(activePt.b.key) + '</b> · ' + esc(fmtVal(activePt.v)) + ' · ' + activePt.b.steps + ' 步</div>' +
      '<svg class="cx-chart-svg" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none">' +
      '<defs><linearGradient id="cxAreaGrad" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="var(--accent-primary)" stop-opacity="0.34" />' +
      '<stop offset="100%" stop-color="var(--accent-primary)" stop-opacity="0.02" />' +
      '</linearGradient></defs>' +
      '<line x1="' + padL + '" y1="' + (padT + plotH) + '" x2="' + (W - padR) + '" y2="' + (padT + plotH) + '" stroke="var(--border-hairline)" stroke-width="1" />' +
      '<path d="' + areaPath + '" fill="url(#cxAreaGrad)" />' +
      '<path d="' + linePath + '" fill="none" stroke="var(--accent-primary)" stroke-width="2" />' +
      '<line x1="' + activePt.x.toFixed(1) + '" y1="' + padT + '" x2="' + activePt.x.toFixed(1) + '" y2="' + (padT + plotH) + '" stroke="var(--accent-primary)" stroke-dasharray="2 2" stroke-opacity="0.6" />' +
      '<circle cx="' + activePt.x.toFixed(1) + '" cy="' + activePt.y.toFixed(1) + '" r="3.5" fill="var(--accent-primary)" stroke="var(--surface-card)" stroke-width="1.5" />' +
      xLabels + hitRects +
      '</svg>' +
      '</div>'
    );
  }

  function buildHeatmapHtml(heatmap, settings) {
    if (!Array.isArray(heatmap) || heatmap.length === 0) return '<div class="cx-empty">暂无日历热力数据</div>';
    const cells = heatmap.map((c) => {
      const tip = c.key + ': ' + fmtTokens(c.totalTokens) + ' Token · ' + fmtCost(c.costUsd, settings) + ' (' + c.steps + ' 步)';
      return '<div class="cx-hm-cell lv-' + c.level + '" title="' + esc(tip) + '"></div>';
    }).join('');
    return (
      '<div class="cx-heatmap-grid">' + cells + '</div>' +
      '<div class="cx-row-between" style="font-size:10.5px;color:var(--text-muted)">' +
      '<span>近 14 周每日消耗强度</span>' +
      '<span class="cx-row">少 <span class="cx-swatch" style="background:var(--hm-0)"></span><span class="cx-swatch" style="background:var(--hm-1)"></span><span class="cx-swatch" style="background:var(--hm-2)"></span><span class="cx-swatch" style="background:var(--hm-3)"></span><span class="cx-swatch" style="background:var(--hm-4)"></span> 多</span>' +
      '</div>'
    );
  }

  function buildMonthlyStackedSvg(monthly, settings) {
    if (!Array.isArray(monthly) || monthly.length === 0) return '';
    const maxTok = Math.max(1, ...monthly.map((m) => m.totalTokens));
    const W = 480, H = 112, padB = 20, padT = 8;
    const plotH = H - padB - padT;
    const colW = W / monthly.length;
    const barW = Math.max(12, Math.min(24, colW - 10));

    const bars = monthly.map((m, i) => {
      const cx = i * colW + colW / 2;
      const x = cx - barW / 2;
      const totalH = m.totalTokens > 0 ? Math.max(4, (m.totalTokens / maxTok) * plotH) : 0;
      const sum = Math.max(1, m.uncachedInput + m.cachedInput + m.reasoning + m.text);
      const parts = [
        { v: m.cachedInput, c: 'var(--seg-cache)' },
        { v: m.uncachedInput, c: 'var(--seg-new)' },
        { v: m.reasoning, c: 'var(--seg-think)' },
        { v: m.text, c: 'var(--seg-text)' },
      ];
      let curY = padT + plotH;
      const rects = parts.map((p) => {
        if (p.v <= 0 || totalH <= 0) return '';
        const h = (p.v / sum) * totalH;
        curY -= h;
        return '<rect x="' + x.toFixed(1) + '" y="' + curY.toFixed(1) + '" width="' + barW + '" height="' + Math.max(1, h).toFixed(1) + '" fill="' + p.c + '" rx="1.5" />';
      }).join('');
      const tip = m.key + ': ' + fmtTokens(m.totalTokens) + ' Token · ' + fmtCost(m.costUsd, settings) + ' (' + m.steps + ' 步)';
      return (
        '<g><title>' + esc(tip) + '</title>' +
        '<rect x="' + x.toFixed(1) + '" y="' + padT + '" width="' + barW + '" height="' + plotH + '" fill="var(--surface-track)" opacity="0.35" rx="3" />' +
        rects +
        '<text x="' + cx.toFixed(1) + '" y="' + (H - 4) + '" text-anchor="middle" fill="var(--text-muted)" font-size="9.5">' + esc(m.label) + '</text>' +
        '</g>'
      );
    }).join('');

    return '<svg class="cx-chart-svg" style="height:112px" viewBox="0 0 ' + W + ' ' + H + '">' + bars + '</svg>';
  }

  function renderAnalyticsView(telemetry) {
    const an = telemetry && telemetry.analytics;
    const settings = (telemetry && telemetry.settings) || {};
    if (!an) return '<div class="cx-empty">正在聚合历史数据…</div>';

    const ranges = [
      { id: 'today', label: '今天' },
      { id: '1d', label: '1天' },
      { id: '7d', label: '7天' },
      { id: '14d', label: '14天' },
      { id: '30d', label: '30天' },
      { id: 'all', label: '全部' },
    ];
    const rangeHtml = ranges.map((r) => (
      '<button type="button" class="cx-seg-btn' + (an.range === r.id ? ' is-active' : '') + '" data-range="' + r.id + '">' + r.label + '</button>'
    )).join('');

    const s = an.summary;
    const list = state.rankMode === 'projects' ? an.projects : state.rankMode === 'sessions' ? an.sessions : an.models;

    const rankHtml = list.length
      ? list.map((item) => {
          const pct = Math.max(1, Math.round((item.share || 0) * 100));
          const clickAttr = state.rankMode === 'sessions' ? ' data-select-session="' + esc(item.id) + '"' : '';
          const metaLeft = state.rankMode === 'models'
            ? item.steps + ' 步 · 均速 ' + fmtTps(item.avgTps) + ' · 缓存 ' + fmtPct(item.cacheHitRate, 0)
            : state.rankMode === 'projects'
              ? item.sessionCount + ' 会话 · ' + item.steps + ' 步'
              : esc(item.projectName || '') + ' · ' + item.steps + ' 步';
          const barHtml = state.rankMode === 'models'
            ? renderFourSegmentBar(item.uncachedInputTokens, item.cachedInputTokens, item.reasoningTokens, item.textTokens, true)
            : '<div class="cx-progress-track" style="height:5px"><div class="cx-progress-fill" style="width:' + pct + '%"></div></div>';
          return (
            '<div class="cx-rank-item' + (state.rankMode === 'sessions' ? ' is-clickable' : '') + '"' + clickAttr + '>' +
            '<div class="cx-rank-top">' +
            '<span class="cx-rank-name" title="' + esc(item.label) + '">' + esc(item.label) + '</span>' +
            '<span style="font-family:var(--font-mono);font-size:11.5px;white-space:nowrap"><b>' + esc(fmtTokens(item.totalTokens)) + '</b> · ' + esc(fmtCost(item.costUsd, settings)) + '</span>' +
            '</div>' +
            barHtml +
            '<div class="cx-rank-meta"><span>' + metaLeft + '</span><span>输出 ' + esc(fmtTokens(item.outputTokens)) + ' · ' + pct + '%</span></div>' +
            '</div>'
          );
        }).join('')
      : '<div class="cx-empty">该时间范围内暂无排行数据</div>';

    const sourcesHtml = (an.sources || []).length
      ? '<div class="cx-card">' +
        '<div class="cx-card-head"><span class="cx-card-title">客户端来源分布</span><span class="cx-card-sub">' + an.sources.length + ' 类来源</span></div>' +
        '<div class="cx-rank-list">' + an.sources.map((src) => {
          const pct = Math.max(1, Math.round((src.share || 0) * 100));
          return (
            '<div class="cx-rank-item">' +
            '<div class="cx-rank-top"><span class="cx-rank-name">' + esc(src.label) + '</span><span style="font-family:var(--font-mono);font-size:11px">' + esc(fmtTokens(src.totalTokens)) + ' · ' + esc(fmtCost(src.costUsd, settings)) + ' (' + pct + '%)</span></div>' +
            '<div class="cx-progress-track" style="height:4px"><div class="cx-progress-fill" style="width:' + pct + '%"></div></div>' +
            '</div>'
          );
        }).join('') + '</div></div>'
      : '';

    return (
      '<div class="cx-row-between">' +
      '<div class="cx-seg-bar">' + rangeHtml + '</div>' +
      '<button type="button" class="cx-btn" style="height:26px;font-size:11px" data-copy-md>复制 Markdown</button>' +
      '</div>' +
      '<div class="cx-kpi-grid">' +
      '<div class="cx-kpi"><span class="cx-kpi-label">区间总 Token</span><span class="cx-kpi-val">' + esc(fmtTokens(s.totalTokens)) + '</span><span class="cx-kpi-meta">' + s.sessionCount + ' 会话 · ' + s.stepCount + ' 步</span></div>' +
      '<div class="cx-kpi"><span class="cx-kpi-label">估算总费用</span><span class="cx-kpi-val is-accent">' + esc(fmtCost(s.costUsd, settings)) + '</span><span class="cx-kpi-meta">缓存已省 ' + esc(fmtCost(s.cacheSavedUsd, settings)) + '</span></div>' +
      '<div class="cx-kpi"><span class="cx-kpi-label">缓存命中率</span><span class="cx-kpi-val is-ok">' + esc(fmtPct(s.cacheHitRate, 1)) + '</span><span class="cx-kpi-meta">新输入 ' + esc(fmtTokens(s.uncachedInputTokens)) + '</span></div>' +
      '<div class="cx-kpi"><span class="cx-kpi-label">加权均速</span><span class="cx-kpi-val">' + esc(fmtTps(s.avgTps)) + '</span><span class="cx-kpi-meta">平均首字 ' + esc(fmtSec(s.avgTtftMs)) + '</span></div>' +
      '</div>' +
      '<div class="cx-card">' +
      '<div class="cx-card-head"><span class="cx-card-title">Token 四段构成</span><span class="cx-card-sub">输出 ' + esc(fmtTokens(s.outputTokens)) + ' (思 ' + esc(fmtTokens(s.reasoningTokens)) + ' / 文 ' + esc(fmtTokens(s.textTokens)) + ')</span></div>' +
      renderFourSegmentBar(s.uncachedInputTokens, s.cachedInputTokens, s.reasoningTokens, s.textTokens, false) +
      '<div class="cx-legend-inline">' +
      '<span class="cx-row"><span class="cx-swatch" style="background:var(--seg-new)"></span>新输入 ' + esc(fmtTokens(s.uncachedInputTokens)) + '</span>' +
      '<span class="cx-row"><span class="cx-swatch" style="background:var(--seg-cache)"></span>缓存 ' + esc(fmtTokens(s.cachedInputTokens)) + '</span>' +
      '<span class="cx-row"><span class="cx-swatch" style="background:var(--seg-think)"></span>思考 ' + esc(fmtTokens(s.reasoningTokens)) + '</span>' +
      '<span class="cx-row"><span class="cx-swatch" style="background:var(--seg-text)"></span>正文 ' + esc(fmtTokens(s.textTokens)) + '</span>' +
      '</div>' +
      '</div>' +
      '<div class="cx-card">' +
      '<div class="cx-card-head">' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + (state.analyticsChartMode === 'trend' ? ' is-active' : '') + '" data-an-chart="trend">趋势曲线</button>' +
      '<button type="button" class="cx-seg-btn' + (state.analyticsChartMode === 'heatmap' ? ' is-active' : '') + '" data-an-chart="heatmap">日历热力图</button>' +
      '</div>' +
      (state.analyticsChartMode === 'trend'
        ? '<div class="cx-seg-bar">' +
          '<button type="button" class="cx-seg-btn' + (state.analyticsMetric === 'totalTokens' ? ' is-active' : '') + '" data-chart-metric="totalTokens">总Token</button>' +
          '<button type="button" class="cx-seg-btn' + (state.analyticsMetric === 'outputTokens' ? ' is-active' : '') + '" data-chart-metric="outputTokens">输出</button>' +
          '<button type="button" class="cx-seg-btn' + (state.analyticsMetric === 'costUsd' ? ' is-active' : '') + '" data-chart-metric="costUsd">费用</button>' +
          '</div>'
        : '') +
      '</div>' +
      (state.analyticsChartMode === 'heatmap'
        ? buildHeatmapHtml(an.heatmap, settings)
        : buildTrendSvg(an.trend, state.analyticsMetric, settings)) +
      '</div>' +
      '<div class="cx-card">' +
      '<div class="cx-card-head">' +
      '<span class="cx-card-title">三合一用量排行</span>' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + (state.rankMode === 'models' ? ' is-active' : '') + '" data-rank-mode="models">模型</button>' +
      '<button type="button" class="cx-seg-btn' + (state.rankMode === 'projects' ? ' is-active' : '') + '" data-rank-mode="projects">工作区</button>' +
      '<button type="button" class="cx-seg-btn' + (state.rankMode === 'sessions' ? ' is-active' : '') + '" data-rank-mode="sessions">会话</button>' +
      '</div>' +
      '</div>' +
      '<div class="cx-rank-list">' + rankHtml + '</div>' +
      '</div>' +
      sourcesHtml +
      '<div class="cx-card">' +
      '<div class="cx-card-head"><span class="cx-card-title">按月细分 (近 12 个月)</span><span class="cx-card-sub">四段堆叠 Token</span></div>' +
      buildMonthlyStackedSvg(an.monthly, settings) +
      '</div>'
    );
  }

  // ==================== View 3: Steps Detail & Session Summary ====================
  function buildSessionStepsLineSvg(series, metric) {
    const valid = (series || []).filter((p) => (metric === 'ttft' ? p.ttftSec != null : p.tps != null && p.tps > 0));
    if (valid.length < 2) return '<div class="cx-empty" style="padding:12px">有效测速步骤不足 2 步</div>';
    const W = 480, H = 112, padL = 8, padR = 8, padT = 14, padB = 20;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const vals = valid.map((p) => (metric === 'ttft' ? p.ttftSec : p.tps));
    const maxV = Math.max(1, ...vals);
    const avgV = vals.reduce((a, b) => a + b, 0) / vals.length;

    const pts = valid.map((p, i) => ({
      x: padL + (i / (valid.length - 1)) * plotW,
      y: padT + plotH - (vals[i] / maxV) * plotH,
      v: vals[i],
      p,
    }));

    const d = pts.map((pt, i) => (i === 0 ? 'M ' : 'L ') + pt.x.toFixed(1) + ' ' + pt.y.toFixed(1)).join(' ');
    const avgY = (padT + plotH - (avgV / maxV) * plotH).toFixed(1);
    const stroke = metric === 'ttft' ? 'var(--metric-warn)' : 'var(--metric-ok)';
    const unit = metric === 'ttft' ? 's' : ' t/s';

    const dots = pts.map((pt) => (
      '<circle cx="' + pt.x.toFixed(1) + '" cy="' + pt.y.toFixed(1) + '" r="2.2" fill="' + stroke + '"><title>#' + pt.p.index + ' (' + esc(pt.p.model) + '): ' + pt.v + unit + '</title></circle>'
    )).join('');

    return (
      '<svg class="cx-chart-svg" style="height:112px" viewBox="0 0 ' + W + ' ' + H + '">' +
      '<line x1="' + padL + '" y1="' + avgY + '" x2="' + (W - padR) + '" y2="' + avgY + '" stroke="' + stroke + '" stroke-dasharray="3 3" stroke-opacity="0.45" />' +
      '<text x="' + (W - padR) + '" y="' + (Number(avgY) - 3) + '" text-anchor="end" fill="var(--text-muted)" font-size="9.5">均值 ' + avgV.toFixed(1) + unit + '</text>' +
      '<path d="' + d + '" fill="none" stroke="' + stroke + '" stroke-width="1.8" />' +
      dots +
      '<text x="' + padL + '" y="' + (H - 4) + '" fill="var(--text-muted)" font-size="9.5">#' + valid[0].index + '</text>' +
      '<text x="' + (W - padR) + '" y="' + (H - 4) + '" text-anchor="end" fill="var(--text-muted)" font-size="9.5">#' + valid[valid.length - 1].index + '</text>' +
      '</svg>'
    );
  }

  function renderStepsView(telemetry) {
    const stepsData = telemetry && telemetry.steps;
    const settings = (telemetry && telemetry.settings) || {};
    if (!stepsData) return '<div class="cx-empty">暂无调用明细</div>';

    const subHeader =
      '<div class="cx-row-between">' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + (state.stepsSubView === 'steps' ? ' is-active' : '') + '" data-steps-view="steps">按步查看 (' + stepsData.totalStepCount + ')</button>' +
      '<button type="button" class="cx-seg-btn' + (state.stepsSubView === 'models' ? ' is-active' : '') + '" data-steps-view="models">按模型汇总 (' + stepsData.byModel.length + ')</button>' +
      '</div>' +
      '<input type="search" class="cx-input" style="width:165px" placeholder="搜索模型 / 轮次提示词…" value="' + esc(state.stepsSearch) + '" data-steps-search />' +
      '</div>';

    if (state.stepsSubView === 'models') {
      const modelCards = (stepsData.byModel || []).map((m) => (
        '<div class="cx-rank-item">' +
        '<div class="cx-rank-top"><b>' + esc(m.modelLabel) + '</b><span style="font-family:var(--font-mono);font-size:11.5px">' + m.steps + ' 步 · ' + esc(fmtCost(m.costUsd, settings)) + '</span></div>' +
        renderFourSegmentBar(m.uncachedInputTokens, m.cachedInputTokens, m.reasoningTokens, m.textTokens, true) +
        '<div class="cx-rank-meta">' +
        '<span>均速 <b class="' + tpsToneClass(m.avgTps, settings.colorizeTps) + '">' + esc(fmtTps(m.avgTps)) + '</b> · 均首字 ' + esc(fmtSec(m.avgTtftMs)) + ' · 缓存 ' + esc(fmtPct(m.cacheHitRate, 1)) + '</span>' +
        '<span>输出 ' + esc(fmtTokens(m.outputTokens)) + ' (思 ' + esc(fmtTokens(m.reasoningTokens)) + ')</span>' +
        '</div>' +
        '</div>'
      )).join('');

      return (
        subHeader +
        '<div class="cx-card">' +
        '<div class="cx-card-head">' +
        '<span class="cx-card-title">会话步级性能趋势</span>' +
        '<div class="cx-seg-bar">' +
        '<button type="button" class="cx-seg-btn' + (state.sessionChartMetric === 'tps' ? ' is-active' : '') + '" data-sess-chart="tps">速率 (t/s)</button>' +
        '<button type="button" class="cx-seg-btn' + (state.sessionChartMetric === 'ttft' ? ' is-active' : '') + '" data-sess-chart="ttft">首字 (s)</button>' +
        '</div>' +
        '</div>' +
        buildSessionStepsLineSvg(stepsData.trendSeries, state.sessionChartMetric) +
        '</div>' +
        '<div class="cx-card">' +
        '<div class="cx-card-head"><span class="cx-card-title">模型汇总明细</span></div>' +
        '<div class="cx-rank-list">' + (modelCards || '<div class="cx-empty">无数据</div>') + '</div>' +
        '</div>'
      );
    }

    const qCounts = stepsData.quickFilterCounts || {};
    const filters = [
      { id: 'all', label: '全部', cnt: qCounts.all ?? stepsData.totalStepCount },
      { id: 'slowTtft', label: '慢首字 >5s', cnt: qCounts.slowTtft || 0 },
      { id: 'lowCache', label: '低缓存 <50%', cnt: qCounts.lowCache || 0 },
      { id: 'highOut', label: '高输出 >2K', cnt: qCounts.highOut || 0 },
      { id: 'reasoning', label: '含思考', cnt: qCounts.reasoning || 0 },
      { id: 'compaction', label: '压缩步', cnt: qCounts.compaction || 0 },
      { id: 'subagent', label: '子代理', cnt: qCounts.subagent || 0 },
    ];
    const filterHtml = '<div class="cx-chip-row">' + filters.map((f) => (
      '<button type="button" class="cx-chip' + (state.stepsFilter === f.id ? ' is-active' : '') + '" data-steps-filter="' + f.id + '">' +
      f.label + (f.cnt > 0 ? ' <span class="cx-chip-cnt">' + f.cnt + '</span>' : '') + '</button>'
    )).join('') + '</div>';

    const q = state.stepsSearch.trim().toLowerCase();
    let list = (stepsData.items || []).filter((s) => {
      if (state.stepsFilter === 'slowTtft' && !(s.ttftMs != null && s.ttftMs > 5000)) return false;
      if (state.stepsFilter === 'lowCache' && !(s.inputTokens > 0 && s.cacheHitRate < 0.5)) return false;
      if (state.stepsFilter === 'highOut' && !(s.outputTokens > 2000)) return false;
      if (state.stepsFilter === 'reasoning' && !(s.reasoningTokens > 0)) return false;
      if (state.stepsFilter === 'compaction' && !s.isCompaction) return false;
      if (state.stepsFilter === 'subagent' && !s.isSubagent) return false;
      if (q) {
        const hay = (String(s.modelLabel || '') + ' ' + String(s.model || '') + ' ' + String(s.agentLabel || '') + ' ' + String(s.turnPrompt || '')).toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const sortKey = state.stepsSortKey;
    const dir = state.stepsSortDir === 'asc' ? 1 : -1;
    list = [...list].sort((a, b) => ((Number(a[sortKey] ?? -1) - Number(b[sortKey] ?? -1)) * dir));

    const sortArrow = (k) => (state.stepsSortKey === k ? (state.stepsSortDir === 'asc' ? ' ↑' : ' ↓') : '');
    const tokHead = tokenFormatHeader(settings.tokenFormat);

    const rowsHtml = list.slice(0, 150).map((s) => {
      const tokText = formatStepTokenCombo(s, settings.tokenFormat);
      const turnInfo = s.turnPrompt ? '轮次 #' + (s.turnGroupIndex || 1) + ' 提问：' + s.turnPrompt + '&#10;' : '';
      const tip = turnInfo +
        '步骤 #' + s.displayIndex + ' (' + fmtTimeHms(s.timestampMs) + ')&#10;' +
        '模型: ' + (s.modelLabel || s.model) + '&#10;' +
        '输入: ' + fmtTokens(s.inputTokens) + ' (缓存 ' + fmtTokens(s.cachedInputTokens) + ', ' + fmtPct(s.cacheHitRate, 1) + ')&#10;' +
        '输出: ' + fmtTokens(s.outputTokens) + ' (思考 ' + fmtTokens(s.reasoningTokens) + ' + 正文 ' + fmtTokens(s.textTokens) + ')&#10;' +
        '首字: ' + fmtDuration(s.ttftMs) + ' · 生成: ' + fmtDuration(s.genDurationMs) + ' · 总耗时: ' + fmtDuration(s.totalDurationMs);

      const classes = [];
      if (s.isCompaction) classes.push('is-compaction');
      if (s.isSubagent) classes.push('is-subagent');
      else if (settings.showTurnRail !== false && s.turnGroupIndex) {
        classes.push(s.turnGroupIndex % 2 === 1 ? 'is-turn-a' : 'is-turn-b');
      }

      return (
        '<tr class="' + classes.join(' ') + '" title="' + esc(tip).replace(/&amp;#10;/g, '&#10;') + '">' +
        '<td class="num">#' + s.displayIndex + (s.isCompaction ? ' ·压' : '') + '</td>' +
        '<td>' + esc(fmtTimeHms(s.timestampMs)) + '</td>' +
        '<td style="max-width:120px;overflow:hidden;text-overflow:ellipsis">' + esc(s.modelLabel || s.model) + (s.isSubagent ? ' <span class="cx-badge">' + esc(s.agentLabel) + '</span>' : '') + '</td>' +
        '<td class="num ' + tpsToneClass(s.tps, settings.colorizeTps) + '">' + esc(fmtTps(s.tps)) + '</td>' +
        '<td class="num"' + (s.ttftMs != null && s.ttftMs >= 8000 ? ' style="color:var(--metric-warn)"' : '') + '>' + esc(fmtSec(s.ttftMs)) + '</td>' +
        '<td class="num">' + esc(fmtPct(s.cacheHitRate, 0)) + '</td>' +
        '<td class="num">' + esc(tokText) + '</td>' +
        '<td class="num">' + esc(fmtCost(s.costUsd, settings)) + '</td>' +
        '</tr>'
      );
    }).join('');

    return (
      subHeader +
      filterHtml +
      '<div class="cx-table-wrap"><table class="cx-table">' +
      '<thead><tr>' +
      '<th class="num" data-sort="displayIndex">步骤' + sortArrow('displayIndex') + '</th>' +
      '<th data-sort="timestampMs">时间' + sortArrow('timestampMs') + '</th>' +
      '<th>模型</th>' +
      '<th class="num" data-sort="tps">速率' + sortArrow('tps') + '</th>' +
      '<th class="num" data-sort="ttftMs">首字' + sortArrow('ttftMs') + '</th>' +
      '<th class="num" data-sort="cacheHitRate">缓存' + sortArrow('cacheHitRate') + '</th>' +
      '<th class="num" data-sort="outputTokens">' + esc(tokHead) + sortArrow('outputTokens') + '</th>' +
      '<th class="num" data-sort="costUsd">费用' + sortArrow('costUsd') + '</th>' +
      '</tr></thead>' +
      '<tbody>' + (rowsHtml || '<tr><td colspan="8" class="cx-empty">没有符合筛选条件的调用步骤</td></tr>') + '</tbody>' +
      '</table></div>'
    );
  }

  // ==================== View 4: Settings ====================
  function renderSettingsView(telemetry) {
    const s = (telemetry && telemetry.settings) || {};
    const bridge = (telemetry && telemetry.bridgeStatus) || {};
    const activeSlots = Array.isArray(s.capsuleSlots) ? s.capsuleSlots : ['tps', 'ttft', 'context'];
    const activeMetrics = Array.isArray(s.overviewMetrics) ? s.overviewMetrics : ['tps', 'ttft', 'avgTps', 'stepCost'];

    const accentHtml = ACCENTS.map((a) => (
      '<button type="button" class="cx-accent-dot' + (s.accentTheme === a.id ? ' is-active' : '') + '" style="background:' + a.bg + '" title="' + a.label + '" data-set-accent="' + a.id + '"></button>'
    )).join('');

    const slotRows = Object.keys(SLOT_META).map((id) => {
      const idx = activeSlots.indexOf(id);
      const checked = idx >= 0;
      return (
        '<div class="cx-slot-item">' +
        '<label class="cx-row" style="cursor:pointer"><input type="checkbox" data-toggle-slot="' + id + '"' + (checked ? ' checked' : '') + ' />' +
        '<span>' + esc(SLOT_META[id].label) + '</span></label>' +
        (checked
          ? '<div class="cx-row">' +
            '<button type="button" class="cx-icon-btn" data-move-slot="' + id + ':-1" title="前移"' + (idx === 0 ? ' disabled' : '') + '>↑</button>' +
            '<button type="button" class="cx-icon-btn" data-move-slot="' + id + ':1" title="后移"' + (idx === activeSlots.length - 1 ? ' disabled' : '') + '>↓</button>' +
            '</div>'
          : '<span class="cx-card-sub">未显示</span>') +
        '</div>'
      );
    }).join('');

    const metricChips = Object.keys(METRIC_META).map((id) => (
      '<button type="button" class="cx-chip' + (activeMetrics.includes(id) ? ' is-active' : '') + '" data-toggle-metric="' + id + '">' + esc(METRIC_META[id].label) + '</button>'
    )).join('');

    return (
      '<div class="cx-card">' +
      '<div class="cx-card-head"><span class="cx-card-title">胶囊挂载与界面风格</span><span class="cx-badge ' + (bridge.connected ? 'is-ok' : '') + '">' + (bridge.connected ? 'CDP 已连接 :' + bridge.port : '独立模式') + '</span></div>' +
      '<div class="cx-setting-row">' +
      '<div class="cx-setting-label"><span class="cx-setting-title">界面风格</span><span class="cx-setting-desc">现代无边框卡片（类 Antigravity）或经典 1px 微边框</span></div>' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + (s.modernUi !== false ? ' is-active' : '') + '" data-set-modern="1">现代无边框</button>' +
      '<button type="button" class="cx-seg-btn' + (s.modernUi === false ? ' is-active' : '') + '" data-set-modern="0">经典线框</button>' +
      '</div>' +
      '</div>' +
      '<div class="cx-setting-row">' +
      '<div class="cx-setting-label"><span class="cx-setting-title">挂载方式</span><span class="cx-setting-desc">嵌入 Codex 顶栏右侧或自由拖动悬浮</span></div>' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + (s.mountMode === 'topbar' ? ' is-active' : '') + '" data-set-mount="topbar">顶栏嵌入</button>' +
      '<button type="button" class="cx-seg-btn' + (s.mountMode === 'floating' ? ' is-active' : '') + '" data-set-mount="floating">悬浮胶囊</button>' +
      '</div>' +
      '</div>' +
      '<div class="cx-setting-row">' +
      '<div class="cx-setting-label"><span class="cx-setting-title">浮窗宽度 (' + (s.popoverWidthMode === 'auto' ? '自动加宽' : (s.popoverWidth || 560) + 'px') + ')</span><span class="cx-setting-desc">宽表格下自动加宽，或拖动固定宽度</span></div>' +
      '<div class="cx-row">' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + (s.popoverWidthMode !== 'fixed' ? ' is-active' : '') + '" data-set-wmode="auto">自动</button>' +
      '<button type="button" class="cx-seg-btn' + (s.popoverWidthMode === 'fixed' ? ' is-active' : '') + '" data-set-wmode="fixed">固定</button>' +
      '</div>' +
      (s.popoverWidthMode === 'fixed'
        ? '<input type="range" min="440" max="920" step="20" value="' + (s.popoverWidth || 560) + '" data-set-pwidth style="width:90px" />'
        : '') +
      '</div>' +
      '</div>' +
      '<div class="cx-setting-row">' +
      '<div class="cx-setting-label"><span class="cx-setting-title">外观主题</span><span class="cx-setting-desc">自动同步 Codex 浅色 / 深色模式</span></div>' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + (s.themeMode === 'auto' ? ' is-active' : '') + '" data-set-theme="auto">跟随宿主</button>' +
      '<button type="button" class="cx-seg-btn' + (s.themeMode === 'light' ? ' is-active' : '') + '" data-set-theme="light">浅色</button>' +
      '<button type="button" class="cx-seg-btn' + (s.themeMode === 'dark' ? ' is-active' : '') + '" data-set-theme="dark">深色</button>' +
      '</div>' +
      '</div>' +
      '<div class="cx-setting-row"><div class="cx-setting-label"><span class="cx-setting-title">主题强调色</span></div><div class="cx-accent-dots">' + accentHtml + '</div></div>' +
      '<div class="cx-setting-row"><div class="cx-setting-label"><span class="cx-setting-title">字号缩放</span></div><div class="cx-seg-bar">' +
      ['sm', 'md', 'lg', 'xl'].map((fs) => '<button type="button" class="cx-seg-btn' + (s.fontScale === fs ? ' is-active' : '') + '" data-set-font="' + fs + '">' + fs.toUpperCase() + '</button>').join('') +
      '</div></div>' +
      '</div>' +

      '<div class="cx-card">' +
      '<div class="cx-card-head"><span class="cx-card-title">显示口径与表格明细</span></div>' +
      '<div class="cx-setting-row">' +
      '<div class="cx-setting-label"><span class="cx-setting-title">显示「运行中」指示器</span></div>' +
      '<input type="checkbox" data-set-bool="showRunningBadge"' + (s.showRunningBadge !== false ? ' checked' : '') + ' />' +
      '</div>' +
      '<div class="cx-setting-row">' +
      '<div class="cx-setting-label"><span class="cx-setting-title">对话轮次分组导轨</span><span class="cx-setting-desc">调用明细左侧区分不同提问轮次</span></div>' +
      '<input type="checkbox" data-set-bool="showTurnRail"' + (s.showTurnRail !== false ? ' checked' : '') + ' />' +
      '</div>' +
      '<div class="cx-setting-row">' +
      '<div class="cx-setting-label"><span class="cx-setting-title">输出速度多色分级</span><span class="cx-setting-desc">&gt;55 蔚蓝 · 22-55 翡翠 · &lt;22 琥珀</span></div>' +
      '<input type="checkbox" data-set-bool="colorizeTps"' + (s.colorizeTps !== false ? ' checked' : '') + ' />' +
      '</div>' +
      '<div class="cx-setting-row">' +
      '<div class="cx-setting-label"><span class="cx-setting-title">货币与模型命名</span></div>' +
      '<div class="cx-row">' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + (s.currency === 'USD' ? ' is-active' : '') + '" data-set-currency="USD">$</button>' +
      '<button type="button" class="cx-seg-btn' + (s.currency === 'CNY' ? ' is-active' : '') + '" data-set-currency="CNY">¥</button>' +
      '</div>' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + (s.modelNaming === 'short' ? ' is-active' : '') + '" data-set-naming="short">精简</button>' +
      '<button type="button" class="cx-seg-btn' + (s.modelNaming === 'display' ? ' is-active' : '') + '" data-set-naming="display">显示名</button>' +
      '<button type="button" class="cx-seg-btn' + (s.modelNaming === 'raw' ? ' is-active' : '') + '" data-set-naming="raw">原始ID</button>' +
      '</div>' +
      '</div>' +
      '</div>' +
      '<div class="cx-setting-row">' +
      '<div class="cx-setting-label"><span class="cx-setting-title">Token 列组合格式</span></div>' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + (s.tokenFormat === 'context:think:text' ? ' is-active' : '') + '" data-set-tokfmt="context:think:text">上下文/思/文</button>' +
      '<button type="button" class="cx-seg-btn' + (s.tokenFormat === 'in:out:cache' ? ' is-active' : '') + '" data-set-tokfmt="in:out:cache">入/出/缓</button>' +
      '<button type="button" class="cx-seg-btn' + (s.tokenFormat === 'context:new:cache' ? ' is-active' : '') + '" data-set-tokfmt="context:new:cache">上下文/新/缓</button>' +
      '</div>' +
      '</div>' +
      '</div>' +

      '<div class="cx-card">' +
      '<div class="cx-card-head"><span class="cx-card-title">顶栏胶囊槽位编排 (1–5 项)</span><span class="cx-card-sub">实时生效</span></div>' +
      '<div class="cx-slot-editor">' + slotRows + '</div>' +
      '</div>' +

      '<div class="cx-card">' +
      '<div class="cx-card-head"><span class="cx-card-title">实时监控 KPI 卡片</span><span class="cx-card-sub">点击勾选</span></div>' +
      '<div class="cx-chip-row">' + metricChips + '</div>' +
      '</div>' +

      '<div class="cx-card">' +
      '<div class="cx-card-head"><span class="cx-card-title">报表导出与配置备份</span><span class="cx-card-sub">v' + esc(telemetry && telemetry.version || '1.3.0') + '</span></div>' +
      '<div class="cx-chip-row">' +
      '<button type="button" class="cx-btn" data-export="md">导出 Markdown</button>' +
      '<button type="button" class="cx-btn" data-export="csv">导出 Excel 明细 (.csv)</button>' +
      '<button type="button" class="cx-btn" data-export="json">导出设置 (.json)</button>' +
      '<label class="cx-btn" style="cursor:pointer">导入设置 (.json)<input type="file" accept=".json" data-import-json style="display:none" /></label>' +
      '<button type="button" class="cx-btn" data-reset-settings>恢复默认</button>' +
      '</div>' +
      '</div>'
    );
  }

  // ==================== Panel Shell ====================
  function buildPanelAppHtml(telemetry) {
    const conv = telemetry && telemetry.activeConversation;
    const recent = (telemetry && telemetry.recentSessions) || [];
    const selMode = telemetry && telemetry.selectionMode;
    const curSel = selMode === 'manual' ? telemetry.selectedSessionId : '';

    const optionsHtml =
      '<option value=""' + (!curSel ? ' selected' : '') + '>跟随当前窗口' + (conv ? ' (' + esc(conv.title.slice(0, 22)) + ')' : '') + '</option>' +
      recent.map((r) => (
        '<option value="' + esc(r.id) + '"' + (curSel === r.id ? ' selected' : '') + '>' +
        (r.isRunning ? '● ' : '') + esc(r.title.slice(0, 28)) + ' [' + esc(fmtTokens(r.totalTokens)) + ']' +
        '</option>'
      )).join('');

    let stageHtml = '';
    if (state.activeTab === 'overview') stageHtml = renderOverviewView(telemetry);
    else if (state.activeTab === 'analytics') stageHtml = renderAnalyticsView(telemetry);
    else if (state.activeTab === 'steps') stageHtml = renderStepsView(telemetry);
    else stageHtml = renderSettingsView(telemetry);

    return (
      '<div class="cx-app">' +
      '<div class="cx-top-header">' +
      '<div class="cx-brand-left">' +
      '<select class="cx-session-select" data-session-picker title="切换监控会话">' + optionsHtml + '</select>' +
      (conv && conv.modelLabel ? '<span class="cx-badge is-accent">' + esc(conv.modelLabel) + '</span>' : '') +
      '</div>' +
      '<div class="cx-row">' +
      '<button type="button" class="cx-icon-btn" data-act="refresh" title="强制刷新">↻</button>' +
      (isCdpMode ? '<button type="button" class="cx-icon-btn" data-act="close-panel" title="关闭 (Esc)">✕</button>' : '') +
      '</div>' +
      '</div>' +
      '<div class="cx-pill-nav-wrap">' +
      '<div class="cx-pill-nav">' +
      '<button type="button" class="cx-nav-btn' + (state.activeTab === 'overview' ? ' is-active' : '') + '" data-tab="overview">实时监控</button>' +
      '<button type="button" class="cx-nav-btn' + (state.activeTab === 'analytics' ? ' is-active' : '') + '" data-tab="analytics">用量统计</button>' +
      '<button type="button" class="cx-nav-btn' + (state.activeTab === 'steps' ? ' is-active' : '') + '" data-tab="steps">调用明细</button>' +
      '<button type="button" class="cx-nav-btn' + (state.activeTab === 'settings' ? ' is-active' : '') + '" data-tab="settings">偏好设置</button>' +
      '</div>' +
      '</div>' +
      '<div class="cx-stage" data-stage>' + stageHtml + '</div>' +
      '</div>'
    );
  }

  // ==================== Anchor Discovery & Positioning ====================
  function findCodexTopbarAnchor() {
    const actionBtn =
      document.querySelector('button[aria-label="聊天操作"]') ||
      document.querySelector('button[aria-label="Chat actions"]') ||
      document.querySelector('button[aria-label="More actions"]');
    if (actionBtn) {
      const container = actionBtn.parentElement;
      if (container && container.parentElement && /ms-auto|justify-end/.test(String(container.parentElement.className || ''))) {
        return { parent: container.parentElement, before: container };
      }
      if (container) return { parent: container, before: actionBtn };
    }
    const toolbarRight = document.querySelector('[class*="@container/app-shell-header-toolbar"] .ms-auto');
    if (toolbarRight) return { parent: toolbarRight, before: toolbarRight.firstElementChild || null };
    return null;
  }

  function syncCapsuleDock() {
    if (!isCdpMode || !capsuleHost) return;
    const settings = (state.telemetry && state.telemetry.settings) || {};
    const preferTopbar = settings.mountMode !== 'floating';

    if (preferTopbar) {
      const anchor = findCodexTopbarAnchor();
      if (anchor && anchor.parent) {
        capsuleHost.setAttribute('data-dock', 'topbar');
        capsuleHost.style.left = '';
        capsuleHost.style.top = '';
        capsuleHost.style.right = '';
        if (capsuleHost.parentNode !== anchor.parent || capsuleHost.nextSibling !== anchor.before) {
          anchor.parent.insertBefore(capsuleHost, anchor.before);
        }
        return;
      }
    }

    capsuleHost.setAttribute('data-dock', 'floating');
    if (capsuleHost.parentNode !== document.body) document.body.appendChild(capsuleHost);
    if (state.floatingPos) {
      capsuleHost.style.left = state.floatingPos.x + 'px';
      capsuleHost.style.top = state.floatingPos.y + 'px';
      capsuleHost.style.right = 'auto';
    }
  }

  function resolvePanelWidth(settings) {
    if (settings && settings.popoverWidthMode === 'fixed') {
      return Number(settings.popoverWidth) || 560;
    }
    // Auto-widen when Steps Detail table is open (mirrors Antigravity auto width)
    const base = state.activeTab === 'steps' ? 680 : 560;
    return Math.min(920, Math.max(460, Math.min(base, (window.innerWidth || 1000) - 36)));
  }

  function positionPopoverNearAnchor(anchorEl, popEl, widthPx) {
    const refEl = anchorEl || capsuleHost;
    if (!refEl || !popEl) return;
    const rect = refEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = Math.min(widthPx, vw - 24);
    let left = rect.right - w;
    if (left < 12) left = 12;
    if (left + w > vw - 12) left = vw - 12 - w;
    let top = rect.bottom + 8;
    if (top > vh - 180) top = Math.max(12, rect.top - 220);

    const nextW = Math.round(w) + 'px';
    const nextL = Math.round(left) + 'px';
    const nextT = Math.round(top) + 'px';
    if (popEl.style.width !== nextW) popEl.style.width = nextW;
    if (popEl.style.left !== nextL) popEl.style.left = nextL;
    if (popEl.style.top !== nextT) popEl.style.top = nextT;
  }

  // ==================== Event Delegation ====================
  function syncRatePopDom(rootEl) {
    const scope = rootEl || (isCdpMode ? portalShadow : webRoot);
    if (!scope) return;
    const pop = scope.querySelector('[data-rate-popover]');
    const btn = scope.querySelector('[data-act="toggle-rate-pop"]');
    if (pop) pop.classList.toggle('is-open', Boolean(state.ratePopOpen));
    if (btn) {
      btn.classList.toggle('is-open', Boolean(state.ratePopOpen));
      btn.setAttribute('aria-expanded', state.ratePopOpen ? 'true' : 'false');
    }
  }

  function bindInteractiveEvents(rootEl) {
    const cancelRatePopClose = () => {
      if (ratePopCloseTimer) {
        clearTimeout(ratePopCloseTimer);
        ratePopCloseTimer = null;
      }
    };

    const scheduleRatePopClose = () => {
      cancelRatePopClose();
      ratePopCloseTimer = setTimeout(() => {
        ratePopCloseTimer = null;
        if (!state.ratePopPinned && state.ratePopOpen) {
          state.ratePopOpen = false;
          syncRatePopDom(rootEl);
        }
      }, 150);
    };

    rootEl.addEventListener('pointerover', (e) => {
      const target = e.target && e.target.closest ? e.target : null;
      if (!target) return;
      if (target.closest('[data-act="toggle-rate-pop"]') || target.closest('[data-rate-popover]')) {
        cancelRatePopClose();
        if (!state.ratePopOpen) {
          state.ratePopOpen = true;
          syncRatePopDom(rootEl);
        }
      }
    });

    rootEl.addEventListener('pointerout', (e) => {
      if (e.target && !e.target.isConnected) return;
      const fromBtn = e.target && e.target.closest && e.target.closest('[data-act="toggle-rate-pop"]');
      const fromPop = e.target && e.target.closest && e.target.closest('[data-rate-popover]');
      if (!fromBtn && !fromPop) return;
      const toBtn = e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('[data-act="toggle-rate-pop"]');
      const toPop = e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('[data-rate-popover]');
      if (!toBtn && !toPop && !state.ratePopPinned) {
        scheduleRatePopClose();
      }
    });

    rootEl.addEventListener('click', async (e) => {
      const target = e.target && e.target.closest ? e.target : null;
      if (!target) return;

      // Close pinned `?` rate popover if user clicks outside it inside the panel
      if (state.ratePopOpen && !target.closest('[data-act="toggle-rate-pop"]') && !target.closest('[data-rate-popover]')) {
        cancelRatePopClose();
        state.ratePopOpen = false;
        state.ratePopPinned = false;
        syncRatePopDom(rootEl);
      }

      const actEl = target.closest('[data-act]');
      if (actEl) {
        const act = actEl.getAttribute('data-act');
        if (act === 'toggle-rate-pop') {
          e.stopPropagation();
          cancelRatePopClose();
          const next = !(state.ratePopOpen && state.ratePopPinned);
          state.ratePopOpen = next;
          state.ratePopPinned = next;
          syncRatePopDom(rootEl);
          return;
        }
        if (act === 'toggle-panel') {
          if (state.suppressNextClick) { state.suppressNextClick = false; return; }
          state.panelOpen = !state.panelOpen;
          state.hoverOpen = false;
          state.runningHoverOpen = false;
          state.runningPinned = false;
          if (!state.panelOpen) { state.ratePopOpen = false; state.ratePopPinned = false; }
          renderAll(true);
          return;
        }
        if (act === 'toggle-running') {
          state.runningPinned = !state.runningPinned;
          state.runningHoverOpen = false;
          state.hoverOpen = false;
          if (state.runningPinned) { state.panelOpen = false; state.ratePopOpen = false; state.ratePopPinned = false; }
          renderAll(true);
          return;
        }
        if (act === 'close-panel') {
          state.panelOpen = false;
          state.runningPinned = false;
          state.ratePopOpen = false;
          state.ratePopPinned = false;
          renderPortal();
          renderCapsule(true);
          return;
        }
        if (act === 'refresh') {
          try {
            const snap = await callAction('refresh');
            if (snap) pushTelemetry(snap);
            showToast('已刷新最新数据');
          } catch {}
          return;
        }
      }

      const tabEl = target.closest('[data-tab]');
      if (tabEl) {
        state.activeTab = tabEl.getAttribute('data-tab');
        state.ratePopOpen = false;
        state.ratePopPinned = false;
        renderPanelContent(true);
        if (isCdpMode && state.panelOpen) renderPortal();
        return;
      }

      const ctxAg = target.closest('[data-ctx-agent]');
      if (ctxAg) { state.ctxAgentId = ctxAg.getAttribute('data-ctx-agent'); renderPanelContent(true); return; }

      const rangeEl = target.closest('[data-range]');
      if (rangeEl) {
        try {
          const snap = await callAction('setAnalyticsRange', { range: rangeEl.getAttribute('data-range') });
          if (snap) pushTelemetry(snap);
        } catch {}
        return;
      }

      const anChart = target.closest('[data-an-chart]');
      if (anChart) { state.analyticsChartMode = anChart.getAttribute('data-an-chart'); renderPanelContent(true); return; }

      const cmEl = target.closest('[data-chart-metric]');
      if (cmEl) { state.analyticsMetric = cmEl.getAttribute('data-chart-metric'); renderPanelContent(true); return; }

      const rmEl = target.closest('[data-rank-mode]');
      if (rmEl) { state.rankMode = rmEl.getAttribute('data-rank-mode'); renderPanelContent(true); return; }

      const scEl = target.closest('[data-sess-chart]');
      if (scEl) { state.sessionChartMetric = scEl.getAttribute('data-sess-chart'); renderPanelContent(true); return; }

      const svEl = target.closest('[data-steps-view]');
      if (svEl) { state.stepsSubView = svEl.getAttribute('data-steps-view'); renderPanelContent(true); return; }

      const sfEl = target.closest('[data-steps-filter]');
      if (sfEl) { state.stepsFilter = sfEl.getAttribute('data-steps-filter'); renderPanelContent(true); return; }

      const sortEl = target.closest('[data-sort]');
      if (sortEl) {
        const key = sortEl.getAttribute('data-sort');
        if (state.stepsSortKey === key) state.stepsSortDir = state.stepsSortDir === 'desc' ? 'asc' : 'desc';
        else { state.stepsSortKey = key; state.stepsSortDir = 'desc'; }
        renderPanelContent(true);
        return;
      }

      const selSess = target.closest('[data-select-session]');
      if (selSess) {
        state.runningPinned = false;
        state.runningHoverOpen = false;
        state.panelOpen = true;
        state.activeTab = 'overview';
        try {
          const snap = await callAction('selectSession', { sessionId: selSess.getAttribute('data-select-session') });
          if (snap) pushTelemetry(snap);
        } catch {}
        return;
      }

      if (target.closest('[data-copy-md]')) {
        try {
          const res = await callAction('exportReport', { format: 'md' });
          if (res && res.content) {
            const ok = await copyText(res.content);
            showToast(ok ? '已复制 Markdown 摘要报告' : '复制失败，请使用设置中导出');
          }
        } catch {}
        return;
      }

      // Settings patches
      const patch = {};
      let hasPatch = false;
      const modBtn = target.closest('[data-set-modern]');
      if (modBtn) { patch.modernUi = modBtn.getAttribute('data-set-modern') === '1'; hasPatch = true; }
      const mountBtn = target.closest('[data-set-mount]');
      if (mountBtn) { patch.mountMode = mountBtn.getAttribute('data-set-mount'); hasPatch = true; }
      const wmBtn = target.closest('[data-set-wmode]');
      if (wmBtn) { patch.popoverWidthMode = wmBtn.getAttribute('data-set-wmode'); hasPatch = true; }
      const themeBtn = target.closest('[data-set-theme]');
      if (themeBtn) { patch.themeMode = themeBtn.getAttribute('data-set-theme'); hasPatch = true; }
      const accBtn = target.closest('[data-set-accent]');
      if (accBtn) { patch.accentTheme = accBtn.getAttribute('data-set-accent'); hasPatch = true; }
      const fontBtn = target.closest('[data-set-font]');
      if (fontBtn) { patch.fontScale = fontBtn.getAttribute('data-set-font'); hasPatch = true; }
      const curBtn = target.closest('[data-set-currency]');
      if (curBtn) { patch.currency = curBtn.getAttribute('data-set-currency'); hasPatch = true; }
      const qmBtn = target.closest('[data-set-qmode]');
      if (qmBtn) { patch.quotaDisplayMode = qmBtn.getAttribute('data-set-qmode'); hasPatch = true; }
      const nmBtn = target.closest('[data-set-naming]');
      if (nmBtn) { patch.modelNaming = nmBtn.getAttribute('data-set-naming'); hasPatch = true; }
      const tfBtn = target.closest('[data-set-tokfmt]');
      if (tfBtn) { patch.tokenFormat = tfBtn.getAttribute('data-set-tokfmt'); hasPatch = true; }

      const moveSlot = target.closest('[data-move-slot]');
      if (moveSlot && state.telemetry) {
        const [id, deltaStr] = moveSlot.getAttribute('data-move-slot').split(':');
        const cur = [...(state.telemetry.settings.capsuleSlots || ['tps', 'ttft', 'context'])];
        const i = cur.indexOf(id), j = i + Number(deltaStr);
        if (i >= 0 && j >= 0 && j < cur.length) {
          const tmp = cur[i]; cur[i] = cur[j]; cur[j] = tmp;
          patch.capsuleSlots = cur;
          hasPatch = true;
        }
      }

      const toggleMetric = target.closest('[data-toggle-metric]');
      if (toggleMetric && state.telemetry) {
        const id = toggleMetric.getAttribute('data-toggle-metric');
        const cur = [...(state.telemetry.settings.overviewMetrics || [])];
        const i = cur.indexOf(id);
        if (i >= 0) { if (cur.length > 1) cur.splice(i, 1); } else cur.push(id);
        patch.overviewMetrics = cur;
        hasPatch = true;
      }

      if (hasPatch) {
        try {
          const snap = await callAction('updateSettings', patch);
          if (snap) pushTelemetry(snap);
        } catch {}
        return;
      }

      const expBtn = target.closest('[data-export]');
      if (expBtn) {
        try {
          const res = await callAction('exportReport', { format: expBtn.getAttribute('data-export') });
          if (res && res.content) {
            downloadFile(res.filename, res.mimeType, res.content);
            showToast('已导出 ' + res.filename);
          }
        } catch {}
        return;
      }

      if (target.closest('[data-reset-settings]')) {
        try {
          const snap = await callAction('resetSettings');
          if (snap) pushTelemetry(snap);
          showToast('已恢复默认设置');
        } catch {}
      }
    });

    rootEl.addEventListener('change', async (e) => {
      const el = e.target;
      if (!el) return;
      if (el.matches('[data-session-picker]')) {
        try {
          const snap = await callAction('selectSession', { sessionId: el.value });
          if (snap) pushTelemetry(snap);
        } catch {}
        return;
      }
      if (el.matches('[data-set-bool]')) {
        const key = el.getAttribute('data-set-bool');
        try {
          const snap = await callAction('updateSettings', { [key]: Boolean(el.checked) });
          if (snap) pushTelemetry(snap);
        } catch {}
        return;
      }
      if (el.matches('[data-set-pwidth]')) {
        try {
          const snap = await callAction('updateSettings', { popoverWidth: Number(el.value) });
          if (snap) pushTelemetry(snap);
        } catch {}
        return;
      }
      if (el.matches('[data-import-json]')) {
        const file = el.files && el.files[0];
        if (!file) return;
        try {
          const parsed = JSON.parse(await file.text());
          const snap = await callAction('importSettings', { settings: parsed });
          if (snap) pushTelemetry(snap);
          showToast('已导入设置配置');
        } catch {
          showToast('配置文件格式无效');
        }
        el.value = '';
        return;
      }
      if (el.matches('[data-toggle-slot]') && state.telemetry) {
        const id = el.getAttribute('data-toggle-slot');
        const cur = [...(state.telemetry.settings.capsuleSlots || ['tps', 'ttft', 'context'])];
        if (el.checked) {
          if (!cur.includes(id)) {
            if (cur.length >= 5) { el.checked = false; showToast('胶囊最多显示 5 个槽位'); return; }
            cur.push(id);
          }
        } else {
          const idx = cur.indexOf(id);
          if (idx >= 0) {
            if (cur.length <= 1) { el.checked = true; showToast('至少保留 1 个槽位'); return; }
            cur.splice(idx, 1);
          }
        }
        try {
          const snap = await callAction('updateSettings', { capsuleSlots: cur });
          if (snap) pushTelemetry(snap);
        } catch {}
      }
    });

    rootEl.addEventListener('input', (e) => {
      const el = e.target;
      if (el && el.matches('[data-steps-search]')) {
        state.stepsSearch = el.value;
        renderPanelContent(true, true);
      }
    });

    rootEl.addEventListener('mouseover', (e) => {
      const rect = e.target && e.target.closest ? e.target.closest('[data-chart-idx]') : null;
      if (rect) {
        const idx = Number(rect.getAttribute('data-chart-idx'));
        if (idx !== state.hoverChartIdx) {
          state.hoverChartIdx = idx;
          renderPanelContent(true);
        }
      }
    });
  }

  // ==================== Rendering Controllers ====================
  function renderToast() {
    const container = isCdpMode ? portalShadow : webRoot;
    if (!container) return;
    let el = container.querySelector('.cx-toast');
    if (!state.toastMsg) { if (el) el.remove(); return; }
    if (!el) {
      el = document.createElement('div');
      el.className = 'cx-toast';
      container.appendChild(el);
    }
    el.textContent = state.toastMsg;
  }

  function syncCapsuleOpenClasses() {
    if (!isCdpMode || !capsuleShadow) return;
    const runBtn = capsuleShadow.querySelector('.cx-running-btn');
    const pillBtn = capsuleShadow.querySelector('.cx-pill-btn');
    if (runBtn) runBtn.classList.toggle('is-open', Boolean(state.runningPinned || state.runningHoverOpen));
    if (pillBtn) pillBtn.classList.toggle('is-open', Boolean(state.panelOpen));
  }

  function renderCapsule(force) {
    if (!isCdpMode || !capsuleShadow || state.dragging) return;
    const settings = (state.telemetry && state.telemetry.settings) || {};
    applyThemeAttrs(capsuleHost, settings);
    syncCapsuleDock();
    const isFloating = capsuleHost.getAttribute('data-dock') === 'floating';
    const layoutMode = computeCapsuleLayoutMode();
    const nextHtml = buildCapsuleInnerHtml(state.telemetry, { draggable: isFloating, layoutMode });
    if (force || nextHtml !== state.lastCapsuleHtml) {
      state.lastCapsuleHtml = nextHtml;
      const mount = capsuleShadow.querySelector('.cx-capsule-slot');
      if (mount) mount.innerHTML = nextHtml;
    }
    syncCapsuleOpenClasses();
  }

  function renderPanelContent(forceRender, preserveInputFocus) {
    const root = isCdpMode ? portalShadow : webRoot;
    if (!root) return;
    if (!forceRender) {
      const activeEl = root.activeElement;
      if (activeEl && (activeEl.tagName === 'SELECT' || activeEl.tagName === 'INPUT')) return;
    }

    const stage = root.querySelector('[data-stage]');
    const prevScroll = stage ? stage.scrollTop : 0;

    if (isCdpMode) {
      const pop = portalShadow.querySelector('.cx-panel-popover');
      if (!pop) return;
      if (preserveInputFocus && state.activeTab === 'steps') {
        const tableWrap = pop.querySelector('.cx-table-wrap');
        if (tableWrap) {
          const temp = document.createElement('div');
          temp.innerHTML = renderStepsView(state.telemetry);
          const nextWrap = temp.querySelector('.cx-table-wrap');
          if (nextWrap) tableWrap.replaceWith(nextWrap);
          return;
        }
      }
      pop.innerHTML = buildPanelAppHtml(state.telemetry);
      const nextStage = pop.querySelector('[data-stage]');
      if (nextStage) nextStage.scrollTop = prevScroll;
    } else if (webRoot) {
      const frame = webRoot.querySelector('.cx-web-frame');
      const webCap = webRoot.querySelector('.cx-web-capsule-preview');
      if (webCap) webCap.innerHTML = buildCapsuleInnerHtml(state.telemetry, { draggable: false, layoutMode: 'wide' });
      if (!frame) return;
      if (preserveInputFocus && state.activeTab === 'steps') {
        const tableWrap = frame.querySelector('.cx-table-wrap');
        if (tableWrap) {
          const temp = document.createElement('div');
          temp.innerHTML = renderStepsView(state.telemetry);
          const nextWrap = temp.querySelector('.cx-table-wrap');
          if (nextWrap) tableWrap.replaceWith(nextWrap);
          return;
        }
      }
      frame.innerHTML = buildPanelAppHtml(state.telemetry);
      const nextStage = frame.querySelector('[data-stage]');
      if (nextStage) nextStage.scrollTop = prevScroll;
    }
  }

  function renderPortal() {
    if (!isCdpMode || !portalShadow) return;
    const settings = (state.telemetry && state.telemetry.settings) || {};
    applyThemeAttrs(portalHost, settings);
    const layer = portalShadow.querySelector('.cx-portal-layer');
    if (!layer) return;

    const showRunning = !state.panelOpen && (state.runningPinned || state.runningHoverOpen);
    const showHover = !state.panelOpen && !showRunning && state.hoverOpen;
    const nextMode = state.panelOpen ? 'panel' : showRunning ? 'running' : showHover ? 'hover' : '';

    if (!nextMode) {
      if (state.lastPortalMode !== '') {
        state.lastPortalMode = '';
        state.lastPortalInnerHtml = '';
        layer.innerHTML = '';
      }
      return;
    }

    if (nextMode === 'panel') {
      let pop = state.lastPortalMode === 'panel' ? layer.querySelector('.cx-panel-popover') : null;
      if (!pop) {
        layer.innerHTML = '<div class="cx-popover cx-panel-popover"></div>';
        pop = layer.querySelector('.cx-panel-popover');
        state.lastPortalMode = 'panel';
        state.lastPortalInnerHtml = '';
        pop.innerHTML = buildPanelAppHtml(state.telemetry);
      } else {
        renderPanelContent(false);
      }
      positionPopoverNearAnchor(capsuleHost, pop, resolvePanelWidth(settings));
      return;
    }

    // Reuse existing popover container in-place (ZERO DOM destroy/recreate -> ZERO animation flicker!)
    if (nextMode === 'running') {
      const innerHtml = buildRunningCardHtml(state.telemetry);
      let pop = state.lastPortalMode === 'running' ? layer.querySelector('.cx-running-pop') : null;
      if (!pop) {
        layer.innerHTML = '<div class="cx-popover cx-running-pop"></div>';
        pop = layer.querySelector('.cx-running-pop');
        state.lastPortalMode = 'running';
        state.lastPortalInnerHtml = '';
      }
      if (innerHtml !== state.lastPortalInnerHtml) {
        state.lastPortalInnerHtml = innerHtml;
        pop.innerHTML = innerHtml;
      }
      const runBtn = capsuleShadow && capsuleShadow.querySelector('.cx-running-btn');
      positionPopoverNearAnchor(runBtn || capsuleHost, pop, 320);
      return;
    }

    if (nextMode === 'hover') {
      const innerHtml = buildHoverCardHtml(state.telemetry);
      let pop = state.lastPortalMode === 'hover' ? layer.querySelector('.cx-hover-pop') : null;
      if (!pop) {
        layer.innerHTML = '<div class="cx-popover cx-hover-pop"></div>';
        pop = layer.querySelector('.cx-hover-pop');
        state.lastPortalMode = 'hover';
        state.lastPortalInnerHtml = '';
      }
      if (innerHtml !== state.lastPortalInnerHtml) {
        state.lastPortalInnerHtml = innerHtml;
        pop.innerHTML = innerHtml;
      }
      const pillBtn = capsuleShadow && capsuleShadow.querySelector('.cx-pill-btn');
      positionPopoverNearAnchor(pillBtn || capsuleHost, pop, 510);
    }
  }

  function renderAll(forceCapsule) {
    if (disposed) return;
    const settings = (state.telemetry && state.telemetry.settings) || {};
    if (isCdpMode) {
      renderCapsule(Boolean(forceCapsule));
      renderPortal();
    } else if (webRoot) {
      applyThemeAttrs(document.documentElement, settings);
      applyThemeAttrs(webRoot, settings);
      renderPanelContent(false);
    }
    renderToast();
  }

  function pushTelemetry(snapshot) {
    state.telemetry = snapshot;
    renderAll(false);
  }

  // ==================== Global Listeners ====================
  function onDocPointerDown(e) {
    if (!state.panelOpen && !state.runningPinned && !state.ratePopOpen) return;
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    if (isCdpMode && (path.includes(capsuleHost) || path.includes(portalHost))) return;
    if (!isCdpMode && webRoot) {
      const clickedInsideRatePop = path.some(
        (n) => n && n.matches && (n.matches('[data-rate-popover]') || n.matches('[data-act="toggle-rate-pop"]'))
      );
      if (!clickedInsideRatePop && state.ratePopOpen) {
        state.ratePopOpen = false;
        state.ratePopPinned = false;
        syncRatePopDom(webRoot);
      }
      return;
    }
    state.panelOpen = false;
    state.runningPinned = false;
    state.runningHoverOpen = false;
    state.ratePopOpen = false;
    state.ratePopPinned = false;
    renderPortal();
    renderCapsule(true);
  }

  function onDocKeyDown(e) {
    if (!state.panelOpen && !state.ratePopOpen && isCdpMode) return;
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    const t0 = path[0] || e.target;
    if (t0 && (t0.tagName === 'INPUT' || t0.tagName === 'TEXTAREA' || t0.tagName === 'SELECT')) return;
    if (e.key === 'Escape') {
      if (state.ratePopOpen) {
        state.ratePopOpen = false;
        state.ratePopPinned = false;
        syncRatePopDom();
        return;
      }
      if (isCdpMode) {
        state.panelOpen = false;
        state.runningPinned = false;
        state.runningHoverOpen = false;
        state.hoverOpen = false;
        renderPortal();
        renderCapsule(true);
      }
    } else if (e.key === '1') { state.activeTab = 'overview'; state.ratePopOpen = false; state.ratePopPinned = false; renderPanelContent(true); if (isCdpMode) renderPortal(); }
    else if (e.key === '2') { state.activeTab = 'analytics'; state.ratePopOpen = false; state.ratePopPinned = false; renderPanelContent(true); if (isCdpMode) renderPortal(); }
    else if (e.key === '3') { state.activeTab = 'steps'; state.ratePopOpen = false; state.ratePopPinned = false; renderPanelContent(true); if (isCdpMode) renderPortal(); }
    else if (e.key === '4') { state.activeTab = 'settings'; state.ratePopOpen = false; state.ratePopPinned = false; renderPanelContent(true); if (isCdpMode) renderPortal(); }
  }

  function onWindowResize() {
    renderCapsule(false);
    if (state.panelOpen || state.hoverOpen || state.runningPinned || state.runningHoverOpen) renderPortal();
  }

  // ==================== Mount: CDP Overlay ====================
  function mountCdpOverlay() {
    document.getElementById(CAPSULE_ID)?.remove();
    document.getElementById(PORTAL_ID)?.remove();

    capsuleHost = document.createElement('div');
    capsuleHost.id = CAPSULE_ID;
    capsuleHost.className = 'cx-capsule-host';
    capsuleShadow = capsuleHost.attachShadow({ mode: 'open' });
    capsuleShadow.innerHTML = '<style>' + (boot.stylesCss || '') + '</style><div class="cx-capsule-slot"></div>';

    portalHost = document.createElement('div');
    portalHost.id = PORTAL_ID;
    portalHost.className = 'cx-portal-host';
    portalShadow = portalHost.attachShadow({ mode: 'open' });
    portalShadow.innerHTML = '<style>' + (boot.stylesCss || '') + '</style><div class="cx-portal-layer"></div>';
    document.body.appendChild(portalHost);

    bindInteractiveEvents(capsuleShadow);
    bindInteractiveEvents(portalShadow);

    capsuleShadow.addEventListener('contextmenu', async (e) => {
      if (e.target && e.target.closest && e.target.closest('.cx-pill-btn')) {
        e.preventDefault();
        try {
          const snap = await callAction('refresh');
          if (snap) pushTelemetry(snap);
          showToast('已强制刷新遥测数据');
        } catch {}
      }
    });

    // Separate, flicker-free hover controllers for `.cx-running-btn` and `.cx-pill-btn`
    const clearHoverTimers = () => {
      if (hoverCloseTimer) { clearTimeout(hoverCloseTimer); hoverCloseTimer = null; }
      if (runningCloseTimer) { clearTimeout(runningCloseTimer); runningCloseTimer = null; }
    };

    const scheduleClosePillHover = () => {
      if (hoverCloseTimer) clearTimeout(hoverCloseTimer);
      hoverCloseTimer = setTimeout(() => {
        hoverCloseTimer = null;
        if (state.hoverOpen) {
          state.hoverOpen = false;
          renderPortal();
        }
      }, 220);
    };

    const scheduleCloseRunningHover = () => {
      if (runningCloseTimer) clearTimeout(runningCloseTimer);
      runningCloseTimer = setTimeout(() => {
        runningCloseTimer = null;
        if (state.runningHoverOpen && !state.runningPinned) {
          state.runningHoverOpen = false;
          renderPortal();
          syncCapsuleOpenClasses();
        }
      }, 220);
    };

    capsuleShadow.addEventListener('pointerover', (e) => {
      if (state.panelOpen || state.dragging) return;
      const inRun = e.target && e.target.closest && e.target.closest('.cx-running-btn');
      const inPill = e.target && e.target.closest && e.target.closest('.cx-pill-btn');
      if (inRun) {
        clearHoverTimers();
        if (!state.runningHoverOpen || state.hoverOpen) {
          state.hoverOpen = false;
          state.runningHoverOpen = true;
          renderPortal();
          syncCapsuleOpenClasses();
        }
      } else if (inPill) {
        if (state.runningPinned) return;
        clearHoverTimers();
        if (!state.hoverOpen || state.runningHoverOpen) {
          state.runningHoverOpen = false;
          state.hoverOpen = true;
          renderPortal();
          syncCapsuleOpenClasses();
        }
      }
    });

    capsuleShadow.addEventListener('pointerout', (e) => {
      if (state.panelOpen || state.dragging) return;
      if (e.target && !e.target.isConnected) return;
      const fromRun = e.target && e.target.closest && e.target.closest('.cx-running-btn');
      const toRun = e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('.cx-running-btn');
      if (fromRun && !toRun) {
        scheduleCloseRunningHover();
      }
      const fromPill = e.target && e.target.closest && e.target.closest('.cx-pill-btn');
      const toPill = e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('.cx-pill-btn');
      if (fromPill && !toPill) {
        scheduleClosePillHover();
      }
    });

    portalShadow.addEventListener('pointerover', (e) => {
      if (e.target && e.target.closest && e.target.closest('.cx-hover-pop')) {
        if (hoverCloseTimer) { clearTimeout(hoverCloseTimer); hoverCloseTimer = null; }
      }
      if (e.target && e.target.closest && e.target.closest('.cx-running-pop')) {
        if (runningCloseTimer) { clearTimeout(runningCloseTimer); runningCloseTimer = null; }
      }
    });

    portalShadow.addEventListener('pointerout', (e) => {
      const fromHover = e.target && e.target.closest && e.target.closest('.cx-hover-pop');
      const toHover = e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('.cx-hover-pop');
      if (fromHover && !toHover && state.hoverOpen && !state.panelOpen) {
        scheduleClosePillHover();
      }
      const fromRun = e.target && e.target.closest && e.target.closest('.cx-running-pop');
      const toRun = e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('.cx-running-pop');
      if (fromRun && !toRun && state.runningHoverOpen && !state.runningPinned && !state.panelOpen) {
        scheduleCloseRunningHover();
      }
    });

    capsuleShadow.addEventListener('pointerdown', (e) => {
      const grip = e.target && e.target.closest ? e.target.closest('[data-act="drag"]') : null;
      if (!grip) return;
      e.preventDefault();
      e.stopPropagation();
      state.dragging = true;
      state.hoverOpen = false;
      renderPortal();
      const startRect = capsuleHost.getBoundingClientRect();
      const offsetX = e.clientX - startRect.left;
      const offsetY = e.clientY - startRect.top;
      let moved = false;
      const onMove = (ev) => {
        moved = true;
        const x = Math.max(8, Math.min(window.innerWidth - startRect.width - 8, ev.clientX - offsetX));
        const y = Math.max(8, Math.min(window.innerHeight - startRect.height - 8, ev.clientY - offsetY));
        state.floatingPos = { x: Math.round(x), y: Math.round(y) };
        capsuleHost.style.left = state.floatingPos.x + 'px';
        capsuleHost.style.top = state.floatingPos.y + 'px';
        capsuleHost.style.right = 'auto';
      };
      const onUp = () => {
        state.dragging = false;
        if (moved) state.suppressNextClick = true;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        renderCapsule(true);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });

    document.addEventListener('pointerdown', onDocPointerDown, true);
    document.addEventListener('keydown', onDocKeyDown, true);
    window.addEventListener('resize', onWindowResize);

    let dockScheduled = false;
    dockObserver = new MutationObserver(() => {
      if (dockScheduled || disposed) return;
      dockScheduled = true;
      requestAnimationFrame(() => { dockScheduled = false; syncCapsuleDock(); });
    });
    dockObserver.observe(document.body, { childList: true, subtree: true });

    themeObserver = new MutationObserver(() => { renderAll(true); });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-color-scheme', 'class'] });

    // Keep reset countdowns fresh every 30s when popover is open
    liveTickTimer = setInterval(() => {
      if (!disposed && (state.panelOpen || state.hoverOpen) && state.telemetry) renderPortal();
    }, 30_000);

    syncCapsuleDock();
    renderAll(true);
  }

  // ==================== Mount: Standalone Web ====================
  function mountStandaloneWeb() {
    webRoot = document.getElementById('cx-web-root');
    if (!webRoot) return;
    webRoot.className = 'cx-web-shell';
    webRoot.innerHTML =
      '<div class="cx-row-between">' +
      '<div class="cx-row"><b style="font-size:15px">Codex Usage &amp; Speed Monitor</b><span class="cx-badge is-accent">独立面板</span></div>' +
      '<div class="cx-web-capsule-preview"></div>' +
      '</div>' +
      '<div class="cx-web-frame"></div>';

    bindInteractiveEvents(webRoot);
    document.addEventListener('pointerdown', onDocPointerDown, true);
    document.addEventListener('keydown', onDocKeyDown);

    fetch('/api/telemetry').then((r) => r.json()).then((snap) => pushTelemetry(snap)).catch(() => {});
    try {
      sseSource = new EventSource('/api/events');
      sseSource.addEventListener('telemetry', (ev) => {
        try { pushTelemetry(JSON.parse(ev.data)); } catch {}
      });
    } catch {}
  }

  function dispose() {
    disposed = true;
    if (hoverCloseTimer) clearTimeout(hoverCloseTimer);
    if (runningCloseTimer) clearTimeout(runningCloseTimer);
    if (ratePopCloseTimer) clearTimeout(ratePopCloseTimer);
    if (state.toastTimer) clearTimeout(state.toastTimer);
    if (liveTickTimer) clearInterval(liveTickTimer);
    if (dockObserver) { dockObserver.disconnect(); dockObserver = null; }
    if (themeObserver) { themeObserver.disconnect(); themeObserver = null; }
    if (sseSource) { sseSource.close(); sseSource = null; }
    document.removeEventListener('pointerdown', onDocPointerDown, true);
    document.removeEventListener('keydown', onDocKeyDown, true);
    window.removeEventListener('resize', onWindowResize);
    if (capsuleHost) { capsuleHost.remove(); capsuleHost = null; }
    if (portalHost) { portalHost.remove(); portalHost = null; }
    if (window[OVERLAY_KEY] && window[OVERLAY_KEY].version === boot.bundleVersion) {
      delete window[OVERLAY_KEY];
    }
  }

  window[OVERLAY_KEY] = {
    version: boot.bundleVersion || '1.2.0',
    pushTelemetry,
    resolveRpc,
    dispose,
  };

  if (isCdpMode) mountCdpOverlay();
  else mountStandaloneWeb();
})();
