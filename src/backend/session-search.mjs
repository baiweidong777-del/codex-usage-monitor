/**
 * @fileoverview Local SQLite FTS5 full-text search index across Codex sessions
 * (titles, user prompts, workspace paths, project names, and model IDs).
 * Uses Node.js built-in `node:sqlite` with zero external npm dependencies.
 */

import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function buildSnippet(text, query, maxLen = 96) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const q = String(query || '').trim().toLowerCase();
  if (!q) return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
  const idx = clean.toLowerCase().indexOf(q);
  if (idx < 0) return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
  const start = Math.max(0, idx - 24);
  const end = Math.min(clean.length, start + maxLen);
  return `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`;
}

function toFtsQuery(raw) {
  const tokens = String(raw || '')
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/["'*():^]/g, '').trim())
    .filter(Boolean)
    .slice(0, 8);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t}"*`).join(' AND ');
}

export class SessionSearchIndex {
  constructor({ dataDir = '', inMemory = false } = {}) {
    this.dbPath = inMemory || !dataDir ? ':memory:' : join(dataDir, 'session-search.sqlite');
    this.db = null;
    this.lastSyncSig = '';
    this.generation = 0;
    this.pendingSessions = null;
    this.#open();
  }

  clear() {
    this.generation += 1;
    this.lastSyncSig = '';
    this.pendingSessions = null;
    if (!this.db) return;
    try {
      this.db.exec('DELETE FROM sessions_meta; DELETE FROM sessions_fts;');
    } catch {}
  }

