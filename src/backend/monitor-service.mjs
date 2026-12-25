/**
 * @fileoverview Unified Codex Usage Monitor service coordinating local scanning,
 * telemetry building, CDP Desktop overlay injection, and standalone loopback HTTP server.
 */

import { BUILTIN_LAYOUT_PRESETS, DEFAULT_HTTP_HOST, DEFAULT_HTTP_PORT, PLUGIN_VERSION } from '../shared/constants.mjs';
import { AnalyticsCache } from './analytics.mjs';
import { resolveCodexHome } from './codex-paths.mjs';
import { CodexScanner } from './codex-scanner.mjs';
import { resolveDataDir, SettingsStore } from './config.mjs';
import { releaseDaemonLease, terminateStaleDaemon, writeDaemonLease } from './daemon-lock.mjs';
import { exportMarkdownReport, exportStepsCsv } from './exporter.mjs';
import { PricingCatalog } from './pricing.mjs';
import { MonitorHttpServer } from './server.mjs';
import { SessionSearchIndex } from './session-search.mjs';
import { buildTelemetrySnapshot } from './telemetry-builder.mjs';
import { CodexWindowBridge } from './window-bridge.mjs';
import { loadUiBundle } from '../ui/bundle.mjs';

export class CodexMonitorService {
  constructor({
    codexHome = resolveCodexHome(),
    dataDir = resolveDataDir(),
    httpHost = DEFAULT_HTTP_HOST,
    httpPort = DEFAULT_HTTP_PORT,
    enableCdp = true,
    enableHttp = true,
    singleInstance = false,
    watchCodex = false,
    cdpPorts = null,
    logger = console,
  } = {}) {
    this.codexHome = codexHome;
    this.dataDir = dataDir;
    this.singleInstance = singleInstance;
    this.watchCodex = watchCodex;
    this.everConnectedCdp = false;
    this.cdpDisconnectedSinceMs = 0;
    this.settingsStore = new SettingsStore(dataDir);
    if (Array.isArray(cdpPorts) && cdpPorts.length > 0) {
      this.settingsStore.update({ cdpPorts });
    }
    this.pricingCatalog = new PricingCatalog();
    this.scanner = new CodexScanner({
      codexHome,
      pricingCatalog: this.pricingCatalog,
    });

    this.enableCdp = enableCdp;
    this.enableHttp = enableHttp;
    this.httpHost = httpHost;
    this.httpPort = httpPort;
    this.logger = logger;

    this.selectedSessionId = '';
    this.analyticsRange = '7d';
    this.latestSnapshot = null;
    this.lastScanResult = null;
    this.snapshotSeq = 0;
    this.analyticsCache = new AnalyticsCache();
    this.skippedCacheStepTsMs = 0;
    this.searchIndex = new SessionSearchIndex({ dataDir });
    this.lastPushedSig = '';
    this.lastPushAtMs = 0;
    this.lastIdleScanAtMs = 0;
    this.pollTimer = null;
    this.hydrateTimer = null;
    this.started = false;

    this.bridge = new CodexWindowBridge({
      getBundle: () => loadUiBundle(),
      getSettings: () => this.settingsStore.get(),
      onAction: (action, payload) => this.handleAction(action, payload),
      onHostStateChange: () => {
        this.refreshAndPush({ forcePush: true }).catch(() => {});
      },
      onStatusChange: (status) => {
        if (status?.connected) {
          this.everConnectedCdp = true;
          this.cdpDisconnectedSinceMs = 0;
          this.refreshAndPush({ forcePush: true }).catch(() => {});
        } else {
          if (this.everConnectedCdp && !this.cdpDisconnectedSinceMs) {
            this.cdpDisconnectedSinceMs = Date.now();
          }
          if (this.latestSnapshot) {
            this.latestSnapshot.bridgeStatus = this.bridge.getStatus();
            this.httpServer?.broadcastTelemetry(this.latestSnapshot);
          }
        }
      },
    });

    this.httpServer = enableHttp
      ? new MonitorHttpServer({
          host: httpHost,
          port: httpPort,
          getBundle: () => loadUiBundle(),
          getTelemetry: ({ forceRefresh = false } = {}) =>
            forceRefresh || !this.latestSnapshot ? this.refreshAndPush() : Promise.resolve(this.latestSnapshot),
          onAction: (action, payload) => this.handleAction(action, payload),
        })
      : null;
  }

