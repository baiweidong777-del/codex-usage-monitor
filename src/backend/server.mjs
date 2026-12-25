/**
 * @fileoverview Local loopback HTTP + SSE server (127.0.0.1) serving the standalone Web UI
 * and JSON telemetry/control APIs.
 */

import http from 'node:http';
import { DEFAULT_HTTP_HOST, DEFAULT_HTTP_PORT } from '../shared/constants.mjs';
import { computeTelemetryDelta } from './telemetry-delta.mjs';

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBodyJson(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function buildStandaloneHtml(bundle) {
  const bootConfig = JSON.stringify({
    mode: 'web',
    bundleVersion: bundle.version,
  });
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Codex Usage &amp; Speed Monitor</title>
  <style>${bundle.stylesCss}</style>
</head>
<body class="cx-web-body">
  <div id="cx-web-root"></div>
  <script>
    window.__CODEX_USAGE_MONITOR_BOOT__ = ${bootConfig};
  </script>
  <script>${bundle.clientJs}</script>
</body>
</html>`;
}

export class MonitorHttpServer {
  constructor({
    host = DEFAULT_HTTP_HOST,
    port = DEFAULT_HTTP_PORT,
    getBundle,
    getTelemetry,
    onAction,
  }) {
    this.host = host;
    this.port = port;
    this.getBundle = getBundle;
    this.getTelemetry = getTelemetry;
    this.onAction = onAction;
    this.server = null;
    this.sseClients = new Set(); // Set<{ res, lastSnap }>
    this.snapshotHistory = new Map(); // seq -> snapshot (bounded ring for displayDelta=1 HTTP polling)
    this.boundPort = 0;
  }

  #rememberSnapshot(snap) {
    if (!snap || typeof snap.seq !== 'number') return;
    this.snapshotHistory.set(snap.seq, snap);
    while (this.snapshotHistory.size > 6) {
      const oldest = this.snapshotHistory.keys().next().value;
      this.snapshotHistory.delete(oldest);
    }
  }

  start() {
    return new Promise((resolve, reject) => {
      const server = http.createServer(async (req, res) => {
        try {
          await this.#handleRequest(req, res);
        } catch (err) {
          if (!res.headersSent) {
            sendJson(res, 500, { ok: false, error: String(err?.message || err) });
          }
        }
      });

      server.on('error', (err) => {
        reject(err);
      });

      server.listen(this.port, this.host, () => {
        const addr = server.address();
        this.boundPort = typeof addr === 'object' && addr ? addr.port : this.port;
        this.server = server;
        resolve({ host: this.host, port: this.boundPort });
      });
    });
  }

  broadcastTelemetry(snapshot) {
    this.#rememberSnapshot(snapshot);
    if (this.sseClients.size === 0) return;
    for (const client of this.sseClients) {
      try {
        const delta = client.lastSnap
          ? computeTelemetryDelta(client.lastSnap, snapshot, { listPatches: true })
          : null;
        if (delta && delta.kind === 'noop') {
          client.lastSnap = snapshot;
          continue;
        }
        const msg = delta && delta.kind === 'delta'
          ? `event: telemetry_delta\ndata: ${JSON.stringify(delta)}\n\n`
          : `event: telemetry\ndata: ${JSON.stringify(snapshot)}\n\n`;
        client.res.write(msg);
        client.lastSnap = snapshot;
      } catch {
        this.sseClients.delete(client);
      }
    }
  }

  async stop() {
    for (const client of this.sseClients) {
      try { client.res.end(); } catch {}
    }
    this.sseClients.clear();
    if (!this.server) return;
    await new Promise((resolve) => {
      this.server.close(() => resolve());
    });
    this.server = null;
  }

  async #handleRequest(req, res) {
    const url = new URL(req.url || '/', `http://${this.host}:${this.boundPort || this.port}`);
    const pathname = url.pathname;

    if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      const html = buildStandaloneHtml(this.getBundle());
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(html);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/health') {
      sendJson(res, 200, { ok: true, port: this.boundPort });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/telemetry') {
      const range = url.searchParams.get('range') || undefined;
      const sessionId = url.searchParams.get('session') ?? url.searchParams.get('sessionId') ?? undefined;
      if (range) await this.onAction('setAnalyticsRange', { range });
      if (sessionId !== undefined) await this.onAction('selectSession', { sessionId });
      const snap = await this.getTelemetry({ forceRefresh: url.searchParams.get('refresh') === '1' });
      this.#rememberSnapshot(snap);

      const wantDelta = url.searchParams.get('displayDelta') === '1';
      const wantPatches = url.searchParams.get('listPatches') !== '0';
      const sinceSeq = Number(url.searchParams.get('sinceSeq') || 0);
      if (wantDelta && sinceSeq > 0) {
        const base = this.snapshotHistory.get(sinceSeq);
        if (base) {
          const delta = computeTelemetryDelta(base, snap, { listPatches: wantPatches });
          sendJson(res, 200, delta);
          return;
        }
        sendJson(res, 200, { kind: 'full', seq: snap.seq || 0, snapshot: snap });
        return;
      }
      sendJson(res, 200, snap);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      const snap = await this.getTelemetry();
      this.#rememberSnapshot(snap);
      const client = { res, lastSnap: snap };
      this.sseClients.add(client);
      req.on('close', () => {
        this.sseClients.delete(client);
      });
      res.write(`event: telemetry\ndata: ${JSON.stringify(snap)}\n\n`);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/action') {
      const body = await readBodyJson(req);
      const data = await this.onAction(String(body.action || ''), body.payload || {});
      sendJson(res, 200, { ok: true, data });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/search') {
      const q = url.searchParams.get('q') || '';
      const limit = Number(url.searchParams.get('limit') || 25);
      const data = await this.onAction('searchSessions', { query: q, limit });
      sendJson(res, 200, { ok: true, data });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/export') {
      const format = url.searchParams.get('format') || 'md';
      const exported = await this.onAction('exportReport', { format });
      res.writeHead(200, {
        'Content-Type': exported.mimeType,
        'Content-Disposition': `attachment; filename="${exported.filename}"`,
        'Cache-Control': 'no-store',
      });
      res.end(exported.content);
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not Found' });
  }
}
