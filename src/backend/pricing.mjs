/**
 * @fileoverview Model pricing lookup, display name formatting, and cost/cache-savings calculation.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const DEFAULT_CATALOG_PATH = join(ROOT_DIR, 'pricing-catalog.json');

export class PricingCatalog {
  constructor(catalogPath = DEFAULT_CATALOG_PATH) {
    this.pricing = new Map();
    this.defaultFxUsdToCny = 7.25;
    this.load(catalogPath);
  }

  load(catalogPath) {
    if (!catalogPath || !existsSync(catalogPath)) return;
    try {
      const raw = JSON.parse(readFileSync(catalogPath, 'utf8'));
      if (Number.isFinite(Number(raw?.defaultFxUsdToCny))) {
        this.defaultFxUsdToCny = Number(raw.defaultFxUsdToCny);
      }
      const entries = raw?.pricing && typeof raw.pricing === 'object' ? raw.pricing : {};
      for (const [key, val] of Object.entries(entries)) {
        if (!val || typeof val !== 'object') continue;
        this.pricing.set(String(key).toLowerCase(), {
          input: Number(val.input || 0),
          cache: Number(val.cache || 0),
          output: Number(val.output || 0),
          short: String(val.short || key),
          family: String(val.family || 'GPT'),
          contextWindow: Number(val.contextWindow || 272000),
        });
      }
    } catch {
      // Fallback to empty catalog
    }
  }

  lookup(modelId) {
    const clean = String(modelId || '').trim().toLowerCase();
    if (!clean) return null;
    if (this.pricing.has(clean)) return this.pricing.get(clean);

    // Strip common reasoning effort or date suffixes (-high, -xhigh, -medium, -low, -max, -2026-...)
    const stripped = clean
      .replace(/-(?:xhigh|high|medium|low|ultra|max|persistent|minimal)$/i, '')
      .replace(/-\d{4}-\d{2}-\d{2}$/, '');
    if (this.pricing.has(stripped)) return this.pricing.get(stripped);

    // Prefix match longest key first
    let best = null;
    let bestLen = 0;
    for (const [k, v] of this.pricing.entries()) {
      if ((clean.startsWith(`${k}-`) || stripped.startsWith(`${k}-`) || clean === k) && k.length > bestLen) {
        best = v;
        bestLen = k.length;
      }
    }
    return best;
  }

  formatModelName(
    modelId,
    {
      naming = 'short',
      modelDisplayBase = '',
      modelCodeMode = 'off',
      hideVendorPrefix = false,
      hideReasoningEffort = false,
      effort = '',
      modelsCache = null,
    } = {}
  ) {
    const raw = String(modelId || '').trim();
    if (!raw) return '未知模型';
    const lower = raw.toLowerCase();
    const cached = modelsCache instanceof Map ? modelsCache.get(lower) : null;
    const info = this.lookup(lower);

    const effectiveBase = modelDisplayBase || (naming === 'raw' ? 'raw' : 'official');
    const cleanRaw = raw.replace(/^openai\//i, '');
    const official = cached?.displayName || info?.short || cleanRaw;

    let label = effectiveBase === 'raw' ? cleanRaw : official;
    if (modelCodeMode === 'code_only') {
      label = cleanRaw;
    } else if (modelCodeMode === 'append' && cleanRaw.toLowerCase() !== label.toLowerCase()) {
      label = `${label} [${cleanRaw}]`;
    }

    if (hideVendorPrefix) {
      label = label.replace(/^(?:openai\/|gpt-|codex-)/i, '');
    }

    if (!hideReasoningEffort && effort && !label.toLowerCase().includes(String(effort).toLowerCase())) {
      return `${label} (${effort})`;
    }
    return label;
  }

  estimateCost({
    modelId = '',
    inputTokens = 0,
    cachedInputTokens = 0,
    outputTokens = 0,
  } = {}) {
    const rate = this.lookup(modelId);
    if (!rate) {
      return { known: false, totalUsd: null, inputUsd: 0, cacheUsd: 0, outputUsd: 0, cacheSavedUsd: 0 };
    }
    const totalIn = Math.max(0, Number(inputTokens) || 0);
    const cachedIn = Math.min(totalIn, Math.max(0, Number(cachedInputTokens) || 0));
    const uncachedIn = Math.max(0, totalIn - cachedIn);
    const outTok = Math.max(0, Number(outputTokens) || 0);

    const inputUsd = (uncachedIn / 1_000_000) * rate.input;
    const cacheUsd = (cachedIn / 1_000_000) * rate.cache;
    const outputUsd = (outTok / 1_000_000) * rate.output;
    const cacheSavedUsd = Math.max(0, (cachedIn / 1_000_000) * (rate.input - rate.cache));

    return {
      known: true,
      totalUsd: inputUsd + cacheUsd + outputUsd,
      inputUsd,
      cacheUsd,
      outputUsd,
      cacheSavedUsd,
    };
  }
}
