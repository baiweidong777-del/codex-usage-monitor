/**
 * @fileoverview Local Codex SQLite & session directory scanner.
 * Combines state_5.sqlite (threads, projects, subagent spawn edges),
 * thread_history_1.sqlite (live inProgress turns), models_cache.json, and incremental rollout parsing.
 */

import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadModelsCache, normalizeFsPath, resolveCodexHome, resolveRolloutPath } from './codex-paths.mjs';
import { RolloutParserCache } from './rollout-parser.mjs';

function cleanThreadTitle(name, title) {
  const n = String(name || '').trim();
  if (n) return n;
  const raw = String(title || '').trim();
  if (!raw) return '未命名会话';
  // Extract after "## My request:" if present
  const reqIdx = raw.indexOf('## My request:');
  const body = reqIdx >= 0 ? raw.slice(reqIdx + 14).trim() : raw;
  const firstLine = body.split(/\r?\n/).find((l) => l.trim().length > 0) || raw;
  return firstLine.length > 48 ? `${firstLine.slice(0, 48)}…` : firstLine;
}

function classifySource(sourceRaw, originatorRaw) {
  const s = String(sourceRaw || '').trim();
  const orig = String(originatorRaw || '').trim().toLowerCase();
  if (s.startsWith('{') && s.includes('subagent')) {
    try {
      const parsed = JSON.parse(s);
      const role = parsed?.subagent?.other || parsed?.subagent?.kind || 'subagent';
      return { kind: 'subagent', label: `子代理 · ${role}`, isSubagent: true, subagentRole: String(role) };
    } catch {
      return { kind: 'subagent', label: '子代理', isSubagent: true, subagentRole: 'subagent' };
    }
  }
  if (orig.includes('desktop') || orig.includes('work_desktop')) {
    return { kind: 'desktop', label: 'Codex 桌面端', isSubagent: false, subagentRole: '' };
  }
  if (s === 'vscode' || orig.includes('vscode')) {
    return { kind: 'desktop', label: 'Codex 桌面端 / IDE', isSubagent: false, subagentRole: '' };
  }
  if (s === 'cli' || orig.includes('cli') || orig.includes('tui')) {
    return { kind: 'cli', label: 'Codex CLI', isSubagent: false, subagentRole: '' };
  }
  return { kind: 'other', label: s || orig || 'Codex', isSubagent: false, subagentRole: '' };
}

function statDbWithWal(dbPath) {
  if (!existsSync(dbPath)) return '';
  try {
    const mainSt = statSync(dbPath);
    let sig = `${mainSt.mtimeMs}:${mainSt.size}`;
    const walPath = `${dbPath}-wal`;
    if (existsSync(walPath)) {
      const walSt = statSync(walPath);
      sig += `|${walSt.mtimeMs}:${walSt.size}`;
    }
    return sig;
  } catch {
    return '';
  }
}

function walkRolloutFiles(rootDir, acc = [], dirCache = null, nowMs = Date.now()) {
  if (!rootDir || !existsSync(rootDir)) return acc;
  let dirMtimeMs = 0;
  try {
    dirMtimeMs = statSync(rootDir).mtimeMs;
  } catch {
    return acc;
  }

  // Settled historical directories (> 5 min unchanged) reuse cached listing without readdir/stat
  const isSettledDir = dirCache && nowMs - dirMtimeMs > 5 * 60_000;
  if (isSettledDir) {
    const cached = dirCache.get(rootDir);
    if (cached && cached.mtimeMs === dirMtimeMs) {
      for (const f of cached.files) acc.push(f);
      for (const sub of cached.subdirs) walkRolloutFiles(sub, acc, dirCache, nowMs);
      return acc;
    }
  }

  let entries;
  try {
    entries = readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return acc;
  }
  const localFiles = [];
  const subdirs = [];
  for (const ent of entries) {
    const full = join(rootDir, ent.name);
    if (ent.isDirectory()) {
      subdirs.push(full);
      walkRolloutFiles(full, acc, dirCache, nowMs);
    } else if (ent.name.endsWith('.jsonl')) {
      try {
        const st = statSync(full);
        const item = { filePath: full, mtimeMs: st.mtimeMs, size: st.size };
        localFiles.push(item);
        acc.push(item);
      } catch {}
    }
  }
  if (isSettledDir) {
    dirCache.set(rootDir, { mtimeMs: dirMtimeMs, files: localFiles, subdirs });
  }
  return acc;
}

export class CodexScanner {
  constructor({ codexHome = resolveCodexHome(), pricingCatalog = null } = {}) {
    this.codexHome = codexHome;
    this.pricingCatalog = pricingCatalog;
    this.modelsCache = loadModelsCache(codexHome);
    this.modelsCacheLoadedAt = Date.now();
    this.rolloutCache = new RolloutParserCache({
      pricingCatalog,
      modelsCache: this.modelsCache,
    });
    this.dirCache = new Map();
    this.stateDbMemo = { sig: '', atMs: 0, data: null };
    this.historyDbMemo = { sig: '', atMs: 0, data: null };
  }

