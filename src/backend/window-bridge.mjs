/**
 * @fileoverview Non-destructive CDP Window Bridge for OpenAI Codex Desktop.
 * Injects the Shadow DOM capsule & 4-tab overlay panel into memory via CDP,
 * establishes a CSP-immune bidirectional RPC channel via Runtime.addBinding,
 * reads active thread title/ID/theme from the Codex renderer, and cleanly unmounts on exit.
 */

import { OVERLAY_GLOBAL_KEY, OVERLAY_RPC_BINDING } from '../shared/constants.mjs';
import { CdpSession, discoverCandidateCdpPorts, probeCodexCdpTarget } from './cdp-client.mjs';
import { computeTelemetryDelta } from './telemetry-delta.mjs';

export class CodexWindowBridge {
  constructor({
    getBundle,
    getSettings,
    onAction,
    onHostStateChange = null,
    onStatusChange = null,
  }) {
    this.getBundle = getBundle;
    this.getSettings = getSettings;
    this.onAction = onAction;
    this.onHostStateChange = onHostStateChange;
    this.onStatusChange = onStatusChange;

    this.session = null;
    this.targetInfo = null;
    this.injectedVersion = '';
    this.lastPushedSnapshot = null;
    this.hostState = { title: '', threadId: '', urlThreadId: '', isPendingNewSession: false, theme: 'light' };
    this.running = false;
    this.reconnecting = false;
    this.probeTimer = null;
    this.lastError = '';
  }

  getStatus() {
    return {
      connected: Boolean(this.session?.connected),
      port: this.targetInfo?.port || null,
      targetId: this.targetInfo?.target?.id || '',
      targetTitle: this.hostState.title || this.targetInfo?.target?.title || '',
      theme: this.hostState.theme || 'light',
      lastError: this.lastError,
    };
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.#tickConnect();
    this.probeTimer = setInterval(() => {
      this.#tickConnect();
    }, 3000);
  }

  async stop() {
    this.running = false;
    if (this.probeTimer) {
      clearInterval(this.probeTimer);
      this.probeTimer = null;
    }
    await this.disposeOverlayInHost();
    if (this.session) {
      this.session.close();
      this.session = null;
    }
    this.targetInfo = null;
    this.injectedVersion = '';
    this.#emitStatus();
  }

