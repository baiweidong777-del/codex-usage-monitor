/*
 * Codex Usage & Speed Monitor v1.5 — Frontend Runtime (CDP Shadow DOM Overlay + Standalone Web UI)
 * Aligned with Antigravity Usage & Speed Monitor v1.6.5 UX (unified capsule hover kept):
 * - Per-slot progressive folding with hysteresis, Dual-Zone Topbar + Composer Bar mounting
 * - Global 5-family threshold color engine, SI (K/M/B) & CJK (万/亿) token units, 1-decimal cache hit
 * - Prompt Cache expiry countdown, edge glow, composer banner & OS notification
 * - In-track Quota Pace Marker + early-depletion ETA, Context legend layout controls, Bento 1x/2x KPIs
 * - Per-model 24h Congestion Radar, customizable Analytics modules, Shareable Usage/Session Card export
 * - By-Turn collapsible rollup, 5-cause Cache Miss attribution, FTS5 full-text session search, Layout Presets
 */
(function () {
  'use strict';

  const OVERLAY_KEY = '__CODEX_USAGE_MONITOR_OVERLAY__';
  const CAPSULE_ID = 'cx-usage-monitor-capsule';
  const COMPOSER_ID = 'cx-usage-monitor-composer';
  const PORTAL_ID = 'cx-usage-monitor-portal';
  const EDGE_GLOW_ID = 'cx-usage-monitor-edge-glow';
  const RING_R = 5.2;
  const RING_C = +(2 * Math.PI * RING_R).toFixed(2);

  const boot = window.__CODEX_USAGE_MONITOR_BOOT__ || { mode: 'web', bundleVersion: '1.5.1' };
  const isCdpMode = boot.mode === 'cdp';

  if (isCdpMode && window[OVERLAY_KEY] && typeof window[OVERLAY_KEY].dispose === 'function') {
    try { window[OVERLAY_KEY].dispose(); } catch {}
  }

  // ==================== Formatters & Global Threshold Engine ====================
  const DEFAULT_THRESHOLDS = {
    speed: { warnBelow: 25, fastAbove: 60, slowColor: '#d97706', okColor: '#16a34a', fastColor: '#0284c7' },
    ttft: { warnAboveSec: 5, dangerAboveSec: 12, okColor: '#16a34a', warnColor: '#d97706', dangerColor: '#dc2626' },
    context: { warnAbovePct: 65, dangerAbovePct: 85, okColor: '#2563eb', warnColor: '#d97706', dangerColor: '#dc2626' },
    quota: { warnAbovePct: 80, dangerAbovePct: 95, okColor: '#2563eb', warnColor: '#d97706', dangerColor: '#dc2626' },
    cache: { warnBelowPct: 65, goodAbovePct: 85, lowColor: '#dc2626', midColor: '#d97706', goodColor: '#16a34a' },
  };

  function getThresholds(settings) {
    const raw = (settings && settings.thresholdRules) || {};
    return {
      speed: { ...DEFAULT_THRESHOLDS.speed, ...(raw.speed || {}) },
      ttft: { ...DEFAULT_THRESHOLDS.ttft, ...(raw.ttft || {}) },
      context: { ...DEFAULT_THRESHOLDS.context, ...(raw.context || {}) },
      quota: { ...DEFAULT_THRESHOLDS.quota, ...(raw.quota || {}) },
      cache: { ...DEFAULT_THRESHOLDS.cache, ...(raw.cache || {}) },
    };
  }

  function evalThresholdColor(family, val, settings) {
    const n = Number(val);
    if (!Number.isFinite(n)) return '';
    const r = getThresholds(settings)[family];
    if (!r) return '';
    if (family === 'speed') {
      if (settings && settings.colorizeTps === false) return r.okColor;
      if (n >= Number(r.fastAbove)) return r.fastColor;
      if (n >= Number(r.warnBelow)) return r.okColor;
      return r.slowColor;
    }
    if (family === 'ttft') {
      if (n >= Number(r.dangerAboveSec)) return r.dangerColor;
      if (n >= Number(r.warnAboveSec)) return r.warnColor;
      return r.okColor;
    }
    if (family === 'context' || family === 'quota') {
      if (n >= Number(r.dangerAbovePct)) return r.dangerColor;
      if (n >= Number(r.warnAbovePct)) return r.warnColor;
      return r.okColor;
    }
    if (family === 'cache') {
      if (n >= Number(r.goodAbovePct)) return r.goodColor;
      if (n >= Number(r.warnBelowPct)) return r.midColor;
      return r.lowColor;
    }
    return '';
  }

  function esc(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function resolveUnitMode(settings) {
    const m = settings && settings.tokenUnitMode;
    if (m === 'cjk') return 'cjk';
    if (m === 'auto') {
      const lang = String((settings && settings.language) || 'zh-CN').toLowerCase();
      return lang.startsWith('zh') ? 'cjk' : 'si';
    }
    return 'si';
  }

  function fmtTokens(n, settings) {
    const num = Number(n);
    if (!Number.isFinite(num) || num < 0) return '0';
    const mode = resolveUnitMode(settings || (state && state.telemetry && state.telemetry.settings));
    if (mode === 'cjk') {
      if (num >= 1e8) return (num / 1e8).toFixed(2) + '亿';
      if (num >= 1e7) return (num / 1e4).toFixed(0) + '万';
      if (num >= 1e4) return (num / 1e4).toFixed(num >= 1e6 ? 1 : 2) + '万';
      return String(Math.round(num));
    }
    if (num >= 1e9) return (num / 1e9).toFixed(2) + 'B';
    if (num >= 1e6) return (num / 1e6).toFixed(2) + 'M';
    if (num >= 1e4) return (num / 1e3).toFixed(1) + 'K';
    if (num >= 1e3) return (num / 1e3).toFixed(2) + 'K';
    return String(Math.round(num));
  }

  function fmtSignedTokens(delta, settings) {
    const n = Number(delta);
    if (!Number.isFinite(n) || n === 0) return '0';
    return (n > 0 ? '+' : '-') + fmtTokens(Math.abs(n), settings);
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

  function fmtEtaDuration(ms) {
    const num = Number(ms);
    if (!Number.isFinite(num) || num <= 0) return '--';
    const sec = Math.floor(num / 1000);
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (d > 0) return d + '天' + (h > 0 ? ' ' + h + '小时' : '');
    if (h > 0) return h + '小时' + (m > 0 ? ' ' + m + '分' : '');
    return Math.max(1, m) + '分钟';
  }

  function fmtRemainingTtl(ms) {
    const num = Number(ms);
    if (!Number.isFinite(num) || num <= 0) return '已过期';
    const sec = Math.ceil(num / 1000);
    if (sec >= 60) {
      const m = Math.floor(sec / 60);
      const s = sec % 60;
      return m + 'm' + String(s).padStart(2, '0') + 's';
    }
    return sec + 's';
  }

  function fmtPct(ratio, digits) {
    const num = Number(ratio);
    if (!Number.isFinite(num) || num < 0) return '0%';
    return Math.min(100, Math.max(0, num * 100)).toFixed(digits || 0) + '%';
  }

  function fmtCacheHit(ratio) {
    const num = Number(ratio);
    if (!Number.isFinite(num) || num <= 0) return '0%';
    const pct = Math.min(100, Math.max(0, num * 100));
    if (pct >= 99.95) return '100%';
    if (pct < 0.05) return '0%';
    return pct.toFixed(1) + '%';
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

  function fmtResetDisplay(epochSec, settings) {
    const rel = fmtCountdown(epochSec);
    const clk = fmtResetClock(epochSec);
    if (settings && settings.quotaResetTimeFormat === 'exact' && clk) {
      return { text: clk + ' 重置', tip: rel };
    }
    return { text: rel, tip: clk ? '重置时刻 ' + clk : '' };
  }

  function fmtTimeHms(tsMs, compact) {
    const num = Number(tsMs);
    if (!Number.isFinite(num) || num <= 0) return compact ? '--:--' : '--:--:--';
    const d = new Date(num);
    const pad = (x) => String(x).padStart(2, '0');
    if (compact) return pad(d.getHours()) + ':' + pad(d.getMinutes());
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function getLivePromptCacheState(conv, settings) {
    const pcs = conv && conv.promptCacheState;
    if (!pcs || !pcs.lastStepAtMs || pcs.status === 'idle') {
      return { status: 'idle', eligible: false, skipped: false, remainingMs: 0, lastStepAtMs: 0, contextPct: 0, ttlMs: 300000, warnBeforeMs: 60000 };
    }
    const ttlMs = pcs.ttlMs || Math.max(60000, (Number(settings && settings.promptCacheTtlMinutes) || 5) * 60000);
    const warnBeforeMs = pcs.warnBeforeMs || Math.max(10000, (Number(settings && settings.promptCacheWarnBeforeSec) || 60) * 1000);
    const expiresAtMs = pcs.expiresAtMs || (pcs.lastStepAtMs + ttlMs);
    const remainingMs = Math.max(0, expiresAtMs - Date.now());
    let status = 'fresh';
    if (remainingMs <= 0) status = 'expired';
    else if (remainingMs <= warnBeforeMs) status = 'warning';
    return { ...pcs, ttlMs, warnBeforeMs, expiresAtMs, remainingMs, status };
  }

  function phaseLabel(phase) {
    if (phase === 'thinking') return '思考中';
    if (phase === 'responding') return '输出中';
    if (phase === 'tool') return '调用工具';
    if (phase === 'waiting') return '等待首字';
    if (phase === 'running') return '运行中';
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
    tps: { label: '输出速率 (t/s)', estW: 66 },
    streamTps: { label: '流式速度 (t/s)', estW: 66 },
    ttft: { label: '首字延迟 (TTFT)', estW: 48 },
    context: { label: '上下文占比环 (%)', estW: 54 },
    cache: { label: '缓存命中率', estW: 54 },
    cacheTtl: { label: '缓存倒计时 (TTL)', estW: 72 },
    cost: { label: '会话费用', estW: 54 },
    quotaAuto: { label: '智能配额环 (5h/周)', estW: 96 },
    quota5h: { label: '5小时配额环', estW: 68 },
    quotaWeek: { label: '每周配额环', estW: 68 },
    tokens: { label: '累计 Token', estW: 54 },
    avgTps: { label: '会话均速', estW: 66 },
  };

  const METRIC_META = {
    tps: { label: '输出速度' },
    streamTps: { label: '流式速度' },
    ttft: { label: '首字延迟' },
    avgTps: { label: '平均速度' },
    stepCost: { label: '本次费用' },
    sessionCost: { label: '会话费用' },
    cacheRate: { label: '缓存命中' },
    quota5h: { label: '5h 配额' },
    quotaWeek: { label: '周限配额' },
    sessionTokens: { label: '已用 Token' },
  };

  const ANALYTICS_MODULE_META = {
    summary: { label: '区间汇总 KPI 卡片' },
    tokenBar: { label: 'Token 四段构成条' },
    trend: { label: '趋势曲线 / 日历热力图' },
    congestion: { label: '分模型 24h 拥堵雷达' },
    rankings: { label: '三合一用量排行' },
    sources: { label: '客户端来源分布' },
    monthly: { label: '近 12 个月堆叠柱状图' },
  };

  const BUILTIN_PRESETS_META = [
    { id: 'default', name: '标准均衡' },
    { id: 'compact', name: '极简专注' },
    { id: 'diagnostic', name: '深度诊断' },
  ];

  const CACHE_MISS_SHORT = {
    compaction: { tag: '压缩', cls: 'is-info' },
    model_switch: { tag: '切模型', cls: '' },
    ttl_expired: { tag: 'TTL过期', cls: 'is-danger' },
    prefix_changed: { tag: '前缀变更', cls: '' },
    upstream_miss: { tag: '上游未命中', cls: 'is-danger' },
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
    stepsSubView: 'steps', // steps | turns | models
    stepsSearch: '',
    stepsFilter: 'all',
    stepsSortKey: 'displayIndex',
    stepsSortDir: 'desc',
    expandedTurns: new Set(),
    modelsExpanded: false,
    hoverChartIdx: -1,
    sessionChartMetric: 'tps', // tps | ttft

    // FTS5 Search Drawer
    ftsOpen: false,
    ftsQuery: '',
    ftsLoading: false,
    ftsResults: [],

    // Settings UI local state
    slotEditorZone: 'topbar', // topbar | composer
    presetNameDraft: '',

    // Share Card Export Modal
    shareModal: null, // null | { kind: 'usage' | 'session', theme: 'dark' | 'light', hidePrivate: true }

    // Responsive capsule hysteresis & Prompt Cache OS notify dedupe
    visibleSlotCount: 99,
    notifiedCacheStepTsMs: 0,
    panelAnchorEl: null,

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
    lastComposerHtml: '',
    lastPanelRenderSig: '',
    capsulePress: null,
    lastPortalMode: '',
    lastPortalInnerHtml: '',
  };

  let hoverCloseTimer = null;
  let runningCloseTimer = null;
  let ratePopCloseTimer = null;
  let ftsDebounceTimer = null;
  let disposed = false;
  let dockObserver = null;
  let themeObserver = null;
  let sseSource = null;
  let liveTickTimer = null;
  let cacheTickTimer = null;

  let capsuleHost = null;
  let capsuleShadow = null;
  let composerHost = null;
  let composerShadow = null;
  let edgeGlowHost = null;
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

  // ==================== Adaptive Capsule Layout & Per-Slot Progressive Folding ====================
  function measureTopbarAvailableWidth() {
    if (!isCdpMode) return 1200;
    const vw = window.innerWidth || 1200;
    if (!capsuleHost || capsuleHost.getAttribute('data-dock') === 'floating') {
      return Math.max(180, vw - 120);
    }
    const toolbar = capsuleHost.closest('[class*="@container/app-shell-header-toolbar"]') || capsuleHost.parentElement;
    if (toolbar) {
      const tbRect = toolbar.getBoundingClientRect();
      if (tbRect.width > 120) {
        // Reserve room for Codex title/left elements (~220px) + right action buttons (~120px)
        return Math.max(84, tbRect.width - 340);
      }
    }
    return Math.max(84, vw - 460);
  }

  function resolveVisibleSlotsWithHysteresis(allSlots, showRunningWanted) {
    if (!isCdpMode || !Array.isArray(allSlots) || allSlots.length <= 1) {
      return { slots: allSlots || ['context'], showRunning: showRunningWanted };
    }
    const availW = measureTopbarAvailableWidth();
    const runningW = showRunningWanted ? 88 : 0;
    const slotW = (id) => (SLOT_META[id] ? SLOT_META[id].estW : 58);

    const calcWidth = (count, includeRun) => {
      let w = 24; // pill padding + borders
      for (let i = 0; i < count; i += 1) {
        w += slotW(allSlots[i]);
        if (i > 0) w += 15; // sep + gap
      }
      return w + (includeRun ? runningW : 0);
    };

    const prevCount = Math.min(allSlots.length, Math.max(1, state.visibleSlotCount || allSlots.length));
    let showRunning = showRunningWanted;
    if (showRunning && calcWidth(1, true) > availW) {
      showRunning = false;
    }

    let targetCount = 1;
    for (let k = allSlots.length; k >= 1; k -= 1) {
      // Hysteresis: require +16px margin to expand beyond prevCount, fold immediately if exceeding availW
      const pad = k > prevCount ? 16 : 0;
      if (calcWidth(k, showRunning) + pad <= availW) {
        targetCount = k;
        break;
      }
    }
    if (showRunning && targetCount < allSlots.length && calcWidth(targetCount + 1, false) <= availW) {
      // If dropping running badge lets us show all or more core slots on tight topbars
      if (availW < 260) {
        showRunning = false;
        for (let k = allSlots.length; k >= 1; k -= 1) {
          const pad = k > prevCount ? 16 : 0;
          if (calcWidth(k, false) + pad <= availW) {
            targetCount = k;
            break;
          }
        }
      }
    }

    state.visibleSlotCount = targetCount;
    if (targetCount === 1 && availW < 110 && allSlots.includes('context')) {
      return { slots: ['context'], showRunning: false };
    }
    return { slots: allSlots.slice(0, targetCount), showRunning };
  }

  function renderRingSvg(ratio, extraClass, strokeColor) {
    const clamped = Math.min(1, Math.max(0, Number(ratio) || 0));
    const offset = +(RING_C * (1 - clamped)).toFixed(2);
    const st = strokeColor ? ' style="stroke:' + esc(strokeColor) + '"' : '';
    return (
      '<svg class="cx-ring-svg" viewBox="0 0 14 14" aria-hidden="true">' +
      '<circle class="cx-ring-track" cx="7" cy="7" r="' + RING_R + '"></circle>' +
      '<circle class="cx-ring-fill' + (extraClass || '') + '" cx="7" cy="7" r="' + RING_R + '" stroke-dasharray="' + RING_C + '" stroke-dashoffset="' + offset + '"' + st + '></circle>' +
      '</svg>'
    );
  }

  function renderSlotHtml(slotId, telemetry) {
    const conv = telemetry && telemetry.activeConversation;
    const rl = telemetry && telemetry.rateLimits;
    const settings = (telemetry && telemetry.settings) || {};

    if (slotId === 'tps' || slotId === 'streamTps') {
      const val = conv ? (slotId === 'streamTps' ? (conv.streamTps ?? conv.latestTps) : conv.latestTps) : null;
      const color = val && val > 0 ? evalThresholdColor('speed', val, settings) : '';
      const cls = 'cx-slot cx-slot-w-tps cx-slot-tps' + (!val || val <= 0 ? ' is-muted' : '');
      const st = color ? ' style="color:' + esc(color) + '"' : '';
      const prefix = slotId === 'streamTps' ? '<span class="cx-slot-prefix">流</span>' : '';
      return '<span class="' + cls + '"' + st + '>' + prefix + '<span>' + esc(fmtTps(val)) + '</span></span>';
    }
    if (slotId === 'avgTps') {
      const val = conv ? conv.avgTps : null;
      const color = val && val > 0 ? evalThresholdColor('speed', val, settings) : '';
      const st = color ? ' style="color:' + esc(color) + '"' : '';
      return '<span class="cx-slot cx-slot-w-tps cx-slot-tps"' + st + '>' + esc(val ? fmtTps(val) : '-- t/s') + '</span>';
    }
    if (slotId === 'ttft') {
      const ms = conv ? conv.latestTtftMs : null;
      const sec = ms != null ? ms / 1000 : null;
      const color = sec != null ? evalThresholdColor('ttft', sec, settings) : '';
      const fb = conv && conv.isFallbackTtft ? ' is-fallback' : '';
      const st = color && sec >= getThresholds(settings).ttft.warnAboveSec ? ' style="color:' + esc(color) + '"' : '';
      return '<span class="cx-slot cx-slot-w-ttft cx-slot-ttft' + fb + '"' + st + '>' + esc(fmtSec(ms)) + '</span>';
    }
    if (slotId === 'context') {
      const ratio = conv && conv.context ? conv.context.ratio : 0;
      const pct = Math.min(100, Math.max(0, Math.round(ratio * 100)));
      const color = evalThresholdColor('context', pct, settings);
      const isWarn = pct >= getThresholds(settings).context.warnAbovePct;
      return '<span class="cx-slot cx-slot-w-ctx cx-slot-ctx"' + (isWarn && color ? ' style="color:' + esc(color) + '"' : '') + '>' + renderRingSvg(ratio, '', color) + '<span>' + pct + '%</span></span>';
    }
    if (slotId === 'quotaAuto') {
      const mode = settings.quotaSlotWindowMode || 'both';
      const usedMode = settings.quotaDisplayMode !== 'remaining';
      const p5 = rl && rl.primary;
      const wk = rl && rl.secondary;
      if (mode === '5h') return renderSlotHtml('quota5h', telemetry);
      if (mode === 'weekly') return renderSlotHtml('quotaWeek', telemetry);
      if (!p5 && !wk) return '<span class="cx-slot cx-slot-w-quota"><span class="cx-slot-prefix">配额</span><span>--</span></span>';
      const p5Val = p5 ? Math.round(usedMode ? p5.usedPercent : p5.remainingPercent) : null;
      const wkVal = wk ? Math.round(usedMode ? wk.usedPercent : wk.remainingPercent) : null;
      const dominantUsed = Math.max(p5 ? Number(p5.usedPercent || 0) : 0, wk ? Number(wk.usedPercent || 0) : 0);
      const ringRatio = usedMode ? dominantUsed / 100 : Math.max(0, 100 - dominantUsed) / 100;
      const color = evalThresholdColor('quota', dominantUsed, settings);
      const txt = (p5Val != null ? '5h ' + p5Val + '%' : '') + (p5Val != null && wkVal != null ? ' · ' : '') + (wkVal != null ? '周 ' + wkVal + '%' : '');
      return '<span class="cx-slot cx-slot-w-quota-dual">' + renderRingSvg(ringRatio, '', color) + '<span>' + esc(txt) + '</span></span>';
    }
    if (slotId === 'quota5h' || slotId === 'quotaWeek') {
      const bucket = rl && (slotId === 'quota5h' ? rl.primary : rl.secondary);
      const prefix = slotId === 'quota5h' ? '5h' : '周';
      if (!bucket) return '<span class="cx-slot cx-slot-w-quota"><span class="cx-slot-prefix">' + prefix + '</span><span>--</span></span>';
      const usedMode = settings.quotaDisplayMode !== 'remaining';
      const pct = Math.round(usedMode ? bucket.usedPercent : bucket.remainingPercent);
      const ratio = pct / 100;
      const color = evalThresholdColor('quota', bucket.usedPercent, settings);
      return '<span class="cx-slot cx-slot-w-quota">' + renderRingSvg(ratio, '', color) + '<span class="cx-slot-prefix">' + prefix + '</span><span>' + pct + '%</span></span>';
    }
    if (slotId === 'cache') {
      const r = conv && conv.totalUsage ? conv.totalUsage.cacheHitRate : 0;
      const color = conv && conv.totalUsage && conv.totalUsage.inputTokens > 0 ? evalThresholdColor('cache', r * 100, settings) : '';
      const st = color ? ' style="color:' + esc(color) + '"' : '';
      return '<span class="cx-slot cx-slot-w-cache"' + st + '>' + esc(fmtCacheHit(r)) + '</span>';
    }
    if (slotId === 'cacheTtl') {
      const pcs = getLivePromptCacheState(conv, settings);
      if (pcs.status === 'idle') {
        return '<span class="cx-slot cx-slot-w-ttl" style="color:var(--text-muted)"><span class="cx-slot-prefix">TTL</span><span>--</span></span>';
      }
      const color = pcs.status === 'expired' ? 'var(--metric-danger)' : pcs.status === 'warning' ? 'var(--metric-warn)' : 'var(--metric-ok)';
      return '<span class="cx-slot cx-slot-w-ttl" style="color:' + color + ';font-weight:600"><span class="cx-slot-prefix">TTL</span><span>' + esc(fmtRemainingTtl(pcs.remainingMs)) + '</span></span>';
    }
    if (slotId === 'cost') {
      return '<span class="cx-slot cx-slot-w-cost">' + esc(fmtCost(conv ? conv.totalCostUsd : null, settings)) + '</span>';
    }
    if (slotId === 'tokens') {
      const tok = conv && conv.totalUsage ? conv.totalUsage.totalTokens : 0;
      return '<span class="cx-slot cx-slot-w-tok">' + esc(fmtTokens(tok, settings)) + '</span>';
    }
    return '';
  }

  function buildCacheBannerHtml(telemetry) {
    const conv = telemetry && telemetry.activeConversation;
    const settings = (telemetry && telemetry.settings) || {};
    if (!settings.promptCacheAlertEnabled || settings.promptCacheComposerBanner === false) return '';
    const pcs = getLivePromptCacheState(conv, settings);
    if (!pcs.eligible || pcs.skipped || (pcs.status !== 'warning' && pcs.status !== 'expired')) return '';
    const isExp = pcs.status === 'expired';
    const ttlMin = Math.max(1, Math.round((pcs.ttlMs || 300000) / 60000));
    const msg = isExp
      ? 'Prompt Cache 已过期（超过 ' + ttlMin + ' 分钟 · 上下文 ' + pcs.contextPct + '%），下次发送将重新预热缓存'
      : 'Prompt Cache 将在 ' + fmtRemainingTtl(pcs.remainingMs) + ' 后过期（上下文 ' + pcs.contextPct + '%）';
    const compactBtnLabel = settings.promptCacheAutoCompact && isCdpMode ? '填入 /compact' : '复制 /compact';
    return (
      '<div class="cx-cache-banner' + (isExp ? ' is-expired' : '') + '">' +
      '<div class="cx-cache-banner-left"><span>' + (isExp ? '⚠' : '⏱') + '</span><span>' + esc(msg) + '</span></div>' +
      '<div class="cx-cache-banner-actions">' +
      '<button type="button" class="cx-mini-btn is-primary" data-act="copy-compact">' + compactBtnLabel + '</button>' +
      '<button type="button" class="cx-mini-btn" data-act="skip-cache-alert" data-step-ts="' + pcs.lastStepAtMs + '">跳过本轮</button>' +
      '</div>' +
      '</div>'
    );
  }

  function buildCapsuleInnerHtml(telemetry, { draggable = false, forceAll = false } = {}) {
    const settings = (telemetry && telemetry.settings) || {};
    const rawSlots = Array.isArray(settings.capsuleSlots) && settings.capsuleSlots.length
      ? settings.capsuleSlots
      : ['tps', 'ttft', 'context'];
    const showRunningWanted = settings.showRunningBadge !== false;
    const resolved = forceAll
      ? { slots: rawSlots, showRunning: showRunningWanted }
      : resolveVisibleSlotsWithHysteresis(rawSlots, showRunningWanted);

    const runningCount = Number(telemetry && telemetry.runningCount) || 0;
    const runningHtml = resolved.showRunning
      ? '<button type="button" class="cx-running-btn' + (runningCount > 0 ? ' is-running' : '') + '" data-act="toggle-running" title="悬停或点击查看运行中的 Codex 会话">' +
        '<span class="cx-running-dot"></span><span>' + runningCount + ' 运行中</span></button>'
      : '';

    const slotParts = resolved.slots.map((id) => renderSlotHtml(id, telemetry)).filter(Boolean);
    const gripHtml = draggable ? '<span class="cx-drag-grip" data-act="drag" title="拖动胶囊位置">⋮⋮</span>' : '';
    const clickHints = {
      panel: '左键展开监控面板 · 右键强制刷新',
      overview: '左键打开实时监控 · 右键强制刷新',
      analytics: '左键打开用量统计 · 右键强制刷新',
      steps: '左键打开调用明细 · 右键强制刷新',
      refresh: '左键立即刷新遥测 · 右键强制刷新',
    };
    const pillTip = clickHints[settings.capsuleClickAction || 'panel'] || clickHints.panel;

    return (
      '<div class="cx-capsule-wrap">' +
      runningHtml +
      '<button type="button" class="cx-pill-btn" data-act="capsule-click" title="' + esc(pillTip) + '">' +
      gripHtml +
      slotParts.join('<span class="cx-pill-sep"></span>') +
      '</button>' +
      '</div>'
    );
  }

  function buildComposerInnerHtml(telemetry) {
    const settings = (telemetry && telemetry.settings) || {};
    const bannerHtml = buildCacheBannerHtml(telemetry);
    const showBar = settings.mountMode === 'composer' || settings.mountMode === 'both';
    let barHtml = '';
    if (showBar) {
      const slots = Array.isArray(settings.composerSlots) && settings.composerSlots.length
        ? settings.composerSlots
        : ['tps', 'context', 'cache'];
      const slotParts = slots.map((id) => renderSlotHtml(id, telemetry)).filter(Boolean);
      const conv = telemetry && telemetry.activeConversation;
      const modelChip = conv && conv.modelLabel ? '<span class="cx-badge is-accent" style="height:20px;font-size:10.5px">' + esc(conv.modelLabel) + '</span>' : '';
      barHtml =
        '<div class="cx-composer-row">' +
        '<button type="button" class="cx-composer-pill' + (state.panelOpen ? ' is-open' : '') + '" data-act="composer-click" title="点击打开 Codex 监控面板">' +
        slotParts.join('<span class="cx-pill-sep"></span>') +
        '</button>' +
        modelChip +
        '</div>';
    }
    return bannerHtml + barHtml;
  }

  function renderContextLegendHtml(channels, settings) {
    const layout = (settings && settings.contextLegendLayout) || 'two_col';
    if (layout === 'hidden') return '';
    const hideZero = Boolean(settings && settings.contextHideZero);
    const showPct = settings && settings.contextShowPercent !== false;
    const filtered = (channels || []).filter((ch) => !hideZero || (Number(ch.tokens) || 0) > 0);
    if (!filtered.length) return '<div class="cx-empty" style="padding:6px 0">暂无非零上下文明细</div>';
    const cls = layout === 'one_col' ? 'cx-legend-grid is-one-col' : 'cx-legend-grid';
    return (
      '<div class="' + cls + '">' +
      filtered.map((ch) => (
        '<div class="cx-legend-row">' +
        '<span class="cx-legend-left"><span class="cx-swatch" style="background:var(' + ch.colorVar + ')"></span><span>' + esc(ch.label) + '</span></span>' +
        '<span class="cx-legend-val">' + esc(fmtTokens(ch.tokens, settings)) + (showPct ? ' · ' + esc(fmtPct(ch.percentOfUsed, 0)) : '') + '</span>' +
        '</div>'
      )).join('') +
      '</div>'
    );
  }

  function renderPaceMarkerHtml(pace, isWeekly, isRemainingMode, settings) {
    if (!pace) return '';
    const mode = (settings && settings.quotaPaceMarker) || 'overpace';
    if (mode === 'off') return '';
    if (mode === 'overpace' && !pace.overPace) return '';
    if (mode === 'weekly' && !isWeekly) return '';
    const pos = isRemainingMode ? pace.remainingTimePct : pace.elapsedPct;
    if (!Number.isFinite(pos) || pos <= 0 || pos >= 100) return '';
    let tip = '周期时间进度：已过 ' + pace.elapsedPct + '%';
    if (pace.overPace) {
      tip += ' · 消耗速率超前';
      if (pace.depleteInMs) tip += '，按当前速率约 ' + fmtEtaDuration(pace.depleteInMs) + ' 后耗尽';
      if (pace.earlyByMs) tip += '（早于重置 ' + fmtEtaDuration(pace.earlyByMs) + '）';
    } else {
      tip += ' · 消耗节奏平稳';
    }
    return '<div class="cx-pace-marker' + (pace.overPace ? ' is-over' : '') + '" style="left:' + pos.toFixed(1) + '%" title="' + esc(tip) + '"></div>';
  }

  // ==================== Unified Hover Quick-Glance & Running Popovers ====================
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
      const st = m.color ? ' style="color:' + esc(m.color) + '"' : '';
      return (
        '<div class="cx-kpi-cell" title="' + esc(m.tip) + '">' +
        '<span class="cx-kpi-label">' + esc(m.label) + '</span>' +
        '<div class="cx-kpi-val-line">' +
        '<span class="cx-kpi-num ' + m.cls + '"' + st + '>' + esc(m.num) + '</span>' +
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
          return '<div class="cx-stack-seg" style="width:' + w.toFixed(2) + '%;background:var(' + ch.colorVar + ')" title="' + esc(ch.label) + ': ' + esc(fmtTokens(ch.tokens, settings)) + ' (' + esc(fmtPct(ch.percentOfUsed, 1)) + ')"></div>';
        }).join('')
      : '<div class="cx-stack-seg" style="width:' + ctxPct + '%;background:var(--accent-primary)"></div>';

    const ctxLegendRows = channels.length ? renderContextLegendHtml(channels, settings) : '';

    const isRemainingMode = settings.quotaDisplayMode === 'remaining';
    const runningCount = Number(telemetry && telemetry.runningCount) || 0;
    const cyc = rl && rl.cycleStats;
    const est = rl && rl.rateEstimate;
    const paceAll = rl && rl.pace;

    const renderMiniQ = (title, bucket, cycleData, eqUsdEst, eqTokEst, pace, isWeekly) => {
      if (!bucket) return '';
      const used = Number(bucket.usedPercent) || 0;
      const rem = Number(bucket.remainingPercent) || Math.max(0, 100 - used);
      const val = isRemainingMode ? rem : used;
      const pctStr = (+val).toFixed(val % 1 === 0 ? 0 : 1) + '%';
      const barW = Math.min(100, Math.max(0, val));
      const rsvW = !isRemainingMode && runningCount > 0 && barW < 99
        ? Math.min(100 - barW, Math.max(1.4, runningCount * 1.6))
        : 0;
      const qColor = evalThresholdColor('quota', used, settings);
      const fillStyle = 'width:' + barW.toFixed(1) + '%' + (qColor ? ';background:' + qColor : '');
      const inlineUsage = cycleData
        ? '· ' + fmtTokens(cycleData.totalTokens, settings) + ' (' + fmtCost(cycleData.costUsd, settings) + ')'
        : '';
      const fullUsd = eqUsdEst ?? (cycleData && cycleData.eqFullUsd);
      const fullTok = eqTokEst ?? (cycleData && cycleData.eqFullTokens);
      const miniTip = cycleData
        ? title + '：' + fmtTokens(cycleData.totalTokens, settings) + ' · ' + fmtCost(cycleData.costUsd, settings) +
          (fullUsd > 0 ? ' · 满池约 ' + fmtCost(fullUsd, settings) + (fullTok > 0 ? ' (' + fmtTokens(fullTok, settings) + ')' : '') : '')
        : '';
      const rst = fmtResetDisplay(bucket.resetsAt, settings);
      return (
        '<div class="cx-quota-row">' +
        '<div class="cx-quota-head">' +
        '<span class="cx-quota-left" title="' + esc(miniTip) + '"><span class="cx-quota-title">' + esc(title) + '</span>' +
        (inlineUsage ? '<span class="cx-quota-inline-usage">' + esc(inlineUsage) + '</span>' : '') + '</span>' +
        '<span class="cx-quota-meta" title="' + esc(rst.tip) + '">' + esc(rst.text) + ' · ' + (isRemainingMode ? '剩余 ' : '已用 ') + '<b>' + pctStr + '</b></span>' +
        '</div>' +
        '<div class="cx-progress-track">' +
        '<div class="cx-progress-fill' + (rsvW > 0 ? ' has-reserved' : '') + '" style="' + fillStyle + '"></div>' +
        (rsvW > 0 ? '<div class="cx-progress-reserved" style="width:' + rsvW.toFixed(1) + '%"></div>' : '') +
        renderPaceMarkerHtml(pace, isWeekly, isRemainingMode, settings) +
        '</div>' +
        '</div>'
      );
    };

    const quotaHtml = rl && (rl.primary || rl.secondary)
      ? '<div style="display:flex;flex-direction:column;gap:8px;padding-top:8px;border-top:1px solid var(--border-hairline)">' +
        renderMiniQ('5h (Codex)', rl.primary, cyc && cyc.primary5h, est && est.eqFull5hUsd, est && est.eqFull5hTokens, paceAll && paceAll.primary, false) +
        renderMiniQ('周限 (Codex)', rl.secondary, cyc && cyc.weekly, est && est.eqFullWeeklyUsd, est && est.eqFullWeeklyTokens, paceAll && paceAll.secondary, true) +
        '<div class="cx-quota-legend">' +
        '<span class="cx-q-legend-items">' +
        '<span class="cx-q-legend-item"><span class="cx-q-legend-dash"></span>' + (isRemainingMode ? '剩余' : '实占') + '</span>' +
        '<span class="cx-q-legend-item"><span class="cx-q-legend-dash is-reserved"></span>预占</span>' +
        '</span>' +
        '<span>会话累计 ' + esc(fmtCost(conv.totalCostUsd, settings)) + ' · 缓存 ' + esc(fmtCacheHit(conv.totalUsage.cacheHitRate)) + '</span>' +
        '</div>' +
        '</div>'
      : '';

    const phaseChip = conv.isRunning
      ? '<span class="cx-badge is-ok">' + esc(phaseLabel(conv.activePhase)) + '</span>'
      : conv.isPendingNew
        ? '<span class="cx-badge">新会话</span>'
        : '';

    return (
      '<div class="cx-hover-card">' +
      '<div class="cx-row-between">' +
      '<div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:290px" title="' + esc(conv.title) + '">' + esc(conv.title) + '</div>' +
      '<div class="cx-row">' + phaseChip + '<span class="cx-badge is-accent">' + esc(conv.modelLabel || '未知') + '</span></div>' +
      '</div>' +
      '<div class="cx-kpi-matrix' + colsCls + '">' + kpiHtml + '</div>' +
      '<div class="cx-quota-row">' +
      '<div class="cx-quota-head"><span class="cx-quota-left"><span class="cx-quota-title">上下文窗口</span><span class="cx-quota-inline-usage">· 剩余 ' + esc(fmtTokens(ctxRem, settings)) + '</span></span>' +
      '<span class="cx-quota-meta"><b>' + esc(fmtTokens(conv.context.usedTokens, settings)) + '</b> / ' + esc(fmtTokens(conv.context.limitTokens, settings)) + ' (' + ctxPct + '%)</span></div>' +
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
        const v = conv && conv.latestTps;
        const f = fmtNumOnlyTps(v);
        const color = v > 0 ? evalThresholdColor('speed', v, settings) : '';
        return { label: '输出速度', num: f.num, unit: f.unit, cls: '', color, tip: '最近单步生成速度 · 会话均速 ' + fmtTps(conv && conv.avgTps) };
      }
      case 'streamTps': {
        const v = conv && (conv.streamTps ?? conv.latestTps);
        const f = fmtNumOnlyTps(v);
        const color = v > 0 ? evalThresholdColor('speed', v, settings) : '';
        return { label: '流式速度', num: f.num, unit: f.unit, cls: '', color, tip: '流式生成吞吐速率 · 全程均速 ' + fmtTps(conv && conv.fullRequestTps) };
      }
      case 'ttft': {
        const ms = conv && conv.latestTtftMs;
        const f = fmtNumOnlySec(ms);
        const sec = ms != null ? ms / 1000 : null;
        const color = sec != null && sec >= getThresholds(settings).ttft.warnAboveSec ? evalThresholdColor('ttft', sec, settings) : '';
        return { label: '首字延迟', num: f.num, unit: f.unit, cls: '', color, tip: '最近首字延迟 · 平均 ' + fmtSec(conv && conv.avgTtftMs) + (conv && conv.isFallbackTtft ? ' (沿用最近有效值)' : '') };
      }
      case 'avgTps': {
        const v = conv && conv.avgTps;
        const f = fmtNumOnlyTps(v);
        const color = v > 0 ? evalThresholdColor('speed', v, settings) : '';
        return { label: '平均速度', num: f.num, unit: f.unit, cls: '', color, tip: '当前会话 Token 加权平均生成速度（不含压缩步）' };
      }
      case 'stepCost':
        return { label: '本次费用', num: fmtCost(conv && conv.latestStepCostUsd, settings), unit: '', cls: '', color: '', tip: '最近一次调用估算费用 · 会话累计 ' + fmtCost(conv && conv.totalCostUsd, settings) };
      case 'sessionCost':
        return { label: '会话费用', num: fmtCost(conv && conv.totalCostUsd, settings), unit: '', cls: '', color: '', tip: '会话累计估算费用 · 缓存已省 ' + fmtCost(conv && conv.totalCacheSavedUsd, settings) };
      case 'cacheRate': {
        const r = conv && conv.totalUsage ? conv.totalUsage.cacheHitRate : 0;
        const hitStr = fmtCacheHit(r);
        const color = conv && conv.totalUsage && conv.totalUsage.inputTokens > 0 ? evalThresholdColor('cache', r * 100, settings) : '';
        return { label: '缓存命中', num: hitStr.replace(/%$/, ''), unit: '%', cls: '', color, tip: '缓存命中 ' + fmtTokens(conv && conv.totalUsage ? conv.totalUsage.cachedInputTokens : 0, settings) + ' · 节省 ' + fmtCost(conv && conv.totalCacheSavedUsd, settings) };
      }
      case 'quota5h': {
        const b = rl && rl.primary;
        const val = b ? (isRemainingMode ? b.remainingPercent : b.usedPercent) : null;
        const color = b ? evalThresholdColor('quota', b.usedPercent, settings) : '';
        return {
          label: isRemainingMode ? '5h 剩余' : '5h 已用',
          num: val != null ? (+val).toFixed(val % 1 === 0 ? 0 : 1) : '--',
          unit: val != null ? '%' : '',
          cls: '',
          color,
          tip: b ? fmtResetDisplay(b.resetsAt, settings).text : '等待上报',
        };
      }
      case 'quotaWeek': {
        const b = rl && rl.secondary;
        const val = b ? (isRemainingMode ? b.remainingPercent : b.usedPercent) : null;
        const color = b ? evalThresholdColor('quota', b.usedPercent, settings) : '';
        return {
          label: isRemainingMode ? '周限剩余' : '周限已用',
          num: val != null ? (+val).toFixed(val % 1 === 0 ? 0 : 1) : '--',
          unit: val != null ? '%' : '',
          cls: '',
          color,
          tip: b ? fmtResetDisplay(b.resetsAt, settings).text : '等待上报',
        };
      }
      case 'sessionTokens':
        return {
          label: '已用 Token',
          num: fmtTokens(conv && conv.totalUsage ? conv.totalUsage.totalTokens : 0, settings),
          unit: '',
          cls: '',
          color: '',
          tip: '输出 ' + fmtTokens(conv && conv.totalUsage ? conv.totalUsage.outputTokens : 0, settings) + ' (思考 ' + fmtTokens(conv && conv.totalUsage ? conv.totalUsage.reasoningTokens : 0, settings) + ')',
        };
      default:
        return { label: metricId, num: '--', unit: '', cls: '', color: '', tip: '' };
    }
  }

  function renderOverviewView(telemetry) {
    const conv = telemetry && telemetry.activeConversation;
    const rl = telemetry && telemetry.rateLimits;
    const settings = (telemetry && telemetry.settings) || {};
    const metrics = Array.isArray(settings.overviewMetrics) && settings.overviewMetrics.length
      ? settings.overviewMetrics
      : ['tps', 'ttft', 'avgTps', 'stepCost'];
    const kpiSpans = (settings && settings.kpiSpans) || {};
    const hasSpan2 = metrics.some((id) => Number(kpiSpans[id]) === 2);

    const colsCls = !hasSpan2 && metrics.length <= 3 ? ' cols-' + metrics.length : '';
    const kpiHtml = metrics.map((id) => {
      const m = buildMetricCard(id, telemetry);
      const spanCls = Number(kpiSpans[id]) === 2 ? ' is-span-2' : '';
      const st = m.color ? ' style="color:' + esc(m.color) + '"' : '';
      return (
        '<div class="cx-kpi-cell' + spanCls + '" title="' + esc(m.tip) + '">' +
        '<span class="cx-kpi-label">' + esc(m.label) + '</span>' +
        '<div class="cx-kpi-val-line">' +
        '<span class="cx-kpi-num ' + m.cls + '"' + st + '>' + esc(m.num) + '</span>' +
        (m.unit ? '<span class="cx-kpi-unit">' + esc(m.unit) + '</span>' : '') +
        '</div>' +
        '</div>'
      );
    }).join('');

    // Prompt Cache Alert Banner inside Overview (always visible if triggered)
    const cacheBannerHtml = buildCacheBannerHtml(telemetry);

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
      return '<div class="cx-stack-seg" style="width:' + w.toFixed(2) + '%;background:var(' + ch.colorVar + ')" title="' + esc(ch.label) + ': ' + esc(fmtTokens(ch.tokens, settings)) + ' (' + esc(fmtPct(ch.percentOfUsed, 1)) + ')"></div>';
    }).join('');

    const legendBlock = channels.length
      ? renderContextLegendHtml(channels, settings)
      : '<div class="cx-empty" style="padding:8px 0">暂无上下文明细</div>';

    const pcs = getLivePromptCacheState(conv, settings);
    let ttlBadgeHtml = '';
    if (settings.promptCacheAlertEnabled && pcs.status !== 'idle') {
      const bCls = pcs.status === 'expired' ? 'is-danger' : pcs.status === 'warning' ? 'is-warn' : 'is-ok';
      ttlBadgeHtml = ' <span class="cx-badge ' + bCls + '" data-live-ttl>缓存 TTL ' + esc(fmtRemainingTtl(pcs.remainingMs)) + '</span>';
    }

    // Quota Pools Card (1:1 Aligned with Antigravity `可用额度` + clickable `?` 实测倍率预估浮窗 + In-Track Pace Marker)
    const isRemainingMode = settings.quotaDisplayMode === 'remaining';
    const runningCount = Number(telemetry && telemetry.runningCount) || 0;
    const cyc = rl && rl.cycleStats;
    const est = rl && rl.rateEstimate;
    const paceAll = rl && rl.pace;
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
          (Number(eqFull5hTokens) > 0 ? '<span class="cx-qr-eq-tok">· ' + esc(fmtTokens(eqFull5hTokens, settings)) + '</span>' : '') +
          '</div>'
        );
      }
      if (eqFullWeeklyUsd != null && Number(eqFullWeeklyUsd) > 0) {
        eqCells.push(
          '<div class="cx-qr-eq-cell">' +
          '<span class="cx-qr-eq-k">周限</span>' +
          '<span class="cx-qr-eq-v">≈ ' + esc(fmtRateEqVal(eqFullWeeklyUsd)) + '</span>' +
          (Number(eqFullWeeklyTokens) > 0 ? '<span class="cx-qr-eq-tok">· ' + esc(fmtTokens(eqFullWeeklyTokens, settings)) + '</span>' : '') +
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
      const renderQuotaPool = (title, bucket, cycleData, eqUsdEst, eqTokEst, pace, isWeekly) => {
        if (!bucket) return '';
        const used = Number(bucket.usedPercent) || 0;
        const rem = Number(bucket.remainingPercent) || Math.max(0, 100 - used);
        const displayPct = isRemainingMode ? rem : used;
        const pctStr = (+displayPct).toFixed(displayPct % 1 === 0 ? 0 : 1) + '%';
        const barW = Math.min(100, Math.max(0, displayPct));
        const rsvW = !isRemainingMode && runningCount > 0 && barW < 99
          ? Math.min(100 - barW, Math.max(1.4, runningCount * 1.6))
          : 0;
        const qColor = evalThresholdColor('quota', used, settings);
        const fillStyle = 'width:' + barW.toFixed(1) + '%' + (qColor ? ';background:' + qColor : '');
        const inlineUsage = cycleData
          ? '· ' + fmtTokens(cycleData.totalTokens, settings) + ' (' + fmtCost(cycleData.costUsd, settings) + ')'
          : '';
        const fullRefUsd = eqUsdEst ?? (cycleData && cycleData.eqFullUsd);
        const fullRefTok = eqTokEst ?? (cycleData && cycleData.eqFullTokens);
        const fullCapStr = fullRefUsd > 0
          ? ' · 满池约 ' + fmtRateEqVal(fullRefUsd) + (fullRefTok > 0 ? ' (' + fmtTokens(fullRefTok, settings) + ')' : '')
          : '';
        let usageTip = cycleData
          ? title + ' 周期累计：' + fmtTokens(cycleData.totalTokens, settings) + ' Tokens · ' + fmtCost(cycleData.costUsd, settings) + ' (' + cycleData.steps + ' 步)' + fullCapStr
          : '';
        if (pace && pace.overPace && pace.depleteInMs) {
          usageTip += ' · 速率超前：约 ' + fmtEtaDuration(pace.depleteInMs) + ' 耗尽';
          if (pace.earlyByMs) usageTip += '（早于重置 ' + fmtEtaDuration(pace.earlyByMs) + '）';
        }
        const rst = fmtResetDisplay(bucket.resetsAt, settings);
        const paceBadge = pace && pace.overPace && settings.quotaPaceMarker !== 'off' && pace.earlyByMs
          ? ' <span class="cx-badge is-warn" style="height:17px;font-size:10px" title="按当前消耗速率，可能早于重置 ' + esc(fmtEtaDuration(pace.earlyByMs)) + ' 耗尽">早耗 ' + esc(fmtEtaDuration(pace.earlyByMs)) + '</span>'
          : '';
        const metaStr = rst.text + ' · ' + (isRemainingMode ? '剩余 ' : '已用 ') + pctStr;
        return (
          '<div class="cx-quota-row">' +
          '<div class="cx-quota-head">' +
          '<span class="cx-quota-left" title="' + esc(usageTip) + '"><span class="cx-quota-title">' + esc(title) + '</span>' +
          (inlineUsage ? '<span class="cx-quota-inline-usage">' + esc(inlineUsage) + '</span>' : '') + paceBadge + '</span>' +
          '<span class="cx-quota-meta" title="' + esc(rst.tip) + '">' + esc(metaStr) + '</span>' +
          '</div>' +
          '<div class="cx-progress-track">' +
          '<div class="cx-progress-fill' + (rsvW > 0 ? ' has-reserved' : '') + '" style="' + fillStyle + '"></div>' +
          (rsvW > 0 ? '<div class="cx-progress-reserved" style="width:' + rsvW.toFixed(1) + '%" title="当前有 ' + runningCount + ' 个活跃会话正在消耗配额"></div>' : '') +
          renderPaceMarkerHtml(pace, isWeekly, isRemainingMode, settings) +
          '</div>' +
          '</div>'
        );
      };

      const resetHint = rl.primary && rl.primary.resetsAt ? '5h 重置 ' + fmtResetClock(rl.primary.resetsAt) : '';
      quotaBody =
        renderQuotaPool('5h (Codex)', rl.primary, cyc && cyc.primary5h, est && est.eqFull5hUsd, est && est.eqFull5hTokens, paceAll && paceAll.primary, false) +
        renderQuotaPool('周限 (Codex)', rl.secondary, cyc && cyc.weekly, est && est.eqFullWeeklyUsd, est && est.eqFullWeeklyTokens, paceAll && paceAll.secondary, true) +
        '<div class="cx-quota-legend">' +
        '<span class="cx-q-legend-items">' +
        '<span class="cx-q-legend-item"><span class="cx-q-legend-dash"></span>' + (isRemainingMode ? '剩余' : '实占') + '</span>' +
        '<span class="cx-q-legend-item"><span class="cx-q-legend-dash is-reserved"></span>预占</span>' +
        (settings.quotaPaceMarker !== 'off' ? '<span class="cx-q-legend-item"><span style="display:inline-block;width:2px;height:9px;background:var(--metric-warn);border-radius:1px"></span>时间进度线</span>' : '') +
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

    const pendingHintHtml = conv && conv.isPendingNew
      ? '<div class="cx-card" style="padding:8px 11px"><div class="cx-row-between"><span class="cx-card-title">空白新会话（已隔离旧会话指标）</span><span class="cx-badge is-accent">等待首条消息</span></div></div>'
      : '';

    return (
      pendingHintHtml +
      cacheBannerHtml +
      '<div class="cx-kpi-matrix' + colsCls + '">' + kpiHtml + '</div>' +
      '<div class="cx-card">' +
      '<div class="cx-card-head">' +
      '<span class="cx-card-title">上下文窗口构成' + (conv && conv.compactionCount > 0 ? ' <span class="cx-badge is-accent">已压缩 ' + conv.compactionCount + ' 次</span>' : '') + ttlBadgeHtml + '</span>' +
      '<span class="cx-card-sub"><b>' + esc(fmtTokens(ctxUsed, settings)) + '</b> / ' + esc(fmtTokens(ctxLimit, settings)) + ' (' + ctxPct + '%) · 剩余 ' + esc(fmtTokens(ctxRem, settings)) + '</span>' +
      '</div>' +
      agentChips +
      '<div class="cx-stack-bar">' + stackSegments + '</div>' +
      legendBlock +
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

  const renderMemo = {
    heatmap: { key: '', html: '' },
    monthly: { key: '', html: '' },
    radar: { key: '', html: '' },
  };

  function buildHeatmapHtml(heatmap, settings) {
    if (!Array.isArray(heatmap) || heatmap.length === 0) return '<div class="cx-empty">暂无日历热力数据</div>';
    const last = heatmap[heatmap.length - 1];
    const mKey = heatmap.length + ':' + (last ? last.key + ':' + last.totalTokens + ':' + last.steps : '') + ':' + (settings.currency || 'USD') + ':' + (settings.tokenUnitMode || 'si');
    if (renderMemo.heatmap.key === mKey) return renderMemo.heatmap.html;
    const cells = heatmap.map((c) => {
      const tip = c.key + ': ' + fmtTokens(c.totalTokens, settings) + ' Token · ' + fmtCost(c.costUsd, settings) + ' (' + c.steps + ' 步)';
      return '<div class="cx-hm-cell lv-' + c.level + '" title="' + esc(tip) + '"></div>';
    }).join('');
    const html = (
      '<div class="cx-heatmap-grid">' + cells + '</div>' +
      '<div class="cx-row-between" style="font-size:10.5px;color:var(--text-muted)">' +
      '<span>近 14 周每日消耗强度</span>' +
      '<span class="cx-row">少 <span class="cx-swatch" style="background:var(--hm-0)"></span><span class="cx-swatch" style="background:var(--hm-1)"></span><span class="cx-swatch" style="background:var(--hm-2)"></span><span class="cx-swatch" style="background:var(--hm-3)"></span><span class="cx-swatch" style="background:var(--hm-4)"></span> 多</span>' +
      '</div>'
    );
    renderMemo.heatmap = { key: mKey, html };
    return html;
  }

  function buildMonthlyStackedSvg(monthly, settings) {
    if (!Array.isArray(monthly) || monthly.length === 0) return '';
    const last = monthly[monthly.length - 1];
    const mKey = monthly.length + ':' + (last ? last.key + ':' + last.totalTokens + ':' + last.steps : '') + ':' + (settings.currency || 'USD') + ':' + (settings.tokenUnitMode || 'si');
    if (renderMemo.monthly.key === mKey) return renderMemo.monthly.html;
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
      const tip = m.key + ': ' + fmtTokens(m.totalTokens, settings) + ' Token · ' + fmtCost(m.costUsd, settings) + ' (' + m.steps + ' 步)';
      return (
        '<g><title>' + esc(tip) + '</title>' +
        '<rect x="' + x.toFixed(1) + '" y="' + padT + '" width="' + barW + '" height="' + plotH + '" fill="var(--surface-track)" opacity="0.35" rx="3" />' +
        rects +
        '<text x="' + cx.toFixed(1) + '" y="' + (H - 4) + '" text-anchor="middle" fill="var(--text-muted)" font-size="9.5">' + esc(m.label) + '</text>' +
        '</g>'
      );
    }).join('');

    const html = '<svg class="cx-chart-svg" style="height:112px" viewBox="0 0 ' + W + ' ' + H + '">' + bars + '</svg>';
    renderMemo.monthly = { key: mKey, html };
    return html;
  }

  function buildCongestionRadarHtml(radar) {
    if (!radar || !Array.isArray(radar.models) || radar.models.length === 0) {
      return '<div class="cx-empty" style="padding:10px 6px">样本不足（单个模型需至少 2 步有效首字延迟样本后生成 24 小时拥堵雷达）</div>';
    }
    const rKey = radar.models.map((m) => m.id + ':' + m.sampleCount + ':' + m.baselineTtftMs).join('|') + ':' + radar.peakHour + ':' + radar.quietHour;
    if (renderMemo.radar.key === rKey) return renderMemo.radar.html;
    const pad2 = (h) => String(h).padStart(2, '0');
    const rows = radar.models.map((m) => {
      const cells = (m.cells || []).map((c) => {
        const tip = c.steps > 0
          ? pad2(c.hour) + ':00 · P50 ' + fmtSec(c.p50TtftMs) + ' (基准 ' + c.ratio + 'x) · ' + c.steps + ' 步 · 慢首字率 ' + Math.round((c.slowRate || 0) * 100) + '%'
          : pad2(c.hour) + ':00 · 无调用样本';
        return '<div class="cx-radar-cell lv-' + (c.level || 0) + '" title="' + esc(tip) + '"></div>';
      }).join('');
      return (
        '<div class="cx-radar-row">' +
        '<div class="cx-radar-head">' +
        '<span style="font-weight:600">' + esc(m.label) + '</span>' +
        '<span class="cx-card-sub">基准 P50 <b>' + esc(fmtSec(m.baselineTtftMs)) + '</b> · ' + m.sampleCount + ' 步</span>' +
        '</div>' +
        '<div class="cx-radar-grid">' + cells + '</div>' +
        '</div>'
      );
    }).join('');
    const peakStr = radar.peakHour != null ? pad2(radar.peakHour) + ':00' : '--';
    const quietStr = radar.quietHour != null ? pad2(radar.quietHour) + ':00' : '--';
    const html = (
      '<div class="cx-radar-list">' + rows + '</div>' +
      '<div class="cx-radar-axis"><span>00</span><span>06</span><span>12</span><span>18</span><span>23</span></div>' +
      '<div class="cx-row-between" style="font-size:10.5px;color:var(--text-muted)">' +
      '<span>高峰 ' + peakStr + ' · 畅通 ' + quietStr + (radar.overallP50Ms ? ' · 全局 P50 ' + fmtSec(radar.overallP50Ms) : '') + '</span>' +
      '<span class="cx-row">闲 <span class="cx-swatch" style="background:var(--hm-0)"></span><span class="cx-swatch" style="background:color-mix(in srgb,var(--metric-ok) 62%,var(--surface-card))"></span><span class="cx-swatch" style="background:color-mix(in srgb,var(--metric-fast) 70%,var(--surface-card))"></span><span class="cx-swatch" style="background:color-mix(in srgb,var(--metric-warn) 82%,var(--surface-card))"></span><span class="cx-swatch" style="background:var(--metric-danger)"></span> 拥堵</span>' +
      '</div>'
    );
    renderMemo.radar = { key: rKey, html };
    return html;
  }

  // ==================== Shareable Usage / Session Card Generator ====================
  function buildShareCardSvg(kind, telemetry, opts) {
    const settings = (telemetry && telemetry.settings) || {};
    const dark = !opts || opts.theme !== 'light';
    const hidePrivate = !opts || opts.hidePrivate !== false;
    const bg = dark ? '#0f131b' : '#f4f6fa';
    const cardBg = dark ? '#181e29' : '#ffffff';
    const stroke = dark ? 'rgba(255,255,255,0.10)' : 'rgba(15,23,42,0.10)';
    const text1 = dark ? '#f3f6fb' : '#111622';
    const text2 = dark ? '#9aa6ba' : '#526074';
    const accent = dark ? '#60a5fa' : '#2563eb';
    const ok = dark ? '#22c55e' : '#15803d';
    const warn = dark ? '#f59e0b' : '#b45309';
    const W = 680;
    const H = 410;
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const ver = (telemetry && telemetry.version) || '1.5.0';

    if (kind === 'session') {
      const conv = telemetry && telemetry.activeConversation;
      const stepsData = telemetry && telemetry.steps;
      const title = conv ? (hidePrivate ? 'Codex 会话性能卡片（已脱敏）' : conv.title.slice(0, 38)) : '暂无会话';
      const sub = conv
        ? (hidePrivate ? (conv.modelLabel || 'Codex') + ' · ' + (conv.stepCount || 0) + ' 步 · ' + ((stepsData && stepsData.totalTurnCount) || 0) + ' 轮'
          : (conv.projectName || '工作区') + ' · ' + (conv.modelLabel || 'Codex') + ' · ' + (conv.stepCount || 0) + ' 步')
        : '';
      const u = (conv && conv.totalUsage) || {};
      const kpis = [
        { k: '会话总 Token', v: fmtTokens(u.totalTokens || 0, settings), c: text1 },
        { k: '估算费用', v: fmtCost(conv && conv.totalCostUsd, settings), c: accent },
        { k: '缓存命中率', v: fmtCacheHit(u.cacheHitRate || 0), c: ok },
        { k: '加权均速 / 首字', v: fmtTps(conv && conv.avgTps) + ' · ' + fmtSec(conv && conv.avgTtftMs), c: warn },
      ];
      const byModels = ((stepsData && stepsData.byModel) || []).slice(0, 4);
      const anom = (stepsData && stepsData.cacheAnomalySummary) || { totalCount: 0, totalExtraCostUsd: 0 };
      const kpiSvg = kpis.map((kp, i) => {
        const x = 24 + (i % 2) * 320;
        const y = 96 + Math.floor(i / 2) * 72;
        return (
          '<rect x="' + x + '" y="' + y + '" width="308" height="60" rx="10" fill="' + cardBg + '" stroke="' + stroke + '" />' +
          '<text x="' + (x + 14) + '" y="' + (y + 22) + '" fill="' + text2 + '" font-size="12" font-family="sans-serif">' + esc(kp.k) + '</text>' +
          '<text x="' + (x + 14) + '" y="' + (y + 46) + '" fill="' + kp.c + '" font-size="20" font-weight="700" font-family="monospace">' + esc(kp.v) + '</text>'
        );
      }).join('');
      const modelSvg = byModels.map((m, i) => {
        const y = 266 + i * 24;
        return (
          '<text x="36" y="' + y + '" fill="' + text1 + '" font-size="12.5" font-weight="600" font-family="sans-serif">' + esc(m.modelLabel) + '</text>' +
          '<text x="644" y="' + y + '" text-anchor="end" fill="' + text2 + '" font-size="12" font-family="monospace">' +
          esc(m.steps + ' 步 · ' + fmtTokens(m.totalTokens, settings) + ' · ' + fmtCost(m.costUsd, settings) + ' · ' + fmtCacheHit(m.cacheHitRate)) +
          '</text>'
        );
      }).join('');
      return (
        '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '">' +
        '<rect width="' + W + '" height="' + H + '" rx="16" fill="' + bg + '" />' +
        '<text x="24" y="42" fill="' + text1 + '" font-size="20" font-weight="700" font-family="sans-serif">' + esc(title) + '</text>' +
        '<text x="24" y="66" fill="' + text2 + '" font-size="13" font-family="sans-serif">' + esc(sub) + '</text>' +
        '<rect x="536" y="24" width="120" height="24" rx="12" fill="' + accent + '" fill-opacity="0.16" />' +
        '<text x="596" y="40" text-anchor="middle" fill="' + accent + '" font-size="11.5" font-weight="600" font-family="sans-serif">Codex Monitor</text>' +
        kpiSvg +
        '<rect x="24" y="242" width="632" height="122" rx="10" fill="' + cardBg + '" stroke="' + stroke + '" />' +
        (modelSvg || '<text x="36" y="274" fill="' + text2 + '" font-size="12" font-family="sans-serif">暂无分模型统计</text>') +
        '<text x="24" y="388" fill="' + text2 + '" font-size="11" font-family="sans-serif">' +
        esc('缓存异常 ' + anom.totalCount + ' 步 (多花 ' + fmtCost(anom.totalExtraCostUsd, settings) + ') · 上下文 ' + Math.round(((conv && conv.context && conv.context.ratio) || 0) * 100) + '%') +
        '</text>' +
        '<text x="656" y="388" text-anchor="end" fill="' + text2 + '" font-size="11" font-family="monospace">' + esc('v' + ver + ' · ' + stamp) + '</text>' +
        '</svg>'
      );
    }

    // Usage Summary Card
    const an = telemetry && telemetry.analytics;
    const s = (an && an.summary) || {};
    const rl = telemetry && telemetry.rateLimits;
    const rangeMap = { today: '今天', '1d': '近 24 小时', '7d': '近 7 天', '14d': '近 14 天', '30d': '近 30 天', all: '全部历史' };
    const rangeLabel = rangeMap[an && an.range] || (an && an.range) || '7d';
    const kpis = [
      { k: '区间总 Token', v: fmtTokens(s.totalTokens || 0, settings), c: text1 },
      { k: '估算总费用', v: fmtCost(s.costUsd || 0, settings), c: accent },
      { k: '缓存命中 / 已省', v: fmtCacheHit(s.cacheHitRate || 0) + ' · ' + fmtCost(s.cacheSavedUsd || 0, settings), c: ok },
      { k: '加权均速 / 首字', v: fmtTps(s.avgTps) + ' · ' + fmtSec(s.avgTtftMs), c: warn },
    ];
    const kpiSvg = kpis.map((kp, i) => {
      const x = 24 + (i % 2) * 320;
      const y = 94 + Math.floor(i / 2) * 70;
      return (
        '<rect x="' + x + '" y="' + y + '" width="308" height="58" rx="10" fill="' + cardBg + '" stroke="' + stroke + '" />' +
        '<text x="' + (x + 14) + '" y="' + (y + 21) + '" fill="' + text2 + '" font-size="12" font-family="sans-serif">' + esc(kp.k) + '</text>' +
        '<text x="' + (x + 14) + '" y="' + (y + 44) + '" fill="' + kp.c + '" font-size="19" font-weight="700" font-family="monospace">' + esc(kp.v) + '</text>'
      );
    }).join('');
    const topModels = ((an && an.models) || []).slice(0, 4);
    const modelSvg = topModels.map((m, i) => {
      const y = 266 + i * 24;
      const share = Math.round((m.share || 0) * 100);
      return (
        '<text x="36" y="' + y + '" fill="' + text1 + '" font-size="12.5" font-weight="600" font-family="sans-serif">' + esc(m.label) + '</text>' +
        '<text x="644" y="' + y + '" text-anchor="end" fill="' + text2 + '" font-size="12" font-family="monospace">' +
        esc(fmtTokens(m.totalTokens, settings) + ' · ' + fmtCost(m.costUsd, settings) + ' · ' + share + '%') +
        '</text>'
      );
    }).join('');
    const quotaNote = rl && rl.primary
      ? '5h 已用 ' + rl.primary.usedPercent + '%' + (rl.secondary ? ' · 周限已用 ' + rl.secondary.usedPercent + '%' : '')
      : (s.sessionCount || 0) + ' 会话 · ' + (s.stepCount || 0) + ' 步';
    return (
      '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '">' +
      '<rect width="' + W + '" height="' + H + '" rx="16" fill="' + bg + '" />' +
      '<text x="24" y="42" fill="' + text1 + '" font-size="20" font-weight="700" font-family="sans-serif">Codex 用量统计摘要 · ' + esc(rangeLabel) + '</text>' +
      '<text x="24" y="66" fill="' + text2 + '" font-size="13" font-family="sans-serif">' +
      esc((s.sessionCount || 0) + ' 个会话 · ' + (s.stepCount || 0) + ' 次调用 · ' + (hidePrivate ? '工作区与标题已脱敏' : '含完整本地统计')) +
      '</text>' +
      '<rect x="524" y="24" width="132" height="24" rx="12" fill="' + accent + '" fill-opacity="0.16" />' +
      '<text x="590" y="40" text-anchor="middle" fill="' + accent + '" font-size="11.5" font-weight="600" font-family="sans-serif">Codex Monitor</text>' +
      kpiSvg +
      '<rect x="24" y="240" width="632" height="124" rx="10" fill="' + cardBg + '" stroke="' + stroke + '" />' +
      (modelSvg || '<text x="36" y="274" fill="' + text2 + '" font-size="12" font-family="sans-serif">该时间窗内暂无模型数据</text>') +
      '<text x="24" y="388" fill="' + text2 + '" font-size="11" font-family="sans-serif">' + esc(quotaNote) + '</text>' +
      '<text x="656" y="388" text-anchor="end" fill="' + text2 + '" font-size="11" font-family="monospace">' + esc('v' + ver + ' · ' + stamp) + '</text>' +
      '</svg>'
    );
  }

  function svgToPngBlob(svgStr, scale) {
    const k = scale || 2;
    return new Promise((resolve, reject) => {
      const svgBlob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(svgBlob);
      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = (img.naturalWidth || 680) * k;
          canvas.height = (img.naturalHeight || 410) * k;
          const ctx = canvas.getContext('2d');
          ctx.scale(k, k);
          ctx.drawImage(img, 0, 0);
          URL.revokeObjectURL(url);
          canvas.toBlob((blob) => {
            if (blob) resolve(blob);
            else reject(new Error('PNG conversion failed'));
          }, 'image/png');
        } catch (err) {
          URL.revokeObjectURL(url);
          reject(err);
        }
      };
      img.onerror = (err) => {
        URL.revokeObjectURL(url);
        reject(err);
      };
      img.src = url;
    });
  }

  function renderShareModalHtml(telemetry) {
    if (!state.shareModal) return '';
    const m = state.shareModal;
    const svg = buildShareCardSvg(m.kind, telemetry, m);
    const title = m.kind === 'session' ? '导出会话性能卡片' : '导出用量统计分享卡片';
    return (
      '<div class="cx-modal-backdrop" data-share-backdrop>' +
      '<div class="cx-modal-box" role="dialog" aria-label="' + esc(title) + '">' +
      '<div class="cx-row-between">' +
      '<span class="cx-card-title" style="font-size:14px">' + esc(title) + '</span>' +
      '<button type="button" class="cx-icon-btn" data-share-close title="关闭">✕</button>' +
      '</div>' +
      '<div class="cx-row-between" style="flex-wrap:wrap">' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + (m.theme === 'dark' ? ' is-active' : '') + '" data-share-theme="dark">深色卡片</button>' +
      '<button type="button" class="cx-seg-btn' + (m.theme === 'light' ? ' is-active' : '') + '" data-share-theme="light">浅色卡片</button>' +
      '</div>' +
      '<label class="cx-row" style="font-size:12px;cursor:pointer"><input type="checkbox" data-share-privacy' + (m.hidePrivate ? ' checked' : '') + ' /><span>隐藏项目与标题（默认脱敏）</span></label>' +
      '</div>' +
      '<div class="cx-share-preview">' + svg + '</div>' +
      '<div class="cx-row-between">' +
      '<span class="cx-card-sub">本地离线渲染 · 2x Retina 清晰度</span>' +
      '<div class="cx-row">' +
      '<button type="button" class="cx-btn" data-share-action="copy-png">复制图片 (PNG)</button>' +
      '<button type="button" class="cx-btn" data-share-action="download-png">下载 2x PNG</button>' +
      '<button type="button" class="cx-btn" data-share-action="download-svg">下载 SVG</button>' +
      '</div>' +
      '</div>' +
      '</div>' +
      '</div>'
    );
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
    const visibleModules = Array.isArray(settings.analyticsModules)
      ? settings.analyticsModules
      : ['summary', 'tokenBar', 'trend', 'congestion', 'rankings', 'sources', 'monthly'];

    const renderModule = (modId) => {
      if (modId === 'summary') {
        return (
          '<div class="cx-kpi-grid">' +
          '<div class="cx-kpi"><span class="cx-kpi-label">区间总 Token</span><span class="cx-kpi-val">' + esc(fmtTokens(s.totalTokens, settings)) + '</span><span class="cx-kpi-meta">' + s.sessionCount + ' 会话 · ' + s.stepCount + ' 步</span></div>' +
          '<div class="cx-kpi"><span class="cx-kpi-label">估算总费用</span><span class="cx-kpi-val is-accent">' + esc(fmtCost(s.costUsd, settings)) + '</span><span class="cx-kpi-meta">缓存已省 ' + esc(fmtCost(s.cacheSavedUsd, settings)) + '</span></div>' +
          '<div class="cx-kpi"><span class="cx-kpi-label">缓存命中率</span><span class="cx-kpi-val" style="color:' + esc(evalThresholdColor('cache', (s.cacheHitRate || 0) * 100, settings) || 'var(--metric-ok)') + '">' + esc(fmtCacheHit(s.cacheHitRate)) + '</span><span class="cx-kpi-meta">新输入 ' + esc(fmtTokens(s.uncachedInputTokens, settings)) + '</span></div>' +
          '<div class="cx-kpi"><span class="cx-kpi-label">加权均速</span><span class="cx-kpi-val">' + esc(fmtTps(s.avgTps)) + '</span><span class="cx-kpi-meta">平均首字 ' + esc(fmtSec(s.avgTtftMs)) + '</span></div>' +
          '</div>'
        );
      }
      if (modId === 'tokenBar') {
        return (
          '<div class="cx-card">' +
          '<div class="cx-card-head"><span class="cx-card-title">Token 四段构成</span><span class="cx-card-sub">输出 ' + esc(fmtTokens(s.outputTokens, settings)) + ' (思 ' + esc(fmtTokens(s.reasoningTokens, settings)) + ' / 文 ' + esc(fmtTokens(s.textTokens, settings)) + ')</span></div>' +
          renderFourSegmentBar(s.uncachedInputTokens, s.cachedInputTokens, s.reasoningTokens, s.textTokens, false) +
          '<div class="cx-legend-inline">' +
          '<span class="cx-row"><span class="cx-swatch" style="background:var(--seg-new)"></span>新输入 ' + esc(fmtTokens(s.uncachedInputTokens, settings)) + '</span>' +
          '<span class="cx-row"><span class="cx-swatch" style="background:var(--seg-cache)"></span>缓存 ' + esc(fmtTokens(s.cachedInputTokens, settings)) + '</span>' +
          '<span class="cx-row"><span class="cx-swatch" style="background:var(--seg-think)"></span>思考 ' + esc(fmtTokens(s.reasoningTokens, settings)) + '</span>' +
          '<span class="cx-row"><span class="cx-swatch" style="background:var(--seg-text)"></span>正文 ' + esc(fmtTokens(s.textTokens, settings)) + '</span>' +
          '</div>' +
          '</div>'
        );
      }
      if (modId === 'trend') {
        return (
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
          '</div>'
        );
      }
      if (modId === 'congestion') {
        return (
          '<div class="cx-card">' +
          '<div class="cx-card-head"><span class="cx-card-title">分模型 24 小时拥堵雷达</span><span class="cx-card-sub">按模型 P50 首字延迟基线对比</span></div>' +
          buildCongestionRadarHtml(an.congestionRadar) +
          '</div>'
        );
      }
      if (modId === 'rankings') {
        const fullList = state.rankMode === 'projects' ? (an.projects || []) : state.rankMode === 'sessions' ? (an.sessions || []) : (an.models || []);
        const canCollapse = state.rankMode === 'models' && fullList.length > 5;
        const list = canCollapse && !state.modelsExpanded ? fullList.slice(0, 5) : fullList;
        const rankHtml = list.length
          ? list.map((item) => {
              const pct = Math.max(1, Math.round((item.share || 0) * 100));
              const clickAttr = state.rankMode === 'sessions' ? ' data-select-session="' + esc(item.id) + '"' : '';
              const metaLeft = state.rankMode === 'models'
                ? item.steps + ' 步 · 均速 ' + fmtTps(item.avgTps) + ' · 缓存 ' + fmtCacheHit(item.cacheHitRate)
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
                '<span style="font-family:var(--font-mono);font-size:11.5px;white-space:nowrap"><b>' + esc(fmtTokens(item.totalTokens, settings)) + '</b> · ' + esc(fmtCost(item.costUsd, settings)) + '</span>' +
                '</div>' +
                barHtml +
                '<div class="cx-rank-meta"><span>' + metaLeft + '</span><span>输出 ' + esc(fmtTokens(item.outputTokens, settings)) + ' · ' + pct + '%</span></div>' +
                '</div>'
              );
            }).join('')
          : '<div class="cx-empty">该时间范围内暂无排行数据</div>';
        const toggleBtn = canCollapse
          ? '<button type="button" class="cx-btn" style="height:26px;font-size:11px;justify-content:center" data-toggle-models-expand>' +
            (state.modelsExpanded ? '收起模型列表' : '展开全部 (' + fullList.length + ' 个模型)') + '</button>'
          : '';
        return (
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
          toggleBtn +
          '</div>'
        );
      }
      if (modId === 'sources') {
        if (!(an.sources || []).length) return '';
        return (
          '<div class="cx-card">' +
          '<div class="cx-card-head"><span class="cx-card-title">客户端来源分布</span><span class="cx-card-sub">' + an.sources.length + ' 类来源</span></div>' +
          '<div class="cx-rank-list">' + an.sources.map((src) => {
            const pct = Math.max(1, Math.round((src.share || 0) * 100));
            return (
              '<div class="cx-rank-item">' +
              '<div class="cx-rank-top"><span class="cx-rank-name">' + esc(src.label) + '</span><span style="font-family:var(--font-mono);font-size:11px">' + esc(fmtTokens(src.totalTokens, settings)) + ' · ' + esc(fmtCost(src.costUsd, settings)) + ' (' + pct + '%)</span></div>' +
              '<div class="cx-progress-track" style="height:4px"><div class="cx-progress-fill" style="width:' + pct + '%"></div></div>' +
              '</div>'
            );
          }).join('') + '</div></div>'
        );
      }
      if (modId === 'monthly') {
        if (!(an.monthly || []).length) return '';
        return (
          '<div class="cx-card">' +
          '<div class="cx-card-head"><span class="cx-card-title">按月细分 (近 12 个月)</span><span class="cx-card-sub">四段堆叠 Token</span></div>' +
          buildMonthlyStackedSvg(an.monthly, settings) +
          '</div>'
        );
      }
      return '';
    };

    const bodyHtml = visibleModules.length
      ? visibleModules.map(renderModule).filter(Boolean).join('')
      : '<div class="cx-empty">所有统计模块均已隐藏，可在「偏好设置 → 用量统计模块编排」中恢复显示</div>';

    return (
      '<div class="cx-row-between" style="flex-wrap:wrap">' +
      '<div class="cx-seg-bar">' + rangeHtml + '</div>' +
      '<div class="cx-row">' +
      '<button type="button" class="cx-btn" style="height:26px;font-size:11px" data-open-share="usage">分享卡片</button>' +
      '<button type="button" class="cx-btn" style="height:26px;font-size:11px" data-copy-md>复制 Markdown</button>' +
      '</div>' +
      '</div>' +
      bodyHtml
    );
  }

  // ==================== View 3: Steps Detail, By-Turn Rollup & Session Summary ====================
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

    const showTimeCol = Boolean(settings.showTimeColumn);
    const compactIdx = Boolean(settings.stepIndexCompact);
    const compactTime = Boolean(settings.stepTimeCompact);
    const totalTurns = Number(stepsData.totalTurnCount || (stepsData.turns ? stepsData.turns.length : 0));

    const subHeader =
      '<div class="cx-row-between" style="flex-wrap:wrap">' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + (state.stepsSubView === 'steps' ? ' is-active' : '') + '" data-steps-view="steps">按步 (' + stepsData.totalStepCount + ')</button>' +
      '<button type="button" class="cx-seg-btn' + (state.stepsSubView === 'turns' ? ' is-active' : '') + '" data-steps-view="turns">按轮次 (' + totalTurns + ')</button>' +
      '<button type="button" class="cx-seg-btn' + (state.stepsSubView === 'models' ? ' is-active' : '') + '" data-steps-view="models">按模型 (' + stepsData.byModel.length + ')</button>' +
      '</div>' +
      '<div class="cx-row">' +
      '<input type="search" class="cx-input" style="width:148px" placeholder="筛选模型 / 提示词…" value="' + esc(state.stepsSearch) + '" data-steps-search />' +
      '<button type="button" class="cx-btn" style="height:28px;font-size:11px;padding:0 8px" data-open-share="session" title="导出当前会话性能卡片">分享卡</button>' +
      '</div>' +
      '</div>';

    if (state.stepsSubView === 'models') {
      const modelCards = (stepsData.byModel || []).map((m) => {
        const spColor = m.avgTps > 0 ? evalThresholdColor('speed', m.avgTps, settings) : '';
        return (
          '<div class="cx-rank-item">' +
          '<div class="cx-rank-top"><b>' + esc(m.modelLabel) + '</b><span style="font-family:var(--font-mono);font-size:11.5px">' + m.steps + ' 步 · ' + esc(fmtCost(m.costUsd, settings)) + '</span></div>' +
          renderFourSegmentBar(m.uncachedInputTokens, m.cachedInputTokens, m.reasoningTokens, m.textTokens, true) +
          '<div class="cx-rank-meta">' +
          '<span>均速 <b' + (spColor ? ' style="color:' + esc(spColor) + '"' : '') + '>' + esc(fmtTps(m.avgTps)) + '</b> · 均首字 ' + esc(fmtSec(m.avgTtftMs)) + ' · 缓存 ' + esc(fmtCacheHit(m.cacheHitRate)) + (m.cacheAnomalyCount > 0 ? ' · 异常 ' + m.cacheAnomalyCount : '') + '</span>' +
          '<span>输出 ' + esc(fmtTokens(m.outputTokens, settings)) + ' (思 ' + esc(fmtTokens(m.reasoningTokens, settings)) + ')</span>' +
          '</div>' +
          '</div>'
        );
      }).join('');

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

    const q = state.stepsSearch.trim().toLowerCase();

    if (state.stepsSubView === 'turns') {
      const stepsByIdx = new Map((stepsData.items || []).map((st) => [st.displayIndex, st]));
      const turns = (stepsData.turns || []).filter((tr) => {
        if (!q) return true;
        const hay = (String(tr.userPrompt || '') + ' ' + String(tr.modelLabel || '') + ' #' + tr.turnIndex).toLowerCase();
        return hay.includes(q);
      });

      const turnCards = turns.map((tr) => {
        const isOpen = state.expandedTurns.has(tr.turnKey);
        const badges = [];
        if (tr.hasCompaction) badges.push('<span class="cx-badge is-accent" style="height:18px;font-size:10px">压缩</span>');
        if (tr.cacheAnomalyCount > 0) badges.push('<span class="cx-badge is-warn" style="height:18px;font-size:10px">缓存异常 ×' + tr.cacheAnomalyCount + '</span>');
        if (tr.slowTtftCount > 0) badges.push('<span class="cx-badge is-danger" style="height:18px;font-size:10px">慢首字 ×' + tr.slowTtftCount + '</span>');
        if (tr.hasSubagent) badges.push('<span class="cx-badge" style="height:18px;font-size:10px">子代理</span>');
        const deltaStr = fmtSignedTokens(tr.netContextDelta, settings);
        const deltaColor = tr.netContextDelta < 0 ? 'var(--accent-primary)' : tr.netContextDelta > 20000 ? 'var(--metric-warn)' : 'var(--text-secondary)';
        let bodyHtml = '';
        if (isOpen) {
          const childSteps = (tr.stepDisplayIndices || []).map((idx) => stepsByIdx.get(idx)).filter(Boolean);
          const miniRows = childSteps.map((s) => {
            const cm = s.cacheMiss ? CACHE_MISS_SHORT[s.cacheMiss.cause] : null;
            return (
              '<tr>' +
              '<td class="num">' + (compactIdx ? s.displayIndex : '#' + s.displayIndex) + '</td>' +
              '<td>' + esc(s.modelLabel || s.model) + '</td>' +
              '<td class="num" style="color:' + esc(s.tps > 0 ? evalThresholdColor('speed', s.tps, settings) : '') + '">' + esc(fmtTps(s.tps)) + '</td>' +
              '<td class="num">' + esc(fmtSec(s.ttftMs)) + '</td>' +
              '<td class="num">' + esc(fmtCacheHit(s.cacheHitRate)) + (cm ? '<span class="cx-cause-tag ' + cm.cls + '">' + esc(cm.tag) + '</span>' : '') + '</td>' +
              '<td class="num">' + esc(fmtTokens(s.outputTokens, settings)) + '</td>' +
              '<td class="num">' + esc(fmtCost(s.costUsd, settings)) + '</td>' +
              '</tr>'
            );
          }).join('');
          bodyHtml =
            '<div class="cx-turn-body">' +
            '<table class="cx-table"><thead><tr><th class="num">步</th><th>模型</th><th class="num">速率</th><th class="num">首字</th><th class="num">缓存</th><th class="num">输出</th><th class="num">费用</th></tr></thead>' +
            '<tbody>' + (miniRows || '<tr><td colspan="7" class="cx-empty">步骤超出最近 300 步明细缓存</td></tr>') + '</tbody></table>' +
            '</div>';
        }
        return (
          '<div class="cx-turn-card">' +
          '<div class="cx-turn-head" data-toggle-turn="' + esc(tr.turnKey) + '">' +
          '<div class="cx-turn-top">' +
          '<span style="color:var(--text-muted);font-size:11px;flex-shrink:0">' + (isOpen ? '▾' : '▸') + ' #' + tr.turnIndex + '</span>' +
          '<span class="cx-turn-prompt" title="' + esc(tr.userPrompt || '') + '">' + esc(tr.userPrompt || '(无用户提问文本)') + '</span>' +
          '<span style="font-family:var(--font-mono);font-size:11.5px;white-space:nowrap"><b>' + tr.stepCount + ' 步</b> · ' + esc(fmtCost(tr.costUsd, settings)) + '</span>' +
          '</div>' +
          '<div class="cx-rank-meta">' +
          '<span class="cx-row" style="flex-wrap:wrap">' +
          '<span>耗时 ' + esc(fmtDuration(tr.elapsedMs)) + '</span>' +
          '<span>· 上下文 <b style="color:' + deltaColor + '">' + esc(deltaStr) + '</b></span>' +
          '<span>· 缓存 ' + esc(fmtCacheHit(tr.cacheHitRate)) + '</span>' +
          badges.join('') +
          '</span>' +
          '<span>输出 ' + esc(fmtTokens(tr.outputTokens, settings)) + '</span>' +
          '</div>' +
          '</div>' +
          bodyHtml +
          '</div>'
        );
      }).join('');

      return (
        subHeader +
        '<div class="cx-turn-list">' + (turnCards || '<div class="cx-empty">没有符合筛选条件的对话轮次</div>') + '</div>'
      );
    }

    const qCounts = stepsData.quickFilterCounts || {};
    const ttftWarnSec = getThresholds(settings).ttft.warnAboveSec;
    const filters = [
      { id: 'all', label: '全部', cnt: qCounts.all ?? stepsData.totalStepCount },
      { id: 'cacheAnomaly', label: '缓存异常', cnt: qCounts.cacheAnomaly || 0 },
      { id: 'slowTtft', label: '慢首字 >' + ttftWarnSec + 's', cnt: qCounts.slowTtft || 0 },
      { id: 'highOut', label: '高输出 >2K', cnt: qCounts.highOut || 0 },
      { id: 'reasoning', label: '含思考', cnt: qCounts.reasoning || 0 },
      { id: 'compaction', label: '压缩步', cnt: qCounts.compaction || 0 },
      { id: 'subagent', label: '子代理', cnt: qCounts.subagent || 0 },
    ];
    const filterHtml = '<div class="cx-chip-row">' + filters.map((f) => (
      '<button type="button" class="cx-chip' + (state.stepsFilter === f.id ? ' is-active' : '') + '" data-steps-filter="' + f.id + '">' +
      f.label + (f.cnt > 0 ? ' <span class="cx-chip-cnt">' + f.cnt + '</span>' : '') + '</button>'
    )).join('') + '</div>';

    const anom = stepsData.cacheAnomalySummary;
    const anomalyStripHtml = anom && anom.totalCount > 0
      ? '<div class="cx-anomaly-strip">' +
        '<span>⚡ 检测到 <b>' + anom.totalCount + '</b> 步缓存突降 · 额外未命中 <b>' + esc(fmtTokens(anom.totalMissedTokens, settings)) + '</b> · 约多花 <b>' + esc(fmtCost(anom.totalExtraCostUsd, settings)) + '</b></span>' +
        '<button type="button" class="cx-mini-btn" data-steps-filter="' + (state.stepsFilter === 'cacheAnomaly' ? 'all' : 'cacheAnomaly') + '">' + (state.stepsFilter === 'cacheAnomaly' ? '显示全部' : '只看异常') + '</button>' +
        '</div>'
      : '';

    const ttftWarnMs = ttftWarnSec * 1000;
    let list = (stepsData.items || []).filter((s) => {
      if (state.stepsFilter === 'slowTtft' && !(s.ttftMs != null && s.ttftMs > ttftWarnMs)) return false;
      if (state.stepsFilter === 'cacheAnomaly' && !s.cacheMiss) return false;
      if (state.stepsFilter === 'highOut' && !(s.outputTokens > 2000)) return false;
      if (state.stepsFilter === 'reasoning' && !(s.reasoningTokens > 0)) return false;
      if (state.stepsFilter === 'compaction' && !s.isCompaction) return false;
      if (state.stepsFilter === 'subagent' && !s.isSubagent) return false;
      if (q) {
        const hay = (String(s.modelLabel || '') + ' ' + String(s.model || '') + ' ' + String(s.agentLabel || '') + ' ' + String(s.turnPrompt || '') + ' ' + String(s.cacheMiss ? s.cacheMiss.label : '')).toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const sortKey = state.stepsSortKey;
    const dir = state.stepsSortDir === 'asc' ? 1 : -1;
    list = [...list].sort((a, b) => ((Number(a[sortKey] ?? -1) - Number(b[sortKey] ?? -1)) * dir));

    const sortArrow = (k) => (state.stepsSortKey === k ? (state.stepsSortDir === 'asc' ? ' ↑' : ' ↓') : '');
    const tokHead = tokenFormatHeader(settings.tokenFormat);
    const colCount = showTimeCol ? 8 : 7;

    const rowsHtml = list.slice(0, 150).map((s) => {
      const tokText = formatStepTokenCombo(s, settings.tokenFormat);
      const turnInfo = s.turnPrompt ? '轮次 #' + (s.turnGroupIndex || 1) + ' 提问：' + s.turnPrompt + '&#10;' : '';
      const missInfo = s.cacheMiss
        ? '缓存异常：' + s.cacheMiss.label + '（未命中 ' + fmtTokens(s.cacheMiss.missedTokens, settings) + ' · 多花约 ' + fmtCost(s.cacheMiss.extraCostUsd, settings) + ' · 间隔 ' + s.cacheMiss.gapSec + 's）&#10;'
        : '';
      const tip = turnInfo + missInfo +
        '步骤 #' + s.displayIndex + ' (' + fmtTimeHms(s.timestampMs, false) + ')&#10;' +
        '模型: ' + (s.modelLabel || s.model) + '&#10;' +
        '输入: ' + fmtTokens(s.inputTokens, settings) + ' (缓存 ' + fmtTokens(s.cachedInputTokens, settings) + ', ' + fmtCacheHit(s.cacheHitRate) + ')&#10;' +
        '输出: ' + fmtTokens(s.outputTokens, settings) + ' (思考 ' + fmtTokens(s.reasoningTokens, settings) + ' + 正文 ' + fmtTokens(s.textTokens, settings) + ')&#10;' +
        '首字: ' + fmtDuration(s.ttftMs) + ' · 生成: ' + fmtDuration(s.genDurationMs) + ' · 总耗时: ' + fmtDuration(s.totalDurationMs);

      const classes = [];
      if (s.isCompaction) classes.push('is-compaction');
      if (s.isSubagent) classes.push('is-subagent');
      else if (settings.showTurnRail !== false && s.turnGroupIndex) {
        classes.push(s.turnGroupIndex % 2 === 1 ? 'is-turn-a' : 'is-turn-b');
      }

      const spColor = s.tps > 0 ? evalThresholdColor('speed', s.tps, settings) : '';
      const ttftSec = s.ttftMs != null ? s.ttftMs / 1000 : null;
      const ttftColor = ttftSec != null && ttftSec >= ttftWarnSec ? evalThresholdColor('ttft', ttftSec, settings) : '';
      const cacheColor = s.inputTokens > 0 ? evalThresholdColor('cache', s.cacheHitRate * 100, settings) : '';
      const cmMeta = s.cacheMiss ? (CACHE_MISS_SHORT[s.cacheMiss.cause] || { tag: s.cacheMiss.label, cls: '' }) : null;
      const idxText = (compactIdx ? String(s.displayIndex) : '#' + s.displayIndex) + (s.isCompaction ? '·压' : '');

      return (
        '<tr class="' + classes.join(' ') + '" title="' + esc(tip).replace(/&amp;#10;/g, '&#10;') + '">' +
        '<td class="num">' + idxText + '</td>' +
        (showTimeCol ? '<td>' + esc(fmtTimeHms(s.timestampMs, compactTime)) + '</td>' : '') +
        '<td style="max-width:128px;overflow:hidden;text-overflow:ellipsis">' + esc(s.modelLabel || s.model) + (s.isSubagent ? ' <span class="cx-badge">' + esc(s.agentLabel) + '</span>' : '') + '</td>' +
        '<td class="num" style="font-weight:600' + (spColor ? ';color:' + esc(spColor) : '') + '">' + esc(fmtTps(s.tps)) + '</td>' +
        '<td class="num"' + (ttftColor ? ' style="color:' + esc(ttftColor) + ';font-weight:600"' : '') + '>' + esc(fmtSec(s.ttftMs)) + '</td>' +
        '<td class="num"' + (cacheColor ? ' style="color:' + esc(cacheColor) + '"' : '') + '>' + esc(fmtCacheHit(s.cacheHitRate)) +
          (cmMeta ? '<span class="cx-cause-tag ' + cmMeta.cls + '">' + esc(cmMeta.tag) + '</span>' : '') +
        '</td>' +
        '<td class="num">' + esc(tokText) + '</td>' +
        '<td class="num">' + esc(fmtCost(s.costUsd, settings)) + '</td>' +
        '</tr>'
      );
    }).join('');

    return (
      subHeader +
      filterHtml +
      anomalyStripHtml +
      '<div class="cx-table-wrap"><table class="cx-table">' +
      '<thead><tr>' +
      '<th class="num" data-sort="displayIndex">步骤' + sortArrow('displayIndex') + '</th>' +
      (showTimeCol ? '<th data-sort="timestampMs">时间' + sortArrow('timestampMs') + '</th>' : '') +
      '<th>模型</th>' +
      '<th class="num" data-sort="tps">速率' + sortArrow('tps') + '</th>' +
      '<th class="num" data-sort="ttftMs">首字' + sortArrow('ttftMs') + '</th>' +
      '<th class="num" data-sort="cacheHitRate">缓存' + sortArrow('cacheHitRate') + '</th>' +
      '<th class="num" data-sort="outputTokens">' + esc(tokHead) + sortArrow('outputTokens') + '</th>' +
      '<th class="num" data-sort="costUsd">费用' + sortArrow('costUsd') + '</th>' +
      '</tr></thead>' +
      '<tbody>' + (rowsHtml || '<tr><td colspan="' + colCount + '" class="cx-empty">没有符合筛选条件的调用步骤</td></tr>') + '</tbody>' +
      '</table></div>'
    );
  }

  // ==================== View 4: Settings Control Center (v1.5.0) ====================
  function renderSettingsView(telemetry) {
    const s = (telemetry && telemetry.settings) || {};
    const bridge = (telemetry && telemetry.bridgeStatus) || {};
    const zone = state.slotEditorZone === 'composer' ? 'composer' : 'topbar';
    const activeSlots = zone === 'composer'
      ? (Array.isArray(s.composerSlots) ? s.composerSlots : ['tps', 'context', 'cache'])
      : (Array.isArray(s.capsuleSlots) ? s.capsuleSlots : ['tps', 'ttft', 'context']);
    const otherZoneLabel = zone === 'composer' ? '移至顶栏' : '移至输入框';
    const activeMetrics = Array.isArray(s.overviewMetrics) ? s.overviewMetrics : ['tps', 'ttft', 'avgTps', 'stepCost'];
    const kpiSpans = s.kpiSpans || {};
    const activeModules = Array.isArray(s.analyticsModules)
      ? s.analyticsModules
      : Object.keys(ANALYTICS_MODULE_META);
    const rules = getThresholds(s);

    const accentHtml = ACCENTS.map((a) => (
      '<button type="button" class="cx-accent-dot' + (s.accentTheme === a.id ? ' is-active' : '') + '" style="background:' + a.bg + '" title="' + a.label + '" data-set-accent="' + a.id + '"></button>'
    )).join('');

    // Presets Card
    const customPresets = Array.isArray(s.layoutPresets) ? s.layoutPresets : [];
    const presetBtns = BUILTIN_PRESETS_META.map((p) => (
      '<button type="button" class="cx-chip' + (s.activePresetId === p.id ? ' is-active' : '') + '" data-apply-preset="' + esc(p.id) + '">' + esc(p.name) + '</button>'
    )).join('') + customPresets.map((p) => (
      '<span class="cx-preset-chip">' +
      '<button type="button" class="cx-chip' + (s.activePresetId === p.id ? ' is-active' : '') + '" data-apply-preset="' + esc(p.id) + '">' + esc(p.name) + '</button>' +
      '<button type="button" class="cx-preset-del" data-delete-preset="' + esc(p.id) + '" title="删除预设">×</button>' +
      '</span>'
    )).join('');

    // Dual-zone slot editor with live mini preview
    const previewSlots = activeSlots.map((id) => renderSlotHtml(id, telemetry)).filter(Boolean);
    const orderedSlotIds = [
      ...activeSlots.filter((id) => SLOT_META[id]),
      ...Object.keys(SLOT_META).filter((id) => !activeSlots.includes(id)),
    ];
    const slotRows = orderedSlotIds.map((id) => {
      const idx = activeSlots.indexOf(id);
      const checked = idx >= 0;
      return (
        '<div class="cx-slot-item">' +
        '<label class="cx-row" style="cursor:pointer"><input type="checkbox" data-toggle-slot="' + id + '" data-slot-zone="' + zone + '"' + (checked ? ' checked' : '') + ' />' +
        '<span>' + esc(SLOT_META[id].label) + '</span></label>' +
        (checked
          ? '<div class="cx-row">' +
            '<button type="button" class="cx-mini-btn" data-transfer-slot="' + id + '" data-from-zone="' + zone + '" title="' + otherZoneLabel + '">' + otherZoneLabel + '</button>' +
            '<button type="button" class="cx-icon-btn" data-move-slot="' + zone + ':' + id + ':-1" title="前移"' + (idx === 0 ? ' disabled' : '') + '>↑</button>' +
            '<button type="button" class="cx-icon-btn" data-move-slot="' + zone + ':' + id + ':1" title="后移"' + (idx === activeSlots.length - 1 ? ' disabled' : '') + '>↓</button>' +
            '</div>'
          : '<span class="cx-card-sub">未显示</span>') +
        '</div>'
      );
    }).join('');

    // KPI metric chips + 1x/2x span pill
    const metricChips = Object.keys(METRIC_META).map((id) => {
      const isOn = activeMetrics.includes(id);
      const is2x = Number(kpiSpans[id]) === 2;
      return (
        '<span class="cx-kpi-chip-wrap">' +
        '<button type="button" class="cx-chip' + (isOn ? ' is-active' : '') + '" data-toggle-metric="' + id + '">' + esc(METRIC_META[id].label) + '</button>' +
        (isOn
          ? '<button type="button" class="cx-span-pill' + (is2x ? ' is-2x' : '') + '" data-toggle-kpispan="' + id + '" title="切换单列 / 双列宽度">' + (is2x ? '2x' : '1x') + '</button>'
          : '') +
        '</span>'
      );
    }).join('');

    // Analytics customizable module list
    const orderedModIds = [
      ...activeModules.filter((id) => ANALYTICS_MODULE_META[id]),
      ...Object.keys(ANALYTICS_MODULE_META).filter((id) => !activeModules.includes(id)),
    ];
    const moduleRows = orderedModIds.map((id) => {
      const idx = activeModules.indexOf(id);
      const checked = idx >= 0;
      return (
        '<div class="cx-slot-item">' +
        '<label class="cx-row" style="cursor:pointer"><input type="checkbox" data-toggle-anmod="' + id + '"' + (checked ? ' checked' : '') + ' />' +
        '<span>' + esc(ANALYTICS_MODULE_META[id].label) + '</span></label>' +
        (checked
          ? '<div class="cx-row">' +
            '<button type="button" class="cx-icon-btn" data-move-anmod="' + id + ':-1" title="上移"' + (idx === 0 ? ' disabled' : '') + '>↑</button>' +
            '<button type="button" class="cx-icon-btn" data-move-anmod="' + id + ':1" title="下移"' + (idx === activeModules.length - 1 ? ' disabled' : '') + '>↓</button>' +
            '</div>'
          : '<span class="cx-card-sub">已隐藏</span>') +
        '</div>'
      );
    }).join('');

    // Threshold color rule editor rows
    const thRows = [
      { fam: 'speed', name: '速度 t/s', k1: 'warnBelow', l1: '偏慢<', v1: rules.speed.warnBelow, k2: 'fastAbove', l2: '极速≥', v2: rules.speed.fastAbove, c1: 'slowColor', c2: 'okColor', c3: 'fastColor' },
      { fam: 'ttft', name: '首字 s', k1: 'warnAboveSec', l1: '偏慢≥', v1: rules.ttft.warnAboveSec, k2: 'dangerAboveSec', l2: '极慢≥', v2: rules.ttft.dangerAboveSec, c1: 'okColor', c2: 'warnColor', c3: 'dangerColor' },
      { fam: 'context', name: '上下文 %', k1: 'warnAbovePct', l1: '预警≥', v1: rules.context.warnAbovePct, k2: 'dangerAbovePct', l2: '高危≥', v2: rules.context.dangerAbovePct, c1: 'okColor', c2: 'warnColor', c3: 'dangerColor' },
      { fam: 'quota', name: '配额 %', k1: 'warnAbovePct', l1: '预警≥', v1: rules.quota.warnAbovePct, k2: 'dangerAbovePct', l2: '高危≥', v2: rules.quota.dangerAbovePct, c1: 'okColor', c2: 'warnColor', c3: 'dangerColor' },
      { fam: 'cache', name: '缓存 %', k1: 'warnBelowPct', l1: '偏低<', v1: rules.cache.warnBelowPct, k2: 'goodAbovePct', l2: '优秀≥', v2: rules.cache.goodAbovePct, c1: 'lowColor', c2: 'midColor', c3: 'goodColor' },
    ].map((row) => (
      '<div class="cx-threshold-row">' +
      '<span style="font-weight:600">' + row.name + '</span>' +
      '<label class="cx-row" style="gap:4px"><span class="cx-card-sub">' + row.l1 + '</span><input type="number" class="cx-num-input" data-th-num="' + row.fam + ':' + row.k1 + '" value="' + row.v1 + '" /></label>' +
      '<label class="cx-row" style="gap:4px"><span class="cx-card-sub">' + row.l2 + '</span><input type="number" class="cx-num-input" data-th-num="' + row.fam + ':' + row.k2 + '" value="' + row.v2 + '" /></label>' +
      '<div class="cx-row" style="gap:4px">' +
      '<input type="color" class="cx-color-input" data-th-color="' + row.fam + ':' + row.c1 + '" value="' + esc(rules[row.fam][row.c1]) + '" title="低/正常色" />' +
      '<input type="color" class="cx-color-input" data-th-color="' + row.fam + ':' + row.c2 + '" value="' + esc(rules[row.fam][row.c2]) + '" title="中/预警色" />' +
      '<input type="color" class="cx-color-input" data-th-color="' + row.fam + ':' + row.c3 + '" value="' + esc(rules[row.fam][row.c3]) + '" title="高/危险色" />' +
      '</div>' +
      '</div>'
    )).join('');

    const curBase = s.modelDisplayBase || (s.modelNaming === 'raw' ? 'raw' : 'official');

    return (
      '<div class="cx-card">' +
      '<div class="cx-card-head"><span class="cx-card-title">版面预设</span><span class="cx-card-sub">3 套内置 · 自定义 ' + customPresets.length + '/8</span></div>' +
      '<div class="cx-chip-row">' + presetBtns + '</div>' +
      '<div class="cx-row">' +
      '<input type="text" class="cx-input" style="flex:1" maxlength="28" placeholder="输入自定义预设名称…" value="' + esc(state.presetNameDraft) + '" data-preset-name-input />' +
      '<button type="button" class="cx-btn" data-save-preset>保存当前布局</button>' +
      '</div>' +
      '</div>' +

      '<div class="cx-card">' +
      '<div class="cx-card-head"><span class="cx-card-title">挂载方式、交互与外观</span><span class="cx-badge ' + (bridge.connected ? 'is-ok' : '') + '">' + (bridge.connected ? 'CDP 已连接 :' + bridge.port : '独立模式') + '</span></div>' +
      '<div class="cx-setting-row">' +
      '<div class="cx-setting-label"><span class="cx-setting-title">挂载区域</span><span class="cx-setting-desc">支持顶栏胶囊、输入框上方监控条或双区同显</span></div>' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + (s.mountMode === 'topbar' ? ' is-active' : '') + '" data-set-mount="topbar">顶栏</button>' +
      '<button type="button" class="cx-seg-btn' + (s.mountMode === 'composer' ? ' is-active' : '') + '" data-set-mount="composer">输入框</button>' +
      '<button type="button" class="cx-seg-btn' + (s.mountMode === 'both' ? ' is-active' : '') + '" data-set-mount="both">双区</button>' +
      '<button type="button" class="cx-seg-btn' + (s.mountMode === 'floating' ? ' is-active' : '') + '" data-set-mount="floating">悬浮</button>' +
      '</div>' +
      '</div>' +
      '<div class="cx-setting-row">' +
      '<div class="cx-setting-label"><span class="cx-setting-title">点击胶囊动作</span><span class="cx-setting-desc">左键点击顶栏胶囊时的默认响应</span></div>' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + ((s.capsuleClickAction || 'panel') === 'panel' ? ' is-active' : '') + '" data-set-clickact="panel">面板</button>' +
      '<button type="button" class="cx-seg-btn' + (s.capsuleClickAction === 'overview' ? ' is-active' : '') + '" data-set-clickact="overview">实时</button>' +
      '<button type="button" class="cx-seg-btn' + (s.capsuleClickAction === 'analytics' ? ' is-active' : '') + '" data-set-clickact="analytics">统计</button>' +
      '<button type="button" class="cx-seg-btn' + (s.capsuleClickAction === 'steps' ? ' is-active' : '') + '" data-set-clickact="steps">明细</button>' +
      '<button type="button" class="cx-seg-btn' + (s.capsuleClickAction === 'refresh' ? ' is-active' : '') + '" data-set-clickact="refresh">刷新</button>' +
      '</div>' +
      '</div>' +
      '<div class="cx-setting-row">' +
      '<div class="cx-setting-label"><span class="cx-setting-title">智能配额槽位窗口</span><span class="cx-setting-desc">用于「智能配额环」槽位</span></div>' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + ((s.quotaSlotWindowMode || 'both') === 'both' ? ' is-active' : '') + '" data-set-qslotwin="both">5h + 周</button>' +
      '<button type="button" class="cx-seg-btn' + (s.quotaSlotWindowMode === '5h' ? ' is-active' : '') + '" data-set-qslotwin="5h">仅 5h</button>' +
      '<button type="button" class="cx-seg-btn' + (s.quotaSlotWindowMode === 'weekly' ? ' is-active' : '') + '" data-set-qslotwin="weekly">仅周限</button>' +
      '</div>' +
      '</div>' +
      '<div class="cx-setting-row">' +
      '<div class="cx-setting-label"><span class="cx-setting-title">界面风格</span></div>' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + (s.modernUi !== false ? ' is-active' : '') + '" data-set-modern="1">现代无边框</button>' +
      '<button type="button" class="cx-seg-btn' + (s.modernUi === false ? ' is-active' : '') + '" data-set-modern="0">经典线框</button>' +
      '</div>' +
      '</div>' +
      '<div class="cx-setting-row">' +
      '<div class="cx-setting-label"><span class="cx-setting-title">浮窗宽度 (' + (s.popoverWidthMode === 'auto' ? '自动加宽' : (s.popoverWidth || 580) + 'px') + ')</span></div>' +
      '<div class="cx-row">' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + (s.popoverWidthMode !== 'fixed' ? ' is-active' : '') + '" data-set-wmode="auto">自动</button>' +
      '<button type="button" class="cx-seg-btn' + (s.popoverWidthMode === 'fixed' ? ' is-active' : '') + '" data-set-wmode="fixed">固定</button>' +
      '</div>' +
      (s.popoverWidthMode === 'fixed'
        ? '<input type="range" min="440" max="920" step="20" value="' + (s.popoverWidth || 580) + '" data-set-pwidth style="width:90px" />'
        : '') +
      '</div>' +
      '</div>' +
      '<div class="cx-setting-row">' +
      '<div class="cx-setting-label"><span class="cx-setting-title">外观主题</span></div>' +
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
      '<div class="cx-card-head">' +
      '<span class="cx-card-title">双区槽位编排 (1–6 项)</span>' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + (zone === 'topbar' ? ' is-active' : '') + '" data-slot-zone-tab="topbar">顶栏胶囊</button>' +
      '<button type="button" class="cx-seg-btn' + (zone === 'composer' ? ' is-active' : '') + '" data-slot-zone-tab="composer">输入框条</button>' +
      '</div>' +
      '</div>' +
      '<div class="cx-preview-bar"><span class="cx-pill-btn" style="cursor:default">' + (previewSlots.join('<span class="cx-pill-sep"></span>') || '无槽位') + '</span></div>' +
      '<div class="cx-slot-editor">' + slotRows + '</div>' +
      '</div>' +

      '<div class="cx-card">' +
      '<div class="cx-card-head"><span class="cx-card-title">单位、模型命名与明细口径</span></div>' +
      '<div class="cx-setting-row">' +
      '<div class="cx-setting-label"><span class="cx-setting-title">Token 计数单位 &amp; 货币</span></div>' +
      '<div class="cx-row">' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + ((s.tokenUnitMode || 'si') === 'si' ? ' is-active' : '') + '" data-set-unitmode="si">K/M/B</button>' +
      '<button type="button" class="cx-seg-btn' + (s.tokenUnitMode === 'cjk' ? ' is-active' : '') + '" data-set-unitmode="cjk">万/亿</button>' +
      '<button type="button" class="cx-seg-btn' + (s.tokenUnitMode === 'auto' ? ' is-active' : '') + '" data-set-unitmode="auto">自动</button>' +
      '</div>' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + (s.currency === 'USD' ? ' is-active' : '') + '" data-set-currency="USD">$</button>' +
      '<button type="button" class="cx-seg-btn' + (s.currency === 'CNY' ? ' is-active' : '') + '" data-set-currency="CNY">¥</button>' +
      '</div>' +
      '</div>' +
      '</div>' +
      '<div class="cx-setting-row">' +
      '<div class="cx-setting-label"><span class="cx-setting-title">模型基础名称 &amp; 代号</span><span class="cx-setting-desc">独立控制官方名 / 原始 ID 与内部代号展示</span></div>' +
      '<div class="cx-row" style="flex-wrap:wrap">' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + (curBase === 'official' ? ' is-active' : '') + '" data-set-mbase="official">官方名</button>' +
      '<button type="button" class="cx-seg-btn' + (curBase === 'raw' ? ' is-active' : '') + '" data-set-mbase="raw">原始ID</button>' +
      '</div>' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + ((s.modelCodeMode || 'off') === 'off' ? ' is-active' : '') + '" data-set-mcode="off">无代号</button>' +
      '<button type="button" class="cx-seg-btn' + (s.modelCodeMode === 'append' ? ' is-active' : '') + '" data-set-mcode="append">追加</button>' +
      '<button type="button" class="cx-seg-btn' + (s.modelCodeMode === 'code_only' ? ' is-active' : '') + '" data-set-mcode="code_only">仅代号</button>' +
      '</div>' +
      '</div>' +
      '</div>' +
      '<div class="cx-setting-row">' +
      '<div class="cx-setting-label"><span class="cx-setting-title">隐藏厂商前缀 / 隐藏思考档位</span></div>' +
      '<div class="cx-row">' +
      '<label class="cx-row" style="cursor:pointer;font-size:11.5px"><input type="checkbox" data-set-bool="hideVendorPrefix"' + (s.hideVendorPrefix ? ' checked' : '') + ' />去前缀</label>' +
      '<label class="cx-row" style="cursor:pointer;font-size:11.5px"><input type="checkbox" data-set-bool="hideReasoningEffort"' + (s.hideReasoningEffort ? ' checked' : '') + ' />去档位</label>' +
      '</div>' +
      '</div>' +
      '<div class="cx-setting-row">' +
      '<div class="cx-setting-label"><span class="cx-setting-title">上下文图例排版</span></div>' +
      '<div class="cx-row" style="flex-wrap:wrap">' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + ((s.contextLegendLayout || 'two_col') === 'two_col' ? ' is-active' : '') + '" data-set-ctxlayout="two_col">双列</button>' +
      '<button type="button" class="cx-seg-btn' + (s.contextLegendLayout === 'one_col' ? ' is-active' : '') + '" data-set-ctxlayout="one_col">单列</button>' +
      '<button type="button" class="cx-seg-btn' + (s.contextLegendLayout === 'hidden' ? ' is-active' : '') + '" data-set-ctxlayout="hidden">隐藏</button>' +
      '</div>' +
      '<label class="cx-row" style="cursor:pointer;font-size:11.5px"><input type="checkbox" data-set-bool="contextHideZero"' + (s.contextHideZero ? ' checked' : '') + ' />藏0</label>' +
      '<label class="cx-row" style="cursor:pointer;font-size:11.5px"><input type="checkbox" data-set-bool="contextShowPercent"' + (s.contextShowPercent !== false ? ' checked' : '') + ' />%</label>' +
      '</div>' +
      '</div>' +
      '<div class="cx-setting-row">' +
      '<div class="cx-setting-label"><span class="cx-setting-title">配额重置格式 &amp; 时间进度线</span></div>' +
      '<div class="cx-row" style="flex-wrap:wrap">' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + ((s.quotaResetTimeFormat || 'relative') === 'relative' ? ' is-active' : '') + '" data-set-qreset="relative">倒计时</button>' +
      '<button type="button" class="cx-seg-btn' + (s.quotaResetTimeFormat === 'exact' ? ' is-active' : '') + '" data-set-qreset="exact">具体时刻</button>' +
      '</div>' +
      '<div class="cx-seg-bar">' +
      '<button type="button" class="cx-seg-btn' + (s.quotaPaceMarker === 'off' ? ' is-active' : '') + '" data-set-qpace="off">关</button>' +
      '<button type="button" class="cx-seg-btn' + ((s.quotaPaceMarker || 'overpace') === 'overpace' ? ' is-active' : '') + '" data-set-qpace="overpace">超前</button>' +
      '<button type="button" class="cx-seg-btn' + (s.quotaPaceMarker === 'weekly' ? ' is-active' : '') + '" data-set-qpace="weekly">周限</button>' +
      '<button type="button" class="cx-seg-btn' + (s.quotaPaceMarker === 'all' ? ' is-active' : '') + '" data-set-qpace="all">全部</button>' +
      '</div>' +
      '</div>' +
      '</div>' +
      '<div class="cx-setting-row">' +
      '<div class="cx-setting-label"><span class="cx-setting-title">调用明细列与精简显示</span></div>' +
      '<div class="cx-row" style="flex-wrap:wrap">' +
      '<label class="cx-row" style="cursor:pointer;font-size:11.5px"><input type="checkbox" data-set-bool="showTimeColumn"' + (s.showTimeColumn ? ' checked' : '') + ' />时间列</label>' +
      '<label class="cx-row" style="cursor:pointer;font-size:11.5px"><input type="checkbox" data-set-bool="stepIndexCompact"' + (s.stepIndexCompact ? ' checked' : '') + ' />去#号</label>' +
      '<label class="cx-row" style="cursor:pointer;font-size:11.5px"><input type="checkbox" data-set-bool="stepTimeCompact"' + (s.stepTimeCompact ? ' checked' : '') + ' />HH:mm</label>' +
      '<label class="cx-row" style="cursor:pointer;font-size:11.5px"><input type="checkbox" data-set-bool="showTurnRail"' + (s.showTurnRail !== false ? ' checked' : '') + ' />轮次导轨</label>' +
      '<label class="cx-row" style="cursor:pointer;font-size:11.5px"><input type="checkbox" data-set-bool="showRunningBadge"' + (s.showRunningBadge !== false ? ' checked' : '') + ' />运行指示</label>' +
      '<label class="cx-row" style="cursor:pointer;font-size:11.5px"><input type="checkbox" data-set-bool="colorizeTps"' + (s.colorizeTps !== false ? ' checked' : '') + ' />速率着色</label>' +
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
      '<div class="cx-card-head"><span class="cx-card-title">Prompt Cache 过期预警</span><label class="cx-row" style="cursor:pointer;font-size:12px"><input type="checkbox" data-set-bool="promptCacheAlertEnabled"' + (s.promptCacheAlertEnabled ? ' checked' : '') + ' />启用预警</label></div>' +
      '<div class="cx-setting-row">' +
      '<div class="cx-setting-label"><span class="cx-setting-title">触发参数</span><span class="cx-setting-desc">TTL 时长(分) · 提前提醒(秒) · 最小上下文占比(%)</span></div>' +
      '<div class="cx-row">' +
      '<input type="number" class="cx-num-input" min="1" max="60" value="' + (s.promptCacheTtlMinutes || 5) + '" data-set-num="promptCacheTtlMinutes" title="TTL 分钟" />' +
      '<input type="number" class="cx-num-input" min="10" max="300" value="' + (s.promptCacheWarnBeforeSec || 60) + '" data-set-num="promptCacheWarnBeforeSec" title="提前提醒秒数" />' +
      '<input type="number" class="cx-num-input" min="0" max="95" value="' + (s.promptCacheMinContextPct ?? 20) + '" data-set-num="promptCacheMinContextPct" title="最小上下文占比 %" />' +
      '</div>' +
      '</div>' +
      '<div class="cx-setting-row">' +
      '<div class="cx-setting-label"><span class="cx-setting-title">独立通知通道</span><span class="cx-setting-desc">边缘光晕 / 输入框横幅 / 系统桌面通知 / 快捷填入 /compact</span></div>' +
      '<div class="cx-row" style="flex-wrap:wrap">' +
      '<label class="cx-row" style="cursor:pointer;font-size:11.5px"><input type="checkbox" data-set-bool="promptCacheEdgeGlow"' + (s.promptCacheEdgeGlow !== false ? ' checked' : '') + ' />光晕</label>' +
      '<label class="cx-row" style="cursor:pointer;font-size:11.5px"><input type="checkbox" data-set-bool="promptCacheComposerBanner"' + (s.promptCacheComposerBanner !== false ? ' checked' : '') + ' />横幅</label>' +
      '<label class="cx-row" style="cursor:pointer;font-size:11.5px"><input type="checkbox" data-set-bool="promptCacheOsNotify"' + (s.promptCacheOsNotify ? ' checked' : '') + ' />系统通知</label>' +
      '<label class="cx-row" style="cursor:pointer;font-size:11.5px"><input type="checkbox" data-set-bool="promptCacheAutoCompact"' + (s.promptCacheAutoCompact ? ' checked' : '') + ' />填入/compact</label>' +
      '</div>' +
      '</div>' +
      '</div>' +

      '<div class="cx-card">' +
      '<div class="cx-card-head"><span class="cx-card-title">实时监控 KPI 卡片与宽窄</span><span class="cx-card-sub">点击勾选 · 1x/2x 跨列</span></div>' +
      '<div class="cx-chip-row">' + metricChips + '</div>' +
      '</div>' +

      '<div class="cx-card">' +
      '<div class="cx-card-head">' +
      '<span class="cx-card-title">用量统计模块编排</span>' +
      '<div class="cx-row">' +
      '<button type="button" class="cx-mini-btn" data-anmod-preset="all">全部显示</button>' +
      '<button type="button" class="cx-mini-btn" data-anmod-preset="none">全部隐藏</button>' +
      '</div>' +
      '</div>' +
      '<div class="cx-slot-editor">' + moduleRows + '</div>' +
      '</div>' +

      '<div class="cx-card">' +
      '<div class="cx-card-head">' +
      '<span class="cx-card-title">全局阈值与配色规则 (5 大指标)</span>' +
      '<button type="button" class="cx-mini-btn" data-reset-thresholds>恢复默认配色</button>' +
      '</div>' +
      '<div class="cx-threshold-table">' + thRows + '</div>' +
      '</div>' +

      '<div class="cx-card">' +
      '<div class="cx-card-head"><span class="cx-card-title">报表导出与配置备份</span><span class="cx-card-sub">v' + esc(telemetry && telemetry.version || '1.5.0') + '</span></div>' +
      '<div class="cx-chip-row">' +
      '<button type="button" class="cx-btn" data-open-share="usage">分享用量卡片</button>' +
      '<button type="button" class="cx-btn" data-export="md">导出 Markdown</button>' +
      '<button type="button" class="cx-btn" data-export="csv">导出 Excel 明细 (.csv)</button>' +
      '<button type="button" class="cx-btn" data-export="json">导出设置 (.json)</button>' +
      '<label class="cx-btn" style="cursor:pointer">导入设置 (.json)<input type="file" accept=".json" data-import-json style="display:none" /></label>' +
      '<button type="button" class="cx-btn" data-reset-settings>恢复默认</button>' +
      '</div>' +
      '</div>'
    );
  }

  // ==================== FTS5 Search Drawer & Panel Shell ====================
  function buildFtsResultsHtml(settings) {
    if (state.ftsLoading) return '<div class="cx-empty" style="padding:10px">正在检索本地 FTS5 索引…</div>';
    const items = state.ftsResults || [];
    if (!items.length) {
      return '<div class="cx-empty" style="padding:10px">' + (state.ftsQuery.trim() ? '没有匹配的会话记录' : '输入关键词检索所有历史会话的标题、提示词、工作区与模型') + '</div>';
    }
    return items.map((r) => (
      '<div class="cx-fts-item" data-fts-jump="' + esc(r.sessionId) + '">' +
      '<div class="cx-rank-top">' +
      '<span class="cx-rank-name" title="' + esc(r.title) + '">' + esc(r.title) + '</span>' +
      '<span style="font-family:var(--font-mono);font-size:11px;white-space:nowrap">' + r.stepCount + ' 步 · ' + esc(fmtTokens(r.totalTokens, settings)) + ' · ' + esc(fmtCost(r.costUsd, settings)) + '</span>' +
      '</div>' +
      '<div class="cx-fts-snippet">' + esc(r.projectName || '') + (r.model ? ' · ' + esc(r.model) : '') + (r.snippet ? ' — ' + esc(r.snippet) : '') + '</div>' +
      '</div>'
    )).join('');
  }

  function buildPanelAppHtml(telemetry) {
    const conv = telemetry && telemetry.activeConversation;
    const recent = (telemetry && telemetry.recentSessions) || [];
    const settings = (telemetry && telemetry.settings) || {};
    const selMode = telemetry && telemetry.selectionMode;
    const curSel = selMode === 'manual' ? telemetry.selectedSessionId : '';

    const optionsHtml =
      '<option value=""' + (!curSel ? ' selected' : '') + '>跟随当前窗口' + (conv ? ' (' + esc(conv.title.slice(0, 22)) + ')' : '') + '</option>' +
      recent.map((r) => (
        '<option value="' + esc(r.id) + '"' + (curSel === r.id ? ' selected' : '') + '>' +
        (r.isRunning ? '● ' : '') + esc(r.title.slice(0, 28)) + ' [' + esc(fmtTokens(r.totalTokens, settings)) + ']' +
        '</option>'
      )).join('');

    let stageHtml = '';
    if (state.activeTab === 'overview') stageHtml = renderOverviewView(telemetry);
    else if (state.activeTab === 'analytics') stageHtml = renderAnalyticsView(telemetry);
    else if (state.activeTab === 'steps') stageHtml = renderStepsView(telemetry);
    else stageHtml = renderSettingsView(telemetry);

    const searchIconSvg = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>';
    const ftsDrawerHtml = state.ftsOpen
      ? '<div class="cx-fts-drawer">' +
        '<div class="cx-row">' +
        '<input type="search" class="cx-input" style="flex:1" placeholder="FTS5 全文检索：会话标题 / 提示词 / 工作区 / 模型…" value="' + esc(state.ftsQuery) + '" data-fts-input />' +
        '<button type="button" class="cx-mini-btn" data-act="toggle-fts">收起</button>' +
        '</div>' +
        '<div class="cx-fts-results" data-fts-results>' + buildFtsResultsHtml(settings) + '</div>' +
        '</div>'
      : '';

    return (
      '<div class="cx-app">' +
      '<div class="cx-top-header">' +
      '<div class="cx-brand-left">' +
      '<select class="cx-session-select" data-session-picker title="切换监控会话">' + optionsHtml + '</select>' +
      (conv && conv.modelLabel ? '<span class="cx-badge is-accent">' + esc(conv.modelLabel) + '</span>' : '') +
      '</div>' +
      '<div class="cx-row">' +
      '<button type="button" class="cx-icon-btn' + (state.ftsOpen ? ' is-open' : '') + '" data-act="toggle-fts" title="全文检索历史会话 (FTS5)">' + searchIconSvg + '</button>' +
      '<button type="button" class="cx-icon-btn" data-act="refresh" title="强制刷新">↻</button>' +
      (isCdpMode ? '<button type="button" class="cx-icon-btn" data-act="close-panel" title="关闭 (Esc)">✕</button>' : '') +
      '</div>' +
      '</div>' +
      ftsDrawerHtml +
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

  // ==================== Anchor Discovery & Dual-Zone Positioning ====================
  function findCodexTopbarAnchor() {
    const toolbar = document.querySelector('[class*="@container/app-shell-header-toolbar"]');
    const actionSelector = 'button[aria-label="聊天操作"], button[aria-label="Chat actions"], button[aria-label="More actions"]';
    const actionBtn = toolbar?.querySelector(actionSelector) ||
      Array.from(document.querySelectorAll(actionSelector)).find((button) => !button.closest('.sidebar-item'));
    if (actionBtn) {
      const container = actionBtn.parentElement;
      if (container && container.parentElement && /ms-auto|justify-end/.test(String(container.parentElement.className || ''))) {
        return { parent: container.parentElement, before: container };
      }
      if (container) return { parent: container, before: actionBtn };
    }
    const toolbarRight = toolbar?.querySelector('.ms-auto');
    if (toolbarRight) return { parent: toolbarRight, before: toolbarRight.firstElementChild || null };
    return null;
  }

  function findCodexComposerAnchor() {
    // Codex can mount the visible composer outside the first main element.
    const composers = document.querySelectorAll('[class*="ComposerLayoutRoot-"]');
    for (const composer of composers) {
      const input = composer.querySelector('textarea, [contenteditable="true"][role="textbox"]');
      if (input?.getBoundingClientRect().width > 0 && composer.parentElement) {
        return { parent: composer.parentElement, before: composer };
      }
    }
    const main = document.querySelector('main') || document.body;
    const forms = Array.from(main.querySelectorAll('form'));
    for (const f of forms) {
      if (f.querySelector('textarea, [contenteditable="true"]')) {
        const rect = f.getBoundingClientRect();
        if (rect.width >= 200 && rect.height >= 36 && f.parentElement) {
          return { parent: f.parentElement, before: f };
        }
      }
    }
    const inputEl = main.querySelector('textarea, [contenteditable="true"][role="textbox"], [data-testid*="composer"] [contenteditable="true"]');
    if (inputEl) {
      let cur = inputEl.parentElement;
      for (let i = 0; i < 6 && cur && cur !== document.body; i += 1) {
        const rect = cur.getBoundingClientRect();
        if (rect.width >= 260 && rect.height >= 44 && cur.parentElement) {
          return { parent: cur.parentElement, before: cur };
        }
        cur = cur.parentElement;
      }
    }
    return null;
  }

  function fillCodexComposerWithText(text) {
    const main = document.querySelector('main') || document.body;
    const ta = main.querySelector('textarea');
    if (ta) {
      ta.focus();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
      if (setter) setter.call(ta, text);
      else ta.value = text;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }
    const ce = main.querySelector('[contenteditable="true"][role="textbox"], [contenteditable="true"]');
    if (ce) {
      ce.focus();
      try {
        document.execCommand('selectAll', false);
        document.execCommand('insertText', false, text);
        return true;
      } catch {}
    }
    return false;
  }

  function syncCapsuleDock() {
    if (!isCdpMode || !capsuleHost) return;
    const settings = (state.telemetry && state.telemetry.settings) || {};
    const mode = settings.mountMode || 'topbar';

    if (mode === 'disabled' || mode === 'composer') {
      if (capsuleHost.parentNode) capsuleHost.remove();
      return;
    }

    const preferTopbar = mode !== 'floating';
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

  function syncComposerDock() {
    if (!isCdpMode || !composerHost) return;
    const settings = (state.telemetry && state.telemetry.settings) || {};
    const mode = settings.mountMode || 'topbar';
    const hasBanner = Boolean(buildCacheBannerHtml(state.telemetry));
    const needComposer = mode === 'composer' || mode === 'both' || hasBanner;

    if (!needComposer || mode === 'disabled') {
      if (composerHost.parentNode) composerHost.remove();
      return;
    }

    const anchor = findCodexComposerAnchor();
    if (anchor && anchor.parent) {
      composerHost.style.position = '';
      composerHost.style.bottom = '';
      composerHost.style.left = '';
      composerHost.style.transform = '';
      composerHost.style.maxWidth = '';
      if (composerHost.parentNode !== anchor.parent || composerHost.nextSibling !== anchor.before) {
        anchor.parent.insertBefore(composerHost, anchor.before);
      }
    } else if (hasBanner || mode === 'composer') {
      composerHost.style.position = 'fixed';
      composerHost.style.bottom = '16px';
      composerHost.style.left = '50%';
      composerHost.style.transform = 'translateX(-50%)';
      composerHost.style.maxWidth = '540px';
      if (composerHost.parentNode !== document.body) document.body.appendChild(composerHost);
    }
  }

  function syncEdgeGlowAndOsNotify() {
    if (!state.telemetry) return;
    const settings = state.telemetry.settings || {};
    const conv = state.telemetry.activeConversation;
    const pcs = getLivePromptCacheState(conv, settings);
    const activeAlert = Boolean(
      settings.promptCacheAlertEnabled &&
      pcs.eligible &&
      !pcs.skipped &&
      (pcs.status === 'warning' || pcs.status === 'expired')
    );

    if (isCdpMode) {
      if (activeAlert && settings.promptCacheEdgeGlow !== false) {
        if (!edgeGlowHost) {
          edgeGlowHost = document.createElement('div');
          edgeGlowHost.id = EDGE_GLOW_ID;
          edgeGlowHost.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147482800;transition:box-shadow 300ms ease;';
          document.body.appendChild(edgeGlowHost);
        }
        const glowColor = pcs.status === 'expired' ? 'rgba(220, 38, 38, 0.28)' : 'rgba(217, 119, 6, 0.24)';
        edgeGlowHost.style.boxShadow = 'inset 0 0 28px 4px ' + glowColor;
      } else if (edgeGlowHost) {
        edgeGlowHost.remove();
        edgeGlowHost = null;
      }
    }

    if (activeAlert && settings.promptCacheOsNotify && pcs.lastStepAtMs && state.notifiedCacheStepTsMs !== pcs.lastStepAtMs) {
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        state.notifiedCacheStepTsMs = pcs.lastStepAtMs;
        try {
          new Notification('Codex Prompt Cache 即将过期', {
            body: pcs.status === 'expired'
              ? '当前会话缓存已超过 TTL，建议发送前考虑 /compact'
              : '剩余 ' + fmtRemainingTtl(pcs.remainingMs) + '（上下文 ' + pcs.contextPct + '%）',
            silent: true,
          });
        } catch {}
      }
    }
  }

  function resolvePanelWidth(settings) {
    if (settings && settings.popoverWidthMode === 'fixed') {
      return Number(settings.popoverWidth) || 580;
    }
    const base = state.activeTab === 'steps' ? 680 : 580;
    return Math.min(920, Math.max(460, Math.min(base, (window.innerWidth || 1000) - 36)));
  }

  function positionPopoverNearAnchor(anchorEl, popEl, widthPx) {
    const refEl = (anchorEl && anchorEl.isConnected ? anchorEl : null) || (capsuleHost && capsuleHost.isConnected ? capsuleHost : null) || composerHost;
    if (!refEl || !popEl) return;
    const rect = refEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = Math.min(widthPx, vw - 24);
    let left = rect.right - w;
    if (refEl === composerHost) left = rect.left + (rect.width - w) / 2;
    if (left < 12) left = 12;
    if (left + w > vw - 12) left = vw - 12 - w;
    let top = rect.bottom + 8;
    if (rect.top > vh * 0.55 || top > vh - 220) {
      const popH = Math.min(popEl.offsetHeight || 520, vh - 80);
      top = Math.max(12, rect.top - popH - 10);
    }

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

  function renderShareModal() {
    const container = isCdpMode ? portalShadow : webRoot;
    if (!container) return;
    let layer = container.querySelector('.cx-modal-slot');
    if (!state.shareModal) {
      if (layer) layer.innerHTML = '';
      return;
    }
    if (!layer) {
      layer = document.createElement('div');
      layer.className = 'cx-modal-slot';
      container.appendChild(layer);
    }
    layer.innerHTML = renderShareModalHtml(state.telemetry);
  }

  function updateFtsResultsDom() {
    const root = isCdpMode ? portalShadow : webRoot;
    if (!root) return;
    const el = root.querySelector('[data-fts-results]');
    if (!el) return;
    const settings = (state.telemetry && state.telemetry.settings) || {};
    el.innerHTML = buildFtsResultsHtml(settings);
  }

  async function runFtsQuery(q) {
    state.ftsQuery = q;
    state.ftsLoading = true;
    updateFtsResultsDom();
    try {
      const res = await callAction('searchSessions', { query: q, limit: 25 });
      if (state.ftsQuery === q) {
        state.ftsResults = (res && res.items) || [];
        state.ftsLoading = false;
        updateFtsResultsDom();
      }
    } catch {
      state.ftsLoading = false;
      updateFtsResultsDom();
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

      // Share modal events
      if (target.matches('[data-share-backdrop]') || target.closest('[data-share-close]')) {
        state.shareModal = null;
        renderShareModal();
        return;
      }
      const shareThemeBtn = target.closest('[data-share-theme]');
      if (shareThemeBtn && state.shareModal) {
        state.shareModal.theme = shareThemeBtn.getAttribute('data-share-theme');
        renderShareModal();
        return;
      }
      const shareActBtn = target.closest('[data-share-action]');
      if (shareActBtn && state.shareModal) {
        const action = shareActBtn.getAttribute('data-share-action');
        const svg = buildShareCardSvg(state.shareModal.kind, state.telemetry, state.shareModal);
        const stamp = new Date().toISOString().slice(0, 10);
        const baseName = 'codex-' + state.shareModal.kind + '-card-' + stamp;
        if (action === 'download-svg') {
          downloadFile(baseName + '.svg', 'image/svg+xml;charset=utf-8', svg);
          showToast('已下载 SVG 分享卡片');
          return;
        }
        try {
          const blob = await svgToPngBlob(svg, 2);
          if (action === 'copy-png') {
            if (navigator.clipboard && window.ClipboardItem) {
              await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
              showToast('已复制 2x 高清图片到剪贴板');
            } else {
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url; a.download = baseName + '.png'; document.body.appendChild(a); a.click();
              setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 500);
              showToast('浏览器不支持直接写入图片，已自动下载 PNG');
            }
          } else if (action === 'download-png') {
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url; a.download = baseName + '.png'; document.body.appendChild(a); a.click();
            setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 500);
            showToast('已下载 2x PNG 分享卡片');
          }
        } catch {
          showToast('PNG 转换失败，请尝试下载 SVG');
        }
        return;
      }

      const openShareBtn = target.closest('[data-open-share]');
      if (openShareBtn) {
        const kind = openShareBtn.getAttribute('data-open-share') || 'usage';
        const theme = resolveTheme((state.telemetry && state.telemetry.settings) || {});
        state.shareModal = { kind, theme, hidePrivate: true };
        renderShareModal();
        return;
      }

      // Close pinned `?` rate popover if user clicks outside it inside the panel
      if (state.ratePopOpen && !target.closest('[data-act="toggle-rate-pop"]') && !target.closest('[data-rate-popover]')) {
        cancelRatePopClose();
        state.ratePopOpen = false;
        state.ratePopPinned = false;
        syncRatePopDom(rootEl);
      }

      const actEl = target.closest('[data-act]');
      if (actEl) {
        const press = state.capsulePress;
        if (press?.activated && actEl === press.button && e.isTrusted && e.detail > 0) return;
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
        if (act === 'capsule-click' || act === 'toggle-panel' || act === 'composer-click') {
          if (state.suppressNextClick) { state.suppressNextClick = false; return; }
          const settings = (state.telemetry && state.telemetry.settings) || {};
          const clickAction = act === 'composer-click' ? 'panel' : (settings.capsuleClickAction || 'panel');
          state.panelAnchorEl = act === 'composer-click' ? composerHost : capsuleHost;
          if (clickAction === 'refresh') {
            try {
              const snap = await callAction('refresh');
              if (snap) pushTelemetry(snap);
              showToast('已刷新最新数据');
            } catch {}
            return;
          }
          if (clickAction === 'overview' || clickAction === 'analytics' || clickAction === 'steps') {
            if (state.panelOpen && state.activeTab === clickAction) {
              state.panelOpen = false;
            } else {
              state.activeTab = clickAction;
              state.panelOpen = true;
            }
          } else {
            state.panelOpen = !state.panelOpen;
          }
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
        if (act === 'toggle-fts') {
          state.ftsOpen = !state.ftsOpen;
          renderPanelContent(true);
          if (state.ftsOpen) {
            runFtsQuery(state.ftsQuery);
            const scope = isCdpMode ? portalShadow : webRoot;
            const inp = scope && scope.querySelector('[data-fts-input]');
            if (inp) setTimeout(() => inp.focus(), 20);
          }
          return;
        }
        if (act === 'copy-compact') {
          const settings = (state.telemetry && state.telemetry.settings) || {};
          if (settings.promptCacheAutoCompact && isCdpMode && fillCodexComposerWithText('/compact')) {
            showToast('已在输入框填入 /compact，确认后按回车发送');
          } else {
            const ok = await copyText('/compact');
            showToast(ok ? '已复制 /compact 到剪贴板' : '复制失败，请手动输入 /compact');
          }
          return;
        }
        if (act === 'skip-cache-alert') {
          const ts = Number(actEl.getAttribute('data-step-ts') || Date.now());
          try {
            const snap = await callAction('skipPromptCacheCycle', { lastStepAtMs: ts });
            if (snap) pushTelemetry(snap);
            showToast('已跳过本轮缓存过期提醒');
          } catch {}
          return;
        }
        if (act === 'close-panel') {
          state.panelOpen = false;
          state.runningPinned = false;
          state.ratePopOpen = false;
          state.ratePopPinned = false;
          renderPortal();
          renderCapsule(true);
          renderComposer(true);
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

      const ftsJump = target.closest('[data-fts-jump]');
      if (ftsJump) {
        const sid = ftsJump.getAttribute('data-fts-jump');
        state.ftsOpen = false;
        state.activeTab = 'steps';
        try {
          const snap = await callAction('selectSession', { sessionId: sid });
          if (snap) pushTelemetry(snap);
          showToast('已跳转到该历史会话');
        } catch {}
        return;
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

      if (target.closest('[data-toggle-models-expand]')) {
        state.modelsExpanded = !state.modelsExpanded;
        renderPanelContent(true);
        return;
      }

      const scEl = target.closest('[data-sess-chart]');
      if (scEl) { state.sessionChartMetric = scEl.getAttribute('data-sess-chart'); renderPanelContent(true); return; }

      const svEl = target.closest('[data-steps-view]');
      if (svEl) { state.stepsSubView = svEl.getAttribute('data-steps-view'); renderPanelContent(true); return; }

      const sfEl = target.closest('[data-steps-filter]');
      if (sfEl) { state.stepsFilter = sfEl.getAttribute('data-steps-filter'); renderPanelContent(true); return; }

      const turnHead = target.closest('[data-toggle-turn]');
      if (turnHead) {
        const key = turnHead.getAttribute('data-toggle-turn');
        if (state.expandedTurns.has(key)) state.expandedTurns.delete(key);
        else state.expandedTurns.add(key);
        renderPanelContent(true);
        return;
      }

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

      // Presets actions
      const applyPresetBtn = target.closest('[data-apply-preset]');
      if (applyPresetBtn) {
        try {
          const snap = await callAction('applyPreset', { id: applyPresetBtn.getAttribute('data-apply-preset') });
          if (snap) pushTelemetry(snap);
          showToast('已切换版面预设');
        } catch {}
        return;
      }
      const delPresetBtn = target.closest('[data-delete-preset]');
      if (delPresetBtn) {
        try {
          const snap = await callAction('deletePreset', { id: delPresetBtn.getAttribute('data-delete-preset') });
          if (snap) pushTelemetry(snap);
          showToast('已删除自定义预设');
        } catch {}
        return;
      }
      if (target.closest('[data-save-preset]')) {
        const name = state.presetNameDraft.trim();
        if (!name) { showToast('请先输入预设名称'); return; }
        try {
          const snap = await callAction('savePreset', { name });
          state.presetNameDraft = '';
          if (snap) pushTelemetry(snap);
          showToast('已保存预设：' + name);
        } catch {}
        return;
      }

      const zoneTab = target.closest('[data-slot-zone-tab]');
      if (zoneTab) {
        state.slotEditorZone = zoneTab.getAttribute('data-slot-zone-tab');
        renderPanelContent(true);
        return;
      }

      // Settings patches
      const patch = {};
      let hasPatch = false;
      const modBtn = target.closest('[data-set-modern]');
      if (modBtn) { patch.modernUi = modBtn.getAttribute('data-set-modern') === '1'; hasPatch = true; }
      const mountBtn = target.closest('[data-set-mount]');
      if (mountBtn) { patch.mountMode = mountBtn.getAttribute('data-set-mount'); hasPatch = true; }
      const caBtn = target.closest('[data-set-clickact]');
      if (caBtn) { patch.capsuleClickAction = caBtn.getAttribute('data-set-clickact'); hasPatch = true; }
      const qswBtn = target.closest('[data-set-qslotwin]');
      if (qswBtn) { patch.quotaSlotWindowMode = qswBtn.getAttribute('data-set-qslotwin'); hasPatch = true; }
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
      const umBtn = target.closest('[data-set-unitmode]');
      if (umBtn) { patch.tokenUnitMode = umBtn.getAttribute('data-set-unitmode'); hasPatch = true; }
      const qmBtn = target.closest('[data-set-qmode]');
      if (qmBtn) { patch.quotaDisplayMode = qmBtn.getAttribute('data-set-qmode'); hasPatch = true; }
      const qrBtn = target.closest('[data-set-qreset]');
      if (qrBtn) { patch.quotaResetTimeFormat = qrBtn.getAttribute('data-set-qreset'); hasPatch = true; }
      const qpBtn = target.closest('[data-set-qpace]');
      if (qpBtn) { patch.quotaPaceMarker = qpBtn.getAttribute('data-set-qpace'); hasPatch = true; }
      const mbBtn = target.closest('[data-set-mbase]');
      if (mbBtn) {
        const v = mbBtn.getAttribute('data-set-mbase');
        patch.modelDisplayBase = v;
        patch.modelNaming = v === 'raw' ? 'raw' : 'short';
        hasPatch = true;
      }
      const mcBtn = target.closest('[data-set-mcode]');
      if (mcBtn) { patch.modelCodeMode = mcBtn.getAttribute('data-set-mcode'); hasPatch = true; }
      const clBtn = target.closest('[data-set-ctxlayout]');
      if (clBtn) { patch.contextLegendLayout = clBtn.getAttribute('data-set-ctxlayout'); hasPatch = true; }
      const tfBtn = target.closest('[data-set-tokfmt]');
      if (tfBtn) { patch.tokenFormat = tfBtn.getAttribute('data-set-tokfmt'); hasPatch = true; }

      const moveSlot = target.closest('[data-move-slot]');
      if (moveSlot && state.telemetry) {
        const [z, id, deltaStr] = moveSlot.getAttribute('data-move-slot').split(':');
        const key = z === 'composer' ? 'composerSlots' : 'capsuleSlots';
        const cur = [...(state.telemetry.settings[key] || ['tps', 'ttft', 'context'])];
        const i = cur.indexOf(id), j = i + Number(deltaStr);
        if (i >= 0 && j >= 0 && j < cur.length) {
          const tmp = cur[i]; cur[i] = cur[j]; cur[j] = tmp;
          patch[key] = cur;
          hasPatch = true;
        }
      }

      const transferSlot = target.closest('[data-transfer-slot]');
      if (transferSlot && state.telemetry) {
        const id = transferSlot.getAttribute('data-transfer-slot');
        const fromZone = transferSlot.getAttribute('data-from-zone');
        const fromKey = fromZone === 'composer' ? 'composerSlots' : 'capsuleSlots';
        const toKey = fromZone === 'composer' ? 'capsuleSlots' : 'composerSlots';
        const fromList = [...(state.telemetry.settings[fromKey] || [])];
        const toList = [...(state.telemetry.settings[toKey] || [])];
        if (fromList.length <= 1) { showToast('当前区域至少保留 1 个槽位'); return; }
        if (toList.length >= 6 && !toList.includes(id)) { showToast('目标区域最多 6 个槽位'); return; }
        const idx = fromList.indexOf(id);
        if (idx >= 0) fromList.splice(idx, 1);
        if (!toList.includes(id)) toList.push(id);
        patch[fromKey] = fromList;
        patch[toKey] = toList;
        hasPatch = true;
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

      const toggleKpiSpan = target.closest('[data-toggle-kpispan]');
      if (toggleKpiSpan && state.telemetry) {
        const id = toggleKpiSpan.getAttribute('data-toggle-kpispan');
        const nextSpans = { ...(state.telemetry.settings.kpiSpans || {}) };
        nextSpans[id] = Number(nextSpans[id]) === 2 ? 1 : 2;
        patch.kpiSpans = nextSpans;
        hasPatch = true;
      }

      const moveAnMod = target.closest('[data-move-anmod]');
      if (moveAnMod && state.telemetry) {
        const [id, deltaStr] = moveAnMod.getAttribute('data-move-anmod').split(':');
        const cur = [...(state.telemetry.settings.analyticsModules || Object.keys(ANALYTICS_MODULE_META))];
        const i = cur.indexOf(id), j = i + Number(deltaStr);
        if (i >= 0 && j >= 0 && j < cur.length) {
          const tmp = cur[i]; cur[i] = cur[j]; cur[j] = tmp;
          patch.analyticsModules = cur;
          hasPatch = true;
        }
      }

      const anModPreset = target.closest('[data-anmod-preset]');
      if (anModPreset) {
        patch.analyticsModules = anModPreset.getAttribute('data-anmod-preset') === 'all'
          ? Object.keys(ANALYTICS_MODULE_META)
          : [];
        hasPatch = true;
      }

      if (target.closest('[data-reset-thresholds]')) {
        patch.thresholdRules = DEFAULT_THRESHOLDS;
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
      if (el.matches('[data-share-privacy]') && state.shareModal) {
        state.shareModal.hidePrivate = Boolean(el.checked);
        renderShareModal();
        return;
      }
      if (el.matches('[data-session-picker]')) {
        try {
          const snap = await callAction('selectSession', { sessionId: el.value });
          if (snap) pushTelemetry(snap);
        } catch {}
        return;
      }
      if (el.matches('[data-set-bool]')) {
        const key = el.getAttribute('data-set-bool');
        const checked = Boolean(el.checked);
        if (key === 'promptCacheOsNotify' && checked && typeof Notification !== 'undefined' && Notification.permission === 'default') {
          try { await Notification.requestPermission(); } catch {}
        }
        try {
          const snap = await callAction('updateSettings', { [key]: checked });
          if (snap) pushTelemetry(snap);
        } catch {}
        return;
      }
      if (el.matches('[data-set-num]')) {
        const key = el.getAttribute('data-set-num');
        const val = Number(el.value);
        if (Number.isFinite(val)) {
          try {
            const snap = await callAction('updateSettings', { [key]: val });
            if (snap) pushTelemetry(snap);
          } catch {}
        }
        return;
      }
      if (el.matches('[data-th-num]') || el.matches('[data-th-color]')) {
        const isNum = el.matches('[data-th-num]');
        const [fam, prop] = el.getAttribute(isNum ? 'data-th-num' : 'data-th-color').split(':');
        const curRules = getThresholds(state.telemetry && state.telemetry.settings);
        const val = isNum ? Number(el.value) : String(el.value);
        if (isNum && !Number.isFinite(val)) return;
        curRules[fam] = { ...curRules[fam], [prop]: val };
        try {
          const snap = await callAction('updateSettings', { thresholdRules: curRules });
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
      if (el.matches('[data-toggle-anmod]') && state.telemetry) {
        const id = el.getAttribute('data-toggle-anmod');
        const cur = [...(state.telemetry.settings.analyticsModules || Object.keys(ANALYTICS_MODULE_META))];
        if (el.checked) {
          if (!cur.includes(id)) cur.push(id);
        } else {
          const idx = cur.indexOf(id);
          if (idx >= 0) cur.splice(idx, 1);
        }
        try {
          const snap = await callAction('updateSettings', { analyticsModules: cur });
          if (snap) pushTelemetry(snap);
        } catch {}
        return;
      }
      if (el.matches('[data-toggle-slot]') && state.telemetry) {
        const id = el.getAttribute('data-toggle-slot');
        const zone = el.getAttribute('data-slot-zone') === 'composer' ? 'composer' : 'topbar';
        const key = zone === 'composer' ? 'composerSlots' : 'capsuleSlots';
        const cur = [...(state.telemetry.settings[key] || ['tps', 'ttft', 'context'])];
        if (el.checked) {
          if (!cur.includes(id)) {
            if (cur.length >= 6) { el.checked = false; showToast('该区域最多显示 6 个槽位'); return; }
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
          const snap = await callAction('updateSettings', { [key]: cur });
          if (snap) pushTelemetry(snap);
        } catch {}
      }
    });

    rootEl.addEventListener('input', (e) => {
      const el = e.target;
      if (!el) return;
      if (el.matches('[data-steps-search]')) {
        state.stepsSearch = el.value;
        renderPanelContent(true, true);
        return;
      }
      if (el.matches('[data-preset-name-input]')) {
        state.presetNameDraft = el.value;
        return;
      }
      if (el.matches('[data-fts-input]')) {
        const q = el.value;
        state.ftsQuery = q;
        if (ftsDebounceTimer) clearTimeout(ftsDebounceTimer);
        ftsDebounceTimer = setTimeout(() => { runFtsQuery(q); }, 180);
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
    if (!isCdpMode) return;
    if (capsuleShadow) {
      const runBtn = capsuleShadow.querySelector('.cx-running-btn');
      const pillBtn = capsuleShadow.querySelector('.cx-pill-btn');
      if (runBtn) runBtn.classList.toggle('is-open', Boolean(state.runningPinned || state.runningHoverOpen));
      if (pillBtn) pillBtn.classList.toggle('is-open', Boolean(state.panelOpen));
    }
    if (composerShadow) {
      const cPill = composerShadow.querySelector('.cx-composer-pill');
      if (cPill) cPill.classList.toggle('is-open', Boolean(state.panelOpen));
    }
  }

  function renderCapsule(force) {
    if (!isCdpMode || !capsuleShadow || state.dragging) return;
    if (state.capsulePress) {
      syncCapsuleOpenClasses();
      return;
    }
    const settings = (state.telemetry && state.telemetry.settings) || {};
    applyThemeAttrs(capsuleHost, settings);
    syncCapsuleDock();
    if (!capsuleHost.isConnected) return;
    const isFloating = capsuleHost.getAttribute('data-dock') === 'floating';
    const nextHtml = buildCapsuleInnerHtml(state.telemetry, { draggable: isFloating });
    if (force || nextHtml !== state.lastCapsuleHtml) {
      state.lastCapsuleHtml = nextHtml;
      const mount = capsuleShadow.querySelector('.cx-capsule-slot');
      if (mount) mount.innerHTML = nextHtml;
    }
    syncCapsuleOpenClasses();
  }

  function renderComposer(force) {
    if (!isCdpMode || !composerShadow) return;
    const settings = (state.telemetry && state.telemetry.settings) || {};
    applyThemeAttrs(composerHost, settings);
    syncComposerDock();
    if (!composerHost.isConnected) return;
    const nextHtml = buildComposerInnerHtml(state.telemetry);
    if (force || nextHtml !== state.lastComposerHtml) {
      state.lastComposerHtml = nextHtml;
      const mount = composerShadow.querySelector('.cx-composer-slot');
      if (mount) mount.innerHTML = nextHtml;
    }
    syncCapsuleOpenClasses();
  }

  function computePanelRenderSig(telemetry) {
    if (!telemetry) return '';
    const c = telemetry.activeConversation;
    const rl = telemetry.rateLimits;
    const an = telemetry.analytics;
    const st = telemetry.steps;
    const common = [
      state.activeTab,
      state.ftsOpen ? 1 : 0,
      telemetry.selectionMode,
      telemetry.selectedSessionId,
      c ? c.id + ':' + (c.isPendingNew ? 1 : 0) + ':' + c.modelLabel : 'none',
      (telemetry.recentSessions || []).length,
      JSON.stringify(telemetry.settings || {}),
    ].join('|');
    if (state.activeTab === 'overview') {
      return common + '|ov:' + [
        state.ctxAgentId,
        state.ratePopOpen ? 1 : 0,
        c ? [c.stepCount, c.latestTps, c.latestTtftMs, c.totalCostUsd, c.context?.usedTokens, c.activePhase, c.updatedAtMs, c.promptCacheState?.status, c.promptCacheState?.skipped].join(',') : '',
        rl ? [rl.primary?.usedPercent, rl.secondary?.usedPercent, rl.cycleStats?.primary5h?.steps, rl.rateEstimate?.models?.length].join(',') : '',
        telemetry.runningCount,
        (telemetry.runningSessions || []).map((r) => r.id + ':' + Math.floor((r.elapsedMs || 0) / 1000)).join(','),
      ].join('|');
    }
    if (state.activeTab === 'analytics') {
      return common + '|an:' + [
        state.analyticsChartMode,
        state.analyticsMetric,
        state.rankMode,
        state.modelsExpanded ? 1 : 0,
        state.hoverChartIdx,
        an ? [an.range, an.summary?.stepCount, an.summary?.totalTokens, an.summary?.costUsd, an.congestionRadar?.models?.length].join(',') : '',
      ].join('|');
    }
    if (state.activeTab === 'steps') {
      return common + '|st:' + [
        state.stepsSubView,
        state.stepsFilter,
        state.stepsSortKey,
        state.stepsSortDir,
        state.sessionChartMetric,
        state.stepsSearch,
        state.expandedTurns.size,
        st ? [st.totalStepCount, st.totalTurnCount, st.cacheAnomalySummary?.totalCount, st.items?.[0]?.timestampMs].join(',') : '',
      ].join('|');
    }
    return common + '|cfg:' + [state.slotEditorZone, telemetry.bridgeStatus?.connected ? 1 : 0, telemetry.bridgeStatus?.port || 0].join(',');
  }

  function renderPanelContent(forceRender, preserveInputFocus) {
    const root = isCdpMode ? portalShadow : webRoot;
    if (!root) return;
    if (!forceRender) {
      const activeEl = root.activeElement;
      if (activeEl && (activeEl.tagName === 'SELECT' || activeEl.tagName === 'INPUT')) return;
      const sig = computePanelRenderSig(state.telemetry);
      if (sig && sig === state.lastPanelRenderSig) {
        // Still keep standalone web topbar capsule fresh if needed
        if (!isCdpMode && webRoot) {
          const webCap = webRoot.querySelector('.cx-web-capsule-preview');
          if (webCap) {
            const capHtml = buildCapsuleInnerHtml(state.telemetry, { draggable: false, forceAll: true });
            if (capHtml !== state.lastCapsuleHtml) {
              state.lastCapsuleHtml = capHtml;
              webCap.innerHTML = capHtml;
            }
          }
        }
        return;
      }
      state.lastPanelRenderSig = sig;
    } else {
      state.lastPanelRenderSig = computePanelRenderSig(state.telemetry);
    }

    const stage = root.querySelector('[data-stage]');
    const prevScroll = stage ? stage.scrollTop : 0;

    const patchStepsListInPlace = (container) => {
      const targetSel = state.stepsSubView === 'turns' ? '.cx-turn-list' : '.cx-table-wrap';
      const oldEl = container.querySelector(targetSel);
      if (!oldEl) return false;
      const temp = document.createElement('div');
      temp.innerHTML = renderStepsView(state.telemetry);
      const nextEl = temp.querySelector(targetSel);
      if (nextEl) {
        oldEl.replaceWith(nextEl);
        return true;
      }
      return false;
    };

    if (isCdpMode) {
      const pop = portalShadow.querySelector('.cx-panel-popover');
      if (!pop) return;
      if (preserveInputFocus && state.activeTab === 'steps' && patchStepsListInPlace(pop)) return;
      pop.innerHTML = buildPanelAppHtml(state.telemetry);
      const nextStage = pop.querySelector('[data-stage]');
      if (nextStage) nextStage.scrollTop = prevScroll;
    } else if (webRoot) {
      const frame = webRoot.querySelector('.cx-web-frame');
      const webCap = webRoot.querySelector('.cx-web-capsule-preview');
      if (webCap) {
        const capHtml = buildCapsuleInnerHtml(state.telemetry, { draggable: false, forceAll: true });
        if (forceRender || capHtml !== state.lastCapsuleHtml) {
          state.lastCapsuleHtml = capHtml;
          webCap.innerHTML = capHtml;
        }
      }
      if (!frame) return;
      if (preserveInputFocus && state.activeTab === 'steps' && patchStepsListInPlace(frame)) return;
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
        state.lastPanelRenderSig = computePanelRenderSig(state.telemetry);
        pop.innerHTML = buildPanelAppHtml(state.telemetry);
      } else {
        renderPanelContent(false);
      }
      positionPopoverNearAnchor(state.panelAnchorEl || capsuleHost, pop, resolvePanelWidth(settings));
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
      renderComposer(Boolean(forceCapsule));
      renderPortal();
    } else if (webRoot) {
      applyThemeAttrs(document.documentElement, settings);
      applyThemeAttrs(webRoot, settings);
      renderPanelContent(false);
    }
    syncEdgeGlowAndOsNotify();
    renderToast();
  }

  function applyListPatchLocal(prevList, patch) {
    if (!patch || patch.mode === 'unchanged') return prevList || [];
    if (patch.mode !== 'prepend') return patch.items || prevList || [];
    const base = Array.isArray(prevList) ? prevList : [];
    const tail = base.slice(patch.replaceHeadCount || 0);
    const merged = [...(patch.items || []), ...tail];
    return patch.maxItems > 0 && merged.length > patch.maxItems ? merged.slice(0, patch.maxItems) : merged;
  }

  function applyTelemetryDelta(delta) {
    if (!delta) return false;
    if (delta.kind === 'full') {
      pushTelemetry(delta.snapshot);
      return true;
    }
    const base = state.telemetry;
    if (!base || base.seq !== delta.baseSeq) return false;
    if (delta.kind === 'noop') {
      state.telemetry = { ...base, seq: delta.seq, generatedAtMs: delta.generatedAtMs ?? base.generatedAtMs };
      return true;
    }
    const p = delta.patch || {};
    const next = { ...base, seq: delta.seq };
    for (const k of Object.keys(p)) {
      if (k === 'stepsPatch') continue;
      next[k] = p[k];
    }
    if (p.stepsPatch && base.steps) {
      const sp = p.stepsPatch;
      next.steps = {
        ...base.steps,
        totalStepCount: sp.totalStepCount,
        totalTurnCount: sp.totalTurnCount,
        quickFilterCounts: sp.quickFilterCounts,
        cacheAnomalySummary: sp.cacheAnomalySummary,
        trendSeries: sp.trendSeries,
        byModel: sp.byModel,
        items: applyListPatchLocal(base.steps.items, sp.itemsPatch),
        turns: applyListPatchLocal(base.steps.turns, sp.turnsPatch),
      };
    }
    pushTelemetry(next);
    return true;
  }

  function pushTelemetry(snapshot) {
    state.telemetry = snapshot;
    renderAll(false);
  }

  function tickPromptCacheUi() {
    if (disposed || !state.telemetry) return;
    const settings = state.telemetry.settings || {};
    const conv = state.telemetry.activeConversation;
    const hasTtlSlot =
      (settings.capsuleSlots || []).includes('cacheTtl') ||
      (settings.composerSlots || []).includes('cacheTtl');
    if (!settings.promptCacheAlertEnabled && !hasTtlSlot) return;
    const pcs = getLivePromptCacheState(conv, settings);
    if (pcs.status === 'idle') return;
    if (isCdpMode) {
      if (hasTtlSlot) renderCapsule(false);
      renderComposer(false);
    }
    syncEdgeGlowAndOsNotify();
    const scope = isCdpMode ? portalShadow : webRoot;
    const badge = scope && scope.querySelector('[data-live-ttl]');
    if (badge) {
      badge.textContent = '缓存 TTL ' + fmtRemainingTtl(pcs.remainingMs);
      badge.className = 'cx-badge ' + (pcs.status === 'expired' ? 'is-danger' : pcs.status === 'warning' ? 'is-warn' : 'is-ok');
    }
  }

  // ==================== Global Listeners ====================
  function clearCapsulePress() {
    if (!state.capsulePress) return;
    state.capsulePress = null;
    renderCapsule(false);
  }

  function onCapsulePointerEnd(event) {
    const press = state.capsulePress;
    if (press?.pointerId !== event.pointerId) return;
    if (event.type === 'pointercancel') {
      clearCapsulePress();
      return;
    }
    if (!press.activated && event.button === 0 && event.composedPath().includes(press.button)) {
      press.activated = true;
      press.button.click();
    }
    setTimeout(() => {
      if (!disposed && state.capsulePress === press) clearCapsulePress();
    }, 150);
  }

  function onDocPointerDown(e) {
    if (state.shareModal) return;
    if (!state.panelOpen && !state.runningPinned && !state.ratePopOpen) return;
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    if (isCdpMode && (path.includes(capsuleHost) || path.includes(composerHost) || path.includes(portalHost))) return;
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
    renderComposer(true);
  }

  function onDocKeyDown(e) {
    if (state.shareModal && e.key === 'Escape') {
      state.shareModal = null;
      renderShareModal();
      return;
    }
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
        renderComposer(true);
      }
    } else if (e.key === '1') { state.activeTab = 'overview'; state.ratePopOpen = false; state.ratePopPinned = false; renderPanelContent(true); if (isCdpMode) renderPortal(); }
    else if (e.key === '2') { state.activeTab = 'analytics'; state.ratePopOpen = false; state.ratePopPinned = false; renderPanelContent(true); if (isCdpMode) renderPortal(); }
    else if (e.key === '3') { state.activeTab = 'steps'; state.ratePopOpen = false; state.ratePopPinned = false; renderPanelContent(true); if (isCdpMode) renderPortal(); }
    else if (e.key === '4') { state.activeTab = 'settings'; state.ratePopOpen = false; state.ratePopPinned = false; renderPanelContent(true); if (isCdpMode) renderPortal(); }
  }

  function onWindowResize() {
    renderCapsule(false);
    renderComposer(false);
    if (state.panelOpen || state.hoverOpen || state.runningPinned || state.runningHoverOpen) renderPortal();
  }

  // ==================== Mount: CDP Overlay ====================
  function mountCdpOverlay() {
    document.getElementById(CAPSULE_ID)?.remove();
    document.getElementById(COMPOSER_ID)?.remove();
    document.getElementById(PORTAL_ID)?.remove();
    document.getElementById(EDGE_GLOW_ID)?.remove();

    capsuleHost = document.createElement('div');
    capsuleHost.id = CAPSULE_ID;
    capsuleHost.className = 'cx-capsule-host';
    capsuleShadow = capsuleHost.attachShadow({ mode: 'open' });
    capsuleShadow.innerHTML = '<style>' + (boot.stylesCss || '') + '</style><div class="cx-capsule-slot"></div>';

    composerHost = document.createElement('div');
    composerHost.id = COMPOSER_ID;
    composerHost.className = 'cx-composer-host';
    composerShadow = composerHost.attachShadow({ mode: 'open' });
    composerShadow.innerHTML = '<style>' + (boot.stylesCss || '') + '</style><div class="cx-composer-slot"></div>';

    portalHost = document.createElement('div');
    portalHost.id = PORTAL_ID;
    portalHost.className = 'cx-portal-host';
    portalShadow = portalHost.attachShadow({ mode: 'open' });
    portalShadow.innerHTML = '<style>' + (boot.stylesCss || '') + '</style><div class="cx-portal-layer"></div><div class="cx-modal-slot"></div>';
    document.body.appendChild(portalHost);

    bindInteractiveEvents(capsuleShadow);
    bindInteractiveEvents(composerShadow);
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

    // Separate, flicker-free hover controllers for `.cx-running-btn` and `.cx-pill-btn` (unified hover kept)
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
      const target = e.target;
      const grip = target?.closest?.('[data-act="drag"]');
      if (!grip) {
        const button = target?.closest?.('button[data-act]');
        if (e.isPrimary && e.button === 0 && button) {
          state.capsulePress = { pointerId: e.pointerId, button, activated: false };
        }
        return;
      }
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
    window.addEventListener('pointerup', onCapsulePointerEnd, true);
    window.addEventListener('pointercancel', onCapsulePointerEnd, true);
    window.addEventListener('blur', clearCapsulePress);

    let dockScheduled = false;
    dockObserver = new MutationObserver(() => {
      if (dockScheduled || disposed) return;
      dockScheduled = true;
      requestAnimationFrame(() => { dockScheduled = false; syncCapsuleDock(); syncComposerDock(); });
    });
    dockObserver.observe(document.body, { childList: true, subtree: true });

    themeObserver = new MutationObserver(() => { renderAll(true); });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-color-scheme', 'class'] });

    liveTickTimer = setInterval(() => {
      if (!disposed && (state.panelOpen || state.hoverOpen) && state.telemetry) renderPortal();
    }, 30_000);
    cacheTickTimer = setInterval(tickPromptCacheUi, 1000);

    syncCapsuleDock();
    syncComposerDock();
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
      '<div class="cx-web-frame"></div>' +
      '<div class="cx-modal-slot"></div>';

    bindInteractiveEvents(webRoot);
    document.addEventListener('pointerdown', onDocPointerDown, true);
    document.addEventListener('keydown', onDocKeyDown);
    cacheTickTimer = setInterval(tickPromptCacheUi, 1000);

    fetch('/api/telemetry').then((r) => r.json()).then((snap) => pushTelemetry(snap)).catch(() => {});
    try {
      sseSource = new EventSource('/api/events');
      sseSource.addEventListener('telemetry', (ev) => {
        try { pushTelemetry(JSON.parse(ev.data)); } catch {}
      });
      sseSource.addEventListener('telemetry_delta', (ev) => {
        try {
          const ok = applyTelemetryDelta(JSON.parse(ev.data));
          if (!ok) {
            fetch('/api/telemetry').then((r) => r.json()).then((snap) => pushTelemetry(snap)).catch(() => {});
          }
        } catch {}
      });
    } catch {}
  }

  function dispose() {
    disposed = true;
    if (hoverCloseTimer) clearTimeout(hoverCloseTimer);
    if (runningCloseTimer) clearTimeout(runningCloseTimer);
    if (ratePopCloseTimer) clearTimeout(ratePopCloseTimer);
    if (ftsDebounceTimer) clearTimeout(ftsDebounceTimer);
    if (state.toastTimer) clearTimeout(state.toastTimer);
    if (liveTickTimer) clearInterval(liveTickTimer);
    if (cacheTickTimer) clearInterval(cacheTickTimer);
    if (dockObserver) { dockObserver.disconnect(); dockObserver = null; }
    if (themeObserver) { themeObserver.disconnect(); themeObserver = null; }
    if (sseSource) { sseSource.close(); sseSource = null; }
    document.removeEventListener('pointerdown', onDocPointerDown, true);
    document.removeEventListener('keydown', onDocKeyDown, true);
    window.removeEventListener('resize', onWindowResize);
    window.removeEventListener('pointerup', onCapsulePointerEnd, true);
    window.removeEventListener('pointercancel', onCapsulePointerEnd, true);
    window.removeEventListener('blur', clearCapsulePress);
    if (capsuleHost) { capsuleHost.remove(); capsuleHost = null; }
    if (composerHost) { composerHost.remove(); composerHost = null; }
    if (portalHost) { portalHost.remove(); portalHost = null; }
    if (edgeGlowHost) { edgeGlowHost.remove(); edgeGlowHost = null; }
    if (window[OVERLAY_KEY] && window[OVERLAY_KEY].version === boot.bundleVersion) {
      delete window[OVERLAY_KEY];
    }
  }

  window[OVERLAY_KEY] = {
    version: boot.bundleVersion || '1.5.1',
    pushTelemetry,
    applyTelemetryDelta,
    resolveRpc,
    dispose,
  };

  if (isCdpMode) mountCdpOverlay();
  else mountStandaloneWeb();
})();
