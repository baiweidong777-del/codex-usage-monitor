/**
 * @fileoverview Codex directory discovery, Windows extended-path normalization, and models cache reader.
 */

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export function resolveCodexHome(env = process.env, homeDir = homedir()) {
  const explicit = String(env?.CODEX_HOME || '').trim();
  if (explicit) return normalizeFsPath(explicit);
  return join(homeDir, '.codex');
}

export function normalizeFsPath(p) {
  if (!p) return '';
  let str = String(p).trim();
  if (str.startsWith('\\\\?\\UNC\\')) {
    str = `\\\\${str.slice(8)}`;
  } else if (str.startsWith('\\\\?\\')) {
    str = str.slice(4);
  }
  return str;
}

export function resolveRolloutPath(rawPath, codexHome) {
  const normalized = normalizeFsPath(rawPath);
  if (normalized && existsSync(normalized)) return normalized;
  if (!normalized || !codexHome) return normalized;

  // Remap alternate or symlinked data roots (e.g. /path/to/Codex-Data/sessions/...) to ~/.codex/sessions/...
  const marker = /[/\\]((?:archived_)?sessions[/\\].+)$/i.exec(normalized);
  if (marker) {
    const candidate = resolve(codexHome, marker[1]);
    if (existsSync(candidate)) return candidate;
  }
  return normalized;
}

export function loadModelsCache(codexHome) {
  const map = new Map();
  const candidates = [
    join(codexHome, 'models_cache.codex_work_desktop.json'),
    join(codexHome, 'models_cache.json'),
  ];
  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue;
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.models) ? parsed.models : [];
      for (const m of list) {
        const slug = String(m?.slug || m?.id || '').trim().toLowerCase();
        if (!slug || map.has(slug)) continue;
        const rawCtx = Number(m?.context_window || 0);
        const effPct = Number(m?.effective_context_window_percent || 95);
        const effectiveCtx = rawCtx > 0 ? Math.round((rawCtx * (effPct > 0 ? effPct : 95)) / 100) : 0;
        map.set(slug, {
          slug,
          displayName: String(m?.display_name || m?.slug || slug),
          contextWindow: rawCtx,
          effectiveContextWindow: effectiveCtx || rawCtx,
        });
      }
    } catch {
      // Ignore malformed cache file
    }
  }
  return map;
}