  #emitStatus() {
    if (typeof this.onStatusChange === 'function') {
      try { this.onStatusChange(this.getStatus()); } catch {}
    }
  }

  async #tickConnect() {
    if (!this.running || this.reconnecting) return;
    const settings = this.getSettings();
    if (settings?.mountMode === 'disabled') {
      if (this.session?.connected) {
        await this.disposeOverlayInHost();
      }
      return;
    }

    if (this.session?.connected) {
      // Verify overlay is still mounted (survives SPA reload / navigation)
      try {
        const alive = await this.session.evaluate(
          `Boolean(window[${JSON.stringify(OVERLAY_GLOBAL_KEY)}] && window[${JSON.stringify(OVERLAY_GLOBAL_KEY)}].version === ${JSON.stringify(this.injectedVersion)})`
        );
        if (!alive) {
          await this.#injectBundle();
        }
      } catch {
        // Disconnect will trigger reconnect next tick
      }
      return;
    }

    this.reconnecting = true;
    try {
      const ports = discoverCandidateCdpPorts(settings?.cdpPorts);
      const found = await probeCodexCdpTarget(ports);
      if (!found) {
        this.lastError = `未检测到 Codex 调试端口 (${ports.join(', ')})`;
        this.#emitStatus();
        return;
      }

      const session = new CdpSession({
        wsUrl: found.target.webSocketDebuggerUrl,
        originUrl: found.baseUrl,
        onBindingCalled: (params) => this.#handleBindingCalled(params),
        onClose: () => {
          if (this.session === session) {
            this.session = null;
            this.targetInfo = null;
            this.injectedVersion = '';
            this.lastPushedSnapshot = null;
            this.#emitStatus();
          }
        },
      });

      await session.connect();
      await session.send('Runtime.enable');
      await session.send('Runtime.addBinding', { name: OVERLAY_RPC_BINDING });

      this.session = session;
      this.targetInfo = found;
      this.lastError = '';
      await this.#injectBundle();
      await this.pollHostState();
      this.#emitStatus();
    } catch (err) {
      this.lastError = String(err?.message || err);
      this.#emitStatus();
    } finally {
      this.reconnecting = false;
    }
  }

  async #injectBundle() {
    if (!this.session?.connected) return;
    const bundle = this.getBundle();
    const configJson = JSON.stringify({
      mode: 'cdp',
      bundleVersion: bundle.version,
      stylesCss: bundle.stylesCss,
      rpcBinding: OVERLAY_RPC_BINDING,
    });

    const expr = `(() => {
      window.__CODEX_USAGE_MONITOR_BOOT__ = ${configJson};
      ${bundle.clientJs}
      return Boolean(window[${JSON.stringify(OVERLAY_GLOBAL_KEY)}]);
    })()`;

    await this.session.evaluate(expr);
    this.injectedVersion = bundle.version;
    this.lastPushedSnapshot = null;
  }

  async disposeOverlayInHost() {
    if (!this.session?.connected) return;
    try {
      await this.session.evaluate(`(() => {
        try { window[${JSON.stringify(OVERLAY_GLOBAL_KEY)}]?.dispose?.(); } catch {}
        return true;
      })()`);
      this.injectedVersion = '';
      this.lastPushedSnapshot = null;
    } catch {}
  }

  async pollHostState() {
    if (!this.session?.connected) return this.hostState;
    try {
      const next = await this.session.evaluate(`(() => {
        const title = String(document.title || '').trim();
        const dt = String(document.documentElement.getAttribute('data-theme') || document.documentElement.getAttribute('data-color-scheme') || '').toLowerCase();
        let theme = dt === 'dark' ? 'dark' : dt === 'light' ? 'light' : '';
        if (!theme) {
          const cs = getComputedStyle(document.documentElement).colorScheme || '';
          theme = cs.includes('dark') ? 'dark' : 'light';
        }
        const href = String(location.pathname || '') + String(location.search || '') + String(location.hash || '');
        const uuidMatch = href.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
        const urlThreadId = uuidMatch ? uuidMatch[1] : '';

        // Detect blank "New chat" screen so stale metrics from the previous conversation do not bleed through
        const toolbar = document.querySelector('[class*="@container/app-shell-header-toolbar"]');
        const headerText = String(toolbar?.querySelector('h1, h2, [data-testid*="title"]')?.textContent || '').trim();
        const effectiveTitle = headerText || title;
        const lowerTitle = effectiveTitle.toLowerCase();
        const genericNew = !lowerTitle || ['codex', 'chatgpt', '新聊天', 'new chat', 'new thread', '新对话'].includes(lowerTitle);
        const isNewRoute = /^\/(?:new|chat)?(?:[?#]|$)/i.test(String(location.pathname || '/'));
        const mainEl = document.querySelector('main');
        const hasTurnsDom = Boolean(mainEl && mainEl.querySelector('[data-message-author-role], article, [data-testid*="conversation-turn"], [data-testid*="message"]'));
        const isPendingNewSession = Boolean(!urlThreadId && ((genericNew && !hasTurnsDom) || (isNewRoute && !hasTurnsDom)));

        let threadId = urlThreadId;
        if (!threadId && !isPendingNewSession) {
          try {
            const raw = localStorage.getItem('codexThreadScroll');
            if (raw) {
              const parsed = JSON.parse(raw);
              const entries = parsed && typeof parsed.entries === 'object' ? parsed.entries : null;
              if (entries) {
                let bestAt = 0;
                for (const [id, info] of Object.entries(entries)) {
                  const at = Number(info?.at || 0);
                  if (at > bestAt) { bestAt = at; threadId = id; }
                }
              }
            }
          } catch {}
        }
        return { title: effectiveTitle, threadId, urlThreadId, isPendingNewSession, theme };
      })()`);

      if (next && typeof next === 'object') {
        const changed =
          next.title !== this.hostState.title ||
          next.threadId !== this.hostState.threadId ||
          next.urlThreadId !== this.hostState.urlThreadId ||
          Boolean(next.isPendingNewSession) !== Boolean(this.hostState.isPendingNewSession) ||
          next.theme !== this.hostState.theme;
        this.hostState = {
          title: String(next.title || ''),
          threadId: String(next.threadId || ''),
          urlThreadId: String(next.urlThreadId || ''),
          isPendingNewSession: Boolean(next.isPendingNewSession),
          theme: next.theme === 'dark' ? 'dark' : 'light',
        };
        if (changed && typeof this.onHostStateChange === 'function') {
          this.onHostStateChange(this.hostState);
        }
      }
    } catch {
      // Ignore transient evaluation errors during page transitions
    }
    return this.hostState;
  }

  async pushTelemetry(snapshot, { forceFull = false } = {}) {
    if (!this.session?.connected) return false;
    const settings = this.getSettings();
    if (settings?.mountMode === 'disabled') {
      await this.disposeOverlayInHost();
      return false;
    }
    try {
      const delta = !forceFull && this.lastPushedSnapshot
        ? computeTelemetryDelta(this.lastPushedSnapshot, snapshot, { listPatches: true })
        : { kind: 'full', seq: snapshot.seq || 0, snapshot };

      if (!delta) return false;
      if (delta.kind === 'noop') {
        this.lastPushedSnapshot = snapshot;
        return true;
      }

      const deltaJson = JSON.stringify(delta);
      const status = await this.session.evaluate(`(() => {
        const ov = window[${JSON.stringify(OVERLAY_GLOBAL_KEY)}];
        if (!ov) return 'missing';
        if (typeof ov.applyTelemetryDelta === 'function') {
          return ov.applyTelemetryDelta(${deltaJson}) ? 'ok' : 'resync';
        }
        if (typeof ov.pushTelemetry === 'function' && ${delta.kind === 'full' ? 'true' : 'false'}) {
          ov.pushTelemetry(${delta.kind === 'full' ? JSON.stringify(snapshot) : 'null'});
          return 'ok';
        }
        return 'resync';
      })()`);

      if (status === 'missing') {
        await this.#injectBundle();
        const fullJson = JSON.stringify(snapshot);
        await this.session.evaluate(`(() => {
          window[${JSON.stringify(OVERLAY_GLOBAL_KEY)}]?.pushTelemetry?.(${fullJson});
          return true;
        })()`);
      } else if (status === 'resync') {
        const fullJson = JSON.stringify(snapshot);
        await this.session.evaluate(`(() => {
          window[${JSON.stringify(OVERLAY_GLOBAL_KEY)}]?.pushTelemetry?.(${fullJson});
          return true;
        })()`);
      }
      this.lastPushedSnapshot = snapshot;
      return true;
    } catch {
      return false;
    }
  }

  async #handleBindingCalled(params) {
    if (!params || params.name !== OVERLAY_RPC_BINDING) return;
    let req;
    try {
      req = JSON.parse(String(params.payload || '{}'));
    } catch {
      return;
    }
    const reqId = req?.reqId;
    const action = String(req?.action || '');
    const payload = req?.payload || {};

    let response;
    try {
      const data = await this.onAction(action, payload);
      response = { reqId, ok: true, data };
    } catch (err) {
      response = { reqId, ok: false, error: String(err?.message || err) };
    }

    if (reqId && this.session?.connected) {
      try {
        await this.session.evaluate(`(() => {
          window[${JSON.stringify(OVERLAY_GLOBAL_KEY)}]?.resolveRpc?.(${JSON.stringify(response)});
        })()`);
      } catch {}
    }
  }
}
