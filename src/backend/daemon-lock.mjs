/**
 * @fileoverview Single-instance PID lease & detached background daemon launcher.
 * Prevents short-lived Codex MCP probes (e.g. mcpServerStatus/list) from killing
 * the persistent monitor daemon or spawning duplicate instances.
 */

import { spawn } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomicSync } from './config.mjs';

export function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

export function getPidFilePath(dataDir) {
  return join(dataDir, 'daemon.pid.json');
}

export function readDaemonLease(dataDir) {
  const filePath = getPidFilePath(dataDir);
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function writeDaemonLease(dataDir, { pid = process.pid, version = '', port = 0 } = {}) {
  try {
    writeFileAtomicSync(
      getPidFilePath(dataDir),
      JSON.stringify({ pid, version, port, startedAt: Date.now() }, null, 2)
    );
  } catch {}
}

export function releaseDaemonLease(dataDir, pid = process.pid) {
  const filePath = getPidFilePath(dataDir);
  try {
    const cur = readDaemonLease(dataDir);
    if (cur && Number(cur.pid) === Number(pid)) {
      unlinkSync(filePath);
    }
  } catch {}
}

export function isMatchingDaemonAlive(dataDir, expectedVersion) {
  const lease = readDaemonLease(dataDir);
  if (!lease) return null;
  if (!isPidAlive(lease.pid)) return null;
  if (expectedVersion && lease.version && lease.version !== expectedVersion) return null;
  return lease;
}

export function terminateStaleDaemon(dataDir, currentPid = process.pid) {
  const lease = readDaemonLease(dataDir);
  const oldPid = Number(lease?.pid || 0);
  if (Number.isInteger(oldPid) && oldPid > 0 && oldPid !== currentPid && isPidAlive(oldPid)) {
    try {
      process.kill(oldPid);
    } catch {}
  }
}

export function ensureDetachedDaemon({
  entryPath,
  dataDir,
  version,
  port,
  watchCodex = true,
  forceRestart = false,
}) {
  if (!forceRestart) {
    const existing = isMatchingDaemonAlive(dataDir, version);
    if (existing) {
      return { alreadyRunning: true, pid: existing.pid, version: existing.version };
    }
  }

  // Stop older-version daemon before spawning the updated one
  terminateStaleDaemon(dataDir, process.pid);

  const args = [entryPath];
  if (port) args.push('--port', String(port));
  if (watchCodex) args.push('--watch-codex');

  const child = spawn(process.execPath, args, {
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      CODEX_USAGE_MONITOR_DATA_DIR: dataDir,
    },
  });
  child.unref();
  return { alreadyRunning: false, pid: child.pid, version };
}
