/**
 * @fileoverview Zero-dependency Chrome DevTools Protocol (CDP) client built on Node.js native WebSocket.
 * Probes local Codex Desktop debugging ports (e.g. 9229, 9222) and DevToolsActivePort without touching app.asar.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_CDP_PORTS } from '../shared/constants.mjs';

export function discoverCandidateCdpPorts(configuredPorts = DEFAULT_CDP_PORTS, env = process.env) {
  const ports = [];
  const pushPort = (p) => {
    const n = Number(p);
    if (Number.isInteger(n) && n >= 1024 && n <= 65535 && !ports.includes(n)) {
      ports.push(n);
    }
  };

  if (env?.CODEX_CDP_PORT) pushPort(env.CODEX_CDP_PORT);
  for (const p of configuredPorts || DEFAULT_CDP_PORTS) pushPort(p);

  // Check Codex Electron DevToolsActivePort if present
  const appData = env?.APPDATA || '';
  if (appData) {
    const activePortFiles = [
      join(appData, 'Codex', 'web', 'Codex', 'DevToolsActivePort'),
      join(appData, 'Codex', 'DevToolsActivePort'),
      join(appData, 'ChatGPT', 'DevToolsActivePort'),
    ];
    for (const f of activePortFiles) {
      if (!existsSync(f)) continue;
      try {
        const firstLine = readFileSync(f, 'utf8').split(/\r?\n/)[0]?.trim();
        pushPort(firstLine);
      } catch {}
    }
  }

  for (const p of DEFAULT_CDP_PORTS) pushPort(p);
  return ports;
}

export function isCodexMainPageTarget(target) {
  if (!target || target.type !== 'page' || !target.webSocketDebuggerUrl) return false;
  const url = String(target.url || '');
  if (!url || url.startsWith('devtools://') || url.startsWith('chrome-extension://')) return false;
  if (url.startsWith('app://')) return true;
  if (/chatgpt\.com|codex/i.test(url)) return true;
  return false;
}

export async function probeCodexCdpTarget(ports = DEFAULT_CDP_PORTS, timeoutMs = 1500) {
  for (const port of ports) {
    const baseUrl = `http://127.0.0.1:${port}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${baseUrl}/json/list`, { signal: controller.signal });
      if (!res.ok) continue;
      const targets = await res.json();
      if (!Array.isArray(targets)) continue;
      const match = targets.find(isCodexMainPageTarget);
      if (match) {
        return {
          port,
          baseUrl,
          target: match,
        };
      }
    } catch {
      // Port not open or not CDP
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

export class CdpSession {
  constructor({ wsUrl, originUrl, onBindingCalled = null, onClose = null }) {
    this.wsUrl = wsUrl;
    this.originUrl = originUrl;
    this.onBindingCalled = onBindingCalled;
    this.onClose = onClose;
    this.ws = null;
    this.seq = 1;
    this.pending = new Map();
    this.connected = false;
  }

  async connect(timeoutMs = 4000) {
    const ws = new WebSocket(this.wsUrl, {
      headers: this.originUrl ? { Origin: this.originUrl } : undefined,
    });
    this.ws = ws;

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try { ws.close(); } catch {}
        reject(new Error('CDP WebSocket connect timeout'));
      }, timeoutMs);

      ws.addEventListener('open', () => {
        clearTimeout(timer);
        this.connected = true;
        resolve();
      }, { once: true });

      ws.addEventListener('error', (err) => {
        clearTimeout(timer);
        reject(new Error(err?.message || 'CDP WebSocket error'));
      }, { once: true });
    });

    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) entry.reject(new Error(msg.error.message || 'CDP error'));
        else entry.resolve(msg.result);
        return;
      }
      if (msg.method === 'Runtime.bindingCalled' && typeof this.onBindingCalled === 'function') {
        try {
          this.onBindingCalled(msg.params);
        } catch {}
      }
    });

    ws.addEventListener('close', () => {
      this.connected = false;
      for (const [, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error('CDP connection closed'));
      }
      this.pending.clear();
      if (typeof this.onClose === 'function') {
        try { this.onClose(); } catch {}
      }
    });
  }

  send(method, params = {}, timeoutMs = 8000) {
    if (!this.connected || !this.ws) {
      return Promise.reject(new Error('CDP not connected'));
    }
    const id = this.seq++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  async evaluate(expression, { returnByValue = true, awaitPromise = false } = {}) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue,
      awaitPromise,
      silent: false,
    });
    if (res?.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || 'Runtime.evaluate exception');
    }
    return res?.result?.value;
  }

  close() {
    this.connected = false;
    if (this.ws) {
      try { this.ws.close(); } catch {}
      this.ws = null;
    }
  }
}