  refreshModelsCacheIfStale() {
    if (Date.now() - this.modelsCacheLoadedAt > 60_000) {
      this.modelsCache = loadModelsCache(this.codexHome);
      this.rolloutCache.setModelsCache(this.modelsCache);
      this.modelsCacheLoadedAt = Date.now();
    }
  }

  #readStateDb(nowMs = Date.now()) {
    const dbPath = join(this.codexHome, 'state_5.sqlite');
    const sig = statDbWithWal(dbPath);
    if (!sig) {
      this.stateDbMemo = { sig: '', atMs: 0, data: null };
      return null;
    }
    if (this.stateDbMemo.data && this.stateDbMemo.sig === sig && nowMs - this.stateDbMemo.atMs < 30_000) {
      return this.stateDbMemo.data;
    }
    let db;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const threads = db.prepare(`
        SELECT id, name, title, cwd, source, originator, model_provider, model, reasoning_effort,
               tokens_used, created_at, updated_at, archived, rollout_path, project_id,
               attached_thread_parent_id, agent_nickname, agent_role
        FROM threads
        ORDER BY updated_at DESC
      `).all();

      const projects = new Map();
      try {
        for (const p of db.prepare('SELECT id, name FROM projects').all()) {
          projects.set(String(p.id), String(p.name || ''));
        }
      } catch {}

      const parentByChild = new Map();
      const childrenByParent = new Map();
      try {
        for (const e of db.prepare('SELECT parent_thread_id, child_thread_id, status FROM thread_spawn_edges').all()) {
          const pId = String(e.parent_thread_id);
          const cId = String(e.child_thread_id);
          parentByChild.set(cId, pId);
          if (!childrenByParent.has(pId)) childrenByParent.set(pId, []);
          childrenByParent.get(pId).push({ childId: cId, status: String(e.status || '') });
        }
      } catch {}