  #open() {
    try {
      if (this.dbPath !== ':memory:') {
        const dir = dirname(this.dbPath);
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      }
      this.db = new DatabaseSync(this.dbPath);
      this.db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        CREATE TABLE IF NOT EXISTS sessions_meta (
          session_id TEXT PRIMARY KEY,
          sig TEXT NOT NULL,
          title TEXT NOT NULL,
          prompts TEXT NOT NULL,
          project_name TEXT NOT NULL,
          cwd TEXT NOT NULL,
          model TEXT NOT NULL,
          step_count INTEGER NOT NULL,
          total_tokens INTEGER NOT NULL,
          cost_usd REAL NOT NULL,
          updated_at_ms INTEGER NOT NULL
        );
        CREATE VIRTUAL TABLE IF NOT EXISTS sessions_fts USING fts5(
          session_id UNINDEXED,
          title,
          prompts,
          project_name,
          cwd,
          model,
          tokenize='unicode61'
        );
      `);
    } catch {
      this.db = null;
    }
  }

  sync(sessions = [], { maxBatch = 40 } = {}) {
    if (!this.db || !Array.isArray(sessions)) return { dirty: 0, remaining: 0 };
    const gen = this.generation;
    const quickSig = sessions
      .slice(0, 120)
      .map((s) => `${s.id}:${s.updatedAtMs || 0}:${s.parsed?.stepCount || 0}`)
      .join('|');
    if (quickSig === this.lastSyncSig && !this.pendingSessions) {
      return { dirty: 0, remaining: 0 };
    }

    const existingRows = this.db.prepare('SELECT session_id, sig FROM sessions_meta').all();
    const existing = new Map(existingRows.map((r) => [r.session_id, r.sig]));
    const activeIds = new Set();

    const upsertMeta = this.db.prepare(`
      INSERT INTO sessions_meta (session_id, sig, title, prompts, project_name, cwd, model, step_count, total_tokens, cost_usd, updated_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET
        sig=excluded.sig, title=excluded.title, prompts=excluded.prompts,
        project_name=excluded.project_name, cwd=excluded.cwd, model=excluded.model,
        step_count=excluded.step_count, total_tokens=excluded.total_tokens,
        cost_usd=excluded.cost_usd, updated_at_ms=excluded.updated_at_ms
    `);
    const delFts = this.db.prepare('DELETE FROM sessions_fts WHERE session_id = ?');
    const insFts = this.db.prepare(
      'INSERT INTO sessions_fts (session_id, title, prompts, project_name, cwd, model) VALUES (?, ?, ?, ?, ?, ?)'
    );
    const delMeta = this.db.prepare('DELETE FROM sessions_meta WHERE session_id = ?');

    const limit = maxBatch > 0 ? Math.max(1, Number(maxBatch)) : Infinity;
    let dirty = 0;
    let remaining = 0;
    this.db.exec('BEGIN');
    try {
      for (const s of sessions) {
        if (this.generation !== gen) {
          this.db.exec('ROLLBACK');
          return { dirty: 0, remaining: 0, cancelled: true };
        }
        if (!s || !s.id || s.isSubagent) continue;
        activeIds.add(s.id);
        const stepCount = s.parsed?.stepCount || 0;
        const totalTokens = s.parsed?.totalUsage?.totalTokens || s.dbTokensUsed || 0;
        const costUsd = Number(s.parsed?.totalCostUsd || 0);
        const sig = `${s.updatedAtMs || 0}:${stepCount}:${totalTokens}`;
        if (existing.get(s.id) === sig) continue;

        if (dirty >= limit) {
          remaining += 1;
          continue;
        }

        const promptSet = new Set();
        const steps = s.parsed?.steps || [];
        for (const st of steps) {
          const p = st.turnPrompt || st.userPrompt;
          if (p) promptSet.add(p);
          if (promptSet.size >= 40) break;
        }
        const prompts = [...promptSet].join(' | ').slice(0, 4000);
        const title = String(s.title || s.name || s.id).slice(0, 240);
        const projectName = String(s.projectName || '').slice(0, 160);
        const cwd = String(s.cwd || '').slice(0, 320);
        const model = String(s.currentModel || '').slice(0, 120);

        upsertMeta.run(
          s.id,
          sig,
          title,
          prompts,
          projectName,
          cwd,
          model,
          stepCount,
          totalTokens,
          costUsd,
          Number(s.updatedAtMs || 0)
        );
        delFts.run(s.id);
        insFts.run(s.id, title, prompts, projectName, cwd, model);
        dirty += 1;
      }

      if (remaining === 0) {
        for (const oldId of existing.keys()) {
          if (!activeIds.has(oldId)) {
            delMeta.run(oldId);
            delFts.run(oldId);
            dirty += 1;
          }
        }
      }
      this.db.exec('COMMIT');
    } catch {
      try {
        this.db.exec('ROLLBACK');
      } catch {}
    }

    if (remaining > 0) {
      this.pendingSessions = sessions;
      this.lastSyncSig = '';
    } else {
      this.pendingSessions = null;
      this.lastSyncSig = quickSig;
    }
    return { dirty, remaining };
  }

  search(query, { limit = 25 } = {}) {
    if (!this.db) return [];
    if (this.pendingSessions) {
      this.sync(this.pendingSessions, { maxBatch: 0 });
    }
    const q = String(query || '').trim();
    const maxRows = Math.min(60, Math.max(1, Number(limit) || 25));
    if (!q) {
      const rows = this.db
        .prepare(
          `SELECT session_id, title, prompts, project_name, cwd, model, step_count, total_tokens, cost_usd, updated_at_ms
           FROM sessions_meta ORDER BY updated_at_ms DESC LIMIT ?`
        )
        .all(maxRows);
      return rows.map((r) => ({
        sessionId: r.session_id,
        title: r.title,
        projectName: r.project_name,
        cwd: r.cwd,
        model: r.model,
        stepCount: r.step_count,
        totalTokens: r.total_tokens,
        costUsd: r.cost_usd,
        updatedAtMs: r.updated_at_ms,
        snippet: buildSnippet(r.prompts || r.cwd, ''),
      }));
    }

    const seen = new Set();
    const results = [];
    const pushRow = (r) => {
      if (!r || seen.has(r.session_id)) return;
      seen.add(r.session_id);
      const hay = r.prompts || r.cwd || r.title;
      results.push({
        sessionId: r.session_id,
        title: r.title,
        projectName: r.project_name,
        cwd: r.cwd,
        model: r.model,
        stepCount: r.step_count,
        totalTokens: r.total_tokens,
        costUsd: r.cost_usd,
        updatedAtMs: r.updated_at_ms,
        snippet: buildSnippet(hay, q),
      });
    };

    const ftsExpr = toFtsQuery(q);
    if (ftsExpr) {
      try {
        const ftsRows = this.db
          .prepare(
            `SELECT m.session_id, m.title, m.prompts, m.project_name, m.cwd, m.model,
                    m.step_count, m.total_tokens, m.cost_usd, m.updated_at_ms
             FROM sessions_fts f
             JOIN sessions_meta m ON m.session_id = f.session_id
             WHERE sessions_fts MATCH ?
             ORDER BY bm25(sessions_fts), m.updated_at_ms DESC
             LIMIT ?`
          )
          .all(ftsExpr, maxRows);
        for (const r of ftsRows) pushRow(r);
      } catch {
        // Fallback to substring LIKE below
      }
    }

    // CJK / partial substring fallback (unicode61 groups adjacent CJK characters)
    if (results.length < maxRows) {
      const like = `%${q.replace(/[%_]/g, '')}%`;
      const likeRows = this.db
        .prepare(
          `SELECT session_id, title, prompts, project_name, cwd, model, step_count, total_tokens, cost_usd, updated_at_ms
           FROM sessions_meta
           WHERE title LIKE ? OR prompts LIKE ? OR project_name LIKE ? OR cwd LIKE ? OR model LIKE ? OR session_id LIKE ?
           ORDER BY updated_at_ms DESC
           LIMIT ?`
        )
        .all(like, like, like, like, like, like, maxRows);
      for (const r of likeRows) {
        pushRow(r);
        if (results.length >= maxRows) break;
      }
    }

    return results;
  }

  close() {
    if (this.db) {
      try {
        this.db.close();
      } catch {}
      this.db = null;
    }
  }
}
