/**
 * @fileoverview Zero-dependency UI asset loader & versioned bundle cache.
 * Reads src/ui/styles.css and src/ui/client.js and caches by mtime for hot reload.
 */

import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLUGIN_VERSION } from '../shared/constants.mjs';

const UI_DIR = dirname(fileURLToPath(import.meta.url));
const STYLES_PATH = join(UI_DIR, 'styles.css');
const CLIENT_PATH = join(UI_DIR, 'client.js');

let cached = null;

export function loadUiBundle() {
  const cssMtime = statSync(STYLES_PATH).mtimeMs;
  const jsMtime = statSync(CLIENT_PATH).mtimeMs;
  if (cached && cached.cssMtime === cssMtime && cached.jsMtime === jsMtime) {
    return cached.bundle;
  }
  const stylesCss = readFileSync(STYLES_PATH, 'utf8');
  const clientJs = readFileSync(CLIENT_PATH, 'utf8');
  const hash = createHash('sha1').update(stylesCss).update(clientJs).digest('hex').slice(0, 10);
  const bundle = {
    version: `${PLUGIN_VERSION}-${hash}`,
    stylesCss,
    clientJs,
  };
  cached = { cssMtime, jsMtime, bundle };
  return bundle;
}