      const data = { threads, projects, parentByChild, childrenByParent };
      this.stateDbMemo = { sig, atMs: nowMs, data };
      return data;
    } catch {
      return null;
    } finally {
      if (db) {
        try { db.close(); } catch {}
      }
    }
  }

  #readActiveTurnsFromHistoryDb(nowMs = Date.now()) {
    const dbPath = join(this.codexHome, 'thread_history_1.sqlite');
    const sig = statDbWithWal(dbPath);
    if (!sig) {
      this.historyDbMemo = { sig: '', atMs: 0, data: null };
      return new Map();
    }
    if (this.historyDbMemo.data && this.historyDbMemo.sig === sig && nowMs - this.historyDbMemo.atMs < 15_000) {
      return this.historyDbMemo.data;
    }
    const activeByThread = new Map();
    let db;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const rows = db.prepare(`
        SELECT current.thread_id, current.turn_id, current.status, current.started_at
        FROM thread_turns AS current
        WHERE current.status = 'inProgress'
          AND NOT EXISTS (
            SELECT 1 FROM thread_turns AS newer
            WHERE newer.thread_id = current.thread_id
              AND newer.rollout_ordinal > current.rollout_ordinal
          )
        ORDER BY current.started_at DESC
        LIMIT 50
      `).all();
      for (const r of rows) {
        const tid = String(r.thread_id || '');
        if (!tid || activeByThread.has(tid)) continue;
        const startedAtMs = Number(r.started_at || 0) * 1000;
        activeByThread.set(tid, {
          turnId: String(r.turn_id || ''),
          startedAtMs,
        });
      }
      this.historyDbMemo = { sig, atMs: nowMs, data: activeByThread };
    } catch {
      // Ignore transient lock
    } finally {
      if (db) {
        try { db.close(); } catch {}
      }
    }
    return activeByThread;
  }

  scan({ maxHistoryRollouts = 160 } = {}) {
    this.refreshModelsCacheIfStale();
    const nowMs = Date.now();
    const stateData = this.#readStateDb(nowMs);
    const activeTurnsMap = this.#readActiveTurnsFromHistoryDb(nowMs);

    const sessions = [];
    const seenPaths = new Set();
    let freshestRateLimits = null;
    let freshestRateLimitsMs = 0;

    if (stateData) {
      const { threads, projects, parentByChild, childrenByParent } = stateData;
      let parsedCount = 0;

      for (const row of threads) {
        const id = String(row.id);
        const rolloutPath = resolveRolloutPath(row.rollout_path, this.codexHome);
        if (rolloutPath) seenPaths.add(rolloutPath.toLowerCase());

        let parsed = null;
        if (rolloutPath && existsSync(rolloutPath) && parsedCount < maxHistoryRollouts) {
          parsed = this.rolloutCache.parseFile(rolloutPath);
          parsedCount += 1;
        }

        const srcInfo = classifySource(row.source, row.originator || parsed?.originator);
        const cwdNorm = normalizeFsPath(row.cwd || parsed?.cwd || '');
        const projectName = (row.project_id && projects.get(String(row.project_id)))
          || (cwdNorm ? basename(cwdNorm) : '')
          || '未归类工作区';

        const createdAtMs = parsed?.createdAtMs || (Number(row.created_at || 0) * 1000);
        const updatedAtMs = Math.max(
          Number(row.updated_at || 0) * 1000,
          parsed?.lastEventAtMs || 0
        );

        const activeTurnDb = activeTurnsMap.get(id);
        const fileRecentlyActive = parsed ? (nowMs - parsed.mtimeMs < 120_000) : (nowMs - updatedAtMs < 60_000);
        // A desktop turn can keep running a tool while its rollout log is quiet.
        // Guardian review logs can be left open, so keep the freshness check for them.
        const isRecentDbTurn = activeTurnDb && activeTurnDb.startedAtMs > 0 &&
          nowMs - activeTurnDb.startedAtMs < 4 * 3600 * 1000;
        const isRunning = Boolean(
          parsed?.isRunning ||
          (isRecentDbTurn && (srcInfo.subagentRole !== 'guardian' || fileRecentlyActive))
        );

        if (parsed?.rateLimits && parsed.rateLimitsUpdatedAtMs >= freshestRateLimitsMs) {
          freshestRateLimits = parsed.rateLimits;
          freshestRateLimitsMs = parsed.rateLimitsUpdatedAtMs;
        }

        const parentThreadId = parentByChild.get(id) || (row.attached_thread_parent_id ? String(row.attached_thread_parent_id) : '');
        const childEdges = childrenByParent.get(id) || [];

        sessions.push({
          id,
          name: String(row.name || '').trim(),
          title: cleanThreadTitle(row.name, row.title),
          cwd: cwdNorm,
          projectId: row.project_id ? String(row.project_id) : '',
          projectName,
          sourceKind: srcInfo.kind,
          sourceLabel: srcInfo.label,
          isSubagent: srcInfo.isSubagent || Boolean(parentThreadId),
          subagentRole: srcInfo.subagentRole || String(row.agent_role || row.agent_nickname || ''),
          parentThreadId,
          childThreadIds: childEdges.map((c) => c.childId),
          archived: Boolean(row.archived),
          rolloutPath,
          createdAtMs,
          updatedAtMs,
          isRunning,
          activeTurnStartedMs: parsed?.activeTurnStartedMs || activeTurnDb?.startedAtMs || 0,
          currentModel: parsed?.currentModel || String(row.model || ''),
          currentEffort: parsed?.currentEffort || String(row.reasoning_effort || ''),
          dbTokensUsed: Number(row.tokens_used || 0),
          parsed,
        });
      }
    } else {
      // Fallback when state_5.sqlite is unavailable: scan sessions directory with settled dir cache
      const files = [
        ...walkRolloutFiles(join(this.codexHome, 'sessions'), [], this.dirCache, nowMs),
        ...walkRolloutFiles(join(this.codexHome, 'archived_sessions'), [], this.dirCache, nowMs),
      ].sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, maxHistoryRollouts);

      for (const f of files) {
        const parsed = this.rolloutCache.parseFile(f.filePath);
        if (!parsed) continue;
        if (parsed.rateLimits && parsed.rateLimitsUpdatedAtMs >= freshestRateLimitsMs) {
          freshestRateLimits = parsed.rateLimits;
          freshestRateLimitsMs = parsed.rateLimitsUpdatedAtMs;
        }
        const srcInfo = classifySource(parsed.source, parsed.originator);
        const cwdNorm = normalizeFsPath(parsed.cwd);
        sessions.push({
          id: parsed.sessionId || basename(f.filePath, '.jsonl'),
          name: '',
          title: basename(f.filePath, '.jsonl'),
          cwd: cwdNorm,
          projectId: '',
          projectName: cwdNorm ? basename(cwdNorm) : '未归类工作区',
          sourceKind: srcInfo.kind,
          sourceLabel: srcInfo.label,
          isSubagent: srcInfo.isSubagent,
          subagentRole: srcInfo.subagentRole,
          parentThreadId: '',
          childThreadIds: [],
          archived: f.filePath.includes('archived_sessions'),
          rolloutPath: f.filePath,
          createdAtMs: parsed.createdAtMs,
          updatedAtMs: parsed.lastEventAtMs || f.mtimeMs,
          isRunning: parsed.isRunning,
          activeTurnStartedMs: parsed.activeTurnStartedMs || 0,
          currentModel: parsed.currentModel,
          currentEffort: parsed.currentEffort,
          dbTokensUsed: parsed.totalUsage.totalTokens,
          parsed,
        });
      }
    }

    sessions.sort((a, b) => b.updatedAtMs - a.updatedAtMs);

    return {
      scannedAtMs: nowMs,
      codexHome: this.codexHome,
      modelsCache: this.modelsCache,
      sessions,
      rateLimits: freshestRateLimits,
    };
  }
}