  #claimSingleInstance(port = 0) {
    if (!this.singleInstance) return;
    terminateStaleDaemon(this.dataDir, process.pid);
    writeDaemonLease(this.dataDir, {
      pid: process.pid,
      version: PLUGIN_VERSION,
      port,
    });
  }

  #releaseSingleInstance() {
    if (!this.singleInstance) return;
    releaseDaemonLease(this.dataDir, process.pid);
  }

  async start() {
    if (this.started) return { httpPort: this.httpServer?.boundPort || 0 };
    this.#claimSingleInstance(this.httpPort);
    this.started = true;

    let boundPort = 0;
    if (this.httpServer) {
      try {
        const res = await this.httpServer.start();
        boundPort = res.port;
      } catch (err) {
        // If default port is occupied by another instance, bind ephemeral port
        if (err?.code === 'EADDRINUSE' && this.httpPort !== 0) {
          this.httpServer.port = 0;
          const res = await this.httpServer.start();
          boundPort = res.port;
        } else {
          throw err;
        }
      }
    }

    if (this.enableCdp) {
      this.bridge.start();
    }

    // Fast initial scan (recent sessions) so capsule mounts in <300ms, then hydrate full history asynchronously
    await this.refreshAndPush({ maxHistoryRollouts: 12 });
    this.hydrateTimer = setTimeout(() => {
      this.hydrateTimer = null;
      if (this.started) this.refreshAndPush({ maxHistoryRollouts: 160 }).catch(() => {});
    }, 400);
    this.#schedulePoll();
    return { httpHost: this.httpHost, httpPort: boundPort };
  }

  #schedulePoll() {
    if (this.pollTimer) clearInterval(this.pollTimer);
    const intervalMs = this.settingsStore.get().pollIntervalMs || 1200;
    this.pollTimer = setInterval(() => {
      if (
        this.watchCodex &&
        this.everConnectedCdp &&
        !this.bridge.session?.connected &&
        this.cdpDisconnectedSinceMs > 0 &&
        Date.now() - this.cdpDisconnectedSinceMs > 45_000
      ) {
        this.stop().finally(() => process.exit(0));
        return;
      }
      const hasActiveConsumer =
        Boolean(this.bridge.session?.connected) ||
        Boolean(this.httpServer && this.httpServer.sseClients.size > 0);
      if (!hasActiveConsumer && this.latestSnapshot && Date.now() - this.lastIdleScanAtMs < 15_000) {
        return;
      }
      this.lastIdleScanAtMs = Date.now();
      this.refreshAndPush().catch(() => {});
    }, intervalMs);
  }

  #snapshotSignature(snap) {
    const c = snap?.activeConversation;
    const rl = snap?.rateLimits;
    return JSON.stringify({
      v: snap?.version,
      sel: snap?.selectedSessionId,
      mode: snap?.selectionMode,
      run: snap?.runningCount,
      id: c?.id,
      pend: Boolean(c?.isPendingNew),
      steps: c?.stepCount,
      upd: c?.updatedAtMs,
      phase: c?.activePhase,
      tps: c?.latestTps,
      ttft: c?.latestTtftMs,
      ctx: c?.context?.usedTokens,
      p5: rl?.primary?.usedPercent,
      pw: rl?.secondary?.usedPercent,
      anRange: snap?.analytics?.range,
      anSteps: snap?.analytics?.summary?.stepCount,
      st: snap?.settings,
      theme: snap?.bridgeStatus?.theme,
    });
  }

  async refreshAndPush({ maxHistoryRollouts = 160, forcePush = false } = {}) {
    if (this.enableCdp && this.bridge.session?.connected) {
      await this.bridge.pollHostState();
    }
    const scanResult = this.scanner.scan({ maxHistoryRollouts });
    this.lastScanResult = scanResult;
    try {
      this.searchIndex?.sync(scanResult.sessions, { maxBatch: 40 });
    } catch {}
    this.snapshotSeq += 1;
    const snapshot = buildTelemetrySnapshot({
      scanResult,
      pricingCatalog: this.pricingCatalog,
      settings: this.settingsStore.get(),
      selectedSessionId: this.selectedSessionId,
      analyticsRange: this.analyticsRange,
      hostState: this.bridge.hostState,
      bridgeStatus: this.bridge.getStatus(),
      skippedCacheStepTsMs: this.skippedCacheStepTsMs,
      analyticsCache: this.analyticsCache,
      seq: this.snapshotSeq,
    });
    this.latestSnapshot = snapshot;

    const sig = this.#snapshotSignature(snapshot);
    const shouldBroadcast =
      forcePush ||
      sig !== this.lastPushedSig ||
      snapshot.runningCount > 0 ||
      Date.now() - this.lastPushAtMs >= 15_000;

    if (shouldBroadcast) {
      this.lastPushedSig = sig;
      this.lastPushAtMs = Date.now();
      if (this.httpServer) {
        this.httpServer.broadcastTelemetry(snapshot);
      }
      if (this.enableCdp && this.bridge.session?.connected) {
        await this.bridge.pushTelemetry(snapshot);
      }
    }
    return snapshot;
  }

  async handleAction(action, payload = {}) {
    switch (action) {
      case 'refresh': {
        return this.refreshAndPush({ forcePush: true });
      }
      case 'selectSession': {
        this.selectedSessionId = String(payload.sessionId || '').trim();
        return this.refreshAndPush({ forcePush: true });
      }
      case 'setAnalyticsRange': {
        this.analyticsRange = String(payload.range || '7d');
        return this.refreshAndPush({ forcePush: true });
      }
      case 'updateSettings': {
        const prevPoll = this.settingsStore.get().pollIntervalMs;
        const next = this.settingsStore.update(payload);
        if (next.pollIntervalMs !== prevPoll && this.started) {
          this.#schedulePoll();
        }
        return this.refreshAndPush({ forcePush: true });
      }
      case 'importSettings': {
        const next = this.settingsStore.replace(payload?.settings || payload);
        if (next && this.started) this.#schedulePoll();
        return this.refreshAndPush({ forcePush: true });
      }
      case 'searchSessions': {
        if (!this.lastScanResult) {
          await this.refreshAndPush({ maxHistoryRollouts: 160 });
        }
        const query = String(payload?.query || '');
        const limit = Number(payload?.limit || 25);
        return { query, items: this.searchIndex ? this.searchIndex.search(query, { limit }) : [] };
      }
      case 'skipPromptCacheCycle': {
        this.skippedCacheStepTsMs = Number(payload?.lastStepAtMs || Date.now());
        return this.refreshAndPush({ forcePush: true });
      }
      case 'applyPreset': {
        const presetId = String(payload?.id || '').trim();
        const cur = this.settingsStore.get();
        const found =
          BUILTIN_LAYOUT_PRESETS.find((p) => p.id === presetId) ||
          (cur.layoutPresets || []).find((p) => p.id === presetId);
        if (!found) throw new Error(`Preset not found: ${presetId}`);
        this.settingsStore.update({ ...found.patch, activePresetId: found.id });
        return this.refreshAndPush({ forcePush: true });
      }
      case 'savePreset': {
        const name = String(payload?.name || '').trim().slice(0, 32);
        if (!name) throw new Error('Preset name is required');
        const cur = this.settingsStore.get();
        const id = `custom-${Date.now().toString(36)}`;
        const patch = {
          mountMode: cur.mountMode,
          capsuleSlots: cur.capsuleSlots,
          composerSlots: cur.composerSlots,
          overviewMetrics: cur.overviewMetrics,
          kpiSpans: cur.kpiSpans,
          contextLegendLayout: cur.contextLegendLayout,
          contextHideZero: cur.contextHideZero,
          contextShowPercent: cur.contextShowPercent,
          quotaPaceMarker: cur.quotaPaceMarker,
          showTimeColumn: cur.showTimeColumn,
          stepIndexCompact: cur.stepIndexCompact,
          stepTimeCompact: cur.stepTimeCompact,
          analyticsModules: cur.analyticsModules,
          thresholdRules: cur.thresholdRules,
        };
        const nextPresets = [...(cur.layoutPresets || []), { id, name, savedAtMs: Date.now(), patch }].slice(-8);
        this.settingsStore.update({ layoutPresets: nextPresets, activePresetId: id });
        return this.refreshAndPush({ forcePush: true });
      }
      case 'deletePreset': {
        const presetId = String(payload?.id || '').trim();
        const cur = this.settingsStore.get();
        const nextPresets = (cur.layoutPresets || []).filter((p) => p.id !== presetId);
        this.settingsStore.update({
          layoutPresets: nextPresets,
          activePresetId: cur.activePresetId === presetId ? '' : cur.activePresetId,
        });
        return this.refreshAndPush({ forcePush: true });
      }
      case 'resetSettings': {
        this.settingsStore.reset();
        if (this.started) this.#schedulePoll();
        return this.refreshAndPush({ forcePush: true });
      }
      case 'exportReport': {
        const snap = this.latestSnapshot || (await this.refreshAndPush());
        const fmt = String(payload.format || 'md').toLowerCase();
        const stamp = new Date().toISOString().slice(0, 10);
        if (fmt === 'csv') {
          return {
            format: 'csv',
            filename: `codex-usage-steps-${stamp}.csv`,
            mimeType: 'text/csv; charset=utf-8',
            content: exportStepsCsv(snap),
          };
        }
        if (fmt === 'json') {
          return {
            format: 'json',
            filename: `codex-usage-settings-${stamp}.json`,
            mimeType: 'application/json; charset=utf-8',
            content: JSON.stringify(this.settingsStore.get(), null, 2),
          };
        }
        return {
          format: 'md',
          filename: `codex-usage-report-${stamp}.md`,
          mimeType: 'text/markdown; charset=utf-8',
          content: exportMarkdownReport(snap),
        };
      }
      default:
        throw new Error(`Unknown action: ${action}`);
    }
  }

  async stop() {
    this.started = false;
    if (this.hydrateTimer) {
      clearTimeout(this.hydrateTimer);
      this.hydrateTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    await this.bridge.stop();
    if (this.httpServer) {
      await this.httpServer.stop();
    }
    this.searchIndex?.close();
    this.#releaseSingleInstance();
  }
}
