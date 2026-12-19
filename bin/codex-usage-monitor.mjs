#!/usr/bin/env node
/**
 * @fileoverview Unified CLI entrypoint for Codex Usage & Speed Monitor.
 *
 * Usage:
 *   node bin/codex-usage-monitor.mjs                     # CDP Desktop overlay + Standalone Web UI (127.0.0.1:8789)
 *   node bin/codex-usage-monitor.mjs --no-cdp            # Standalone Web UI only
 *   node bin/codex-usage-monitor.mjs --port 8789         # Custom HTTP port
 *   node bin/codex-usage-monitor.mjs --cdp-port 9229     # Explicit Codex CDP port
 *   node bin/codex-usage-monitor.mjs --statusline        # Single-line ANSI status bar for Codex CLI
 *   node bin/codex-usage-monitor.mjs --statusline --json # JSON snapshot for custom scripts
 *   node bin/codex-usage-monitor.mjs --install-mcp       # Register zero-tool MCP keepalive in ~/.codex/config.toml
 *   node bin/codex-usage-monitor.mjs --uninstall-mcp     # Remove MCP keepalive entry from ~/.codex/config.toml
 */

import { copyFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_HTTP_HOST, DEFAULT_HTTP_PORT, PLUGIN_VERSION } from '../src/shared/constants.mjs';
import { formatCost, formatPercent, formatShortSec, formatTps } from '../src/shared/formatters.mjs';
import { resolveCodexHome } from '../src/backend/codex-paths.mjs';
import { CodexScanner } from '../src/backend/codex-scanner.mjs';
import { resolveDataDir, SettingsStore } from '../src/backend/config.mjs';
import { ensureDetachedDaemon } from '../src/backend/daemon-lock.mjs';
import { runCliUsage } from './cli-usage.mjs';
import { MonitorServiceFallbackError, printStatusLine } from '../src/backend/statusline.mjs';
import { CodexMonitorService } from '../src/backend/monitor-service.mjs';
import { PricingCatalog } from '../src/backend/pricing.mjs';
import { buildTelemetrySnapshot } from '../src/backend/telemetry-builder.mjs';

const BIN_DIR = dirname(fileURLToPath(import.meta.url));
const MCP_ENTRY_PATH = resolve(BIN_DIR, 'mcp-entry.mjs');

function parseArgs(argv) {
  const args = {
    port: DEFAULT_HTTP_PORT,
    host: DEFAULT_HTTP_HOST,
    noCdp: false,
    noHttp: false,
    cdpPorts: null,
    watchCodex: false,
    detach: false,
    restart: false,
    statusline: false,
    json: false,
    style: 'pill',
    installMcp: false,
    uninstallMcp: false,
    installStartup: false,
    uninstallStartup: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') args.help = true;
    else if (a === '--no-cdp') args.noCdp = true;
    else if (a === '--no-http') args.noHttp = true;
    else if (a === '--watch-codex') args.watchCodex = true;
    else if (a === '--detach') args.detach = true;
    else if (a === '--restart') args.restart = true;
    else if (a === '--statusline') args.statusline = true;
    else if (a === '--json') args.json = true;
    else if (a === '--install-mcp') args.installMcp = true;
    else if (a === '--uninstall-mcp') args.uninstallMcp = true;
    else if (a === '--install-startup') args.installStartup = true;
    else if (a === '--uninstall-startup') args.uninstallStartup = true;
    else if (a === '--port' && argv[i + 1]) { args.port = Number(argv[++i]); }
    else if (a === '--host' && argv[i + 1]) { args.host = String(argv[++i]); }
    else if (a === '--style' && argv[i + 1]) { args.style = String(argv[++i]); }
    else if (a === '--cdp-port' && argv[i + 1]) {
      args.cdpPorts = String(argv[++i]).split(',').map(Number).filter(Boolean);
    }
  }
  return args;
}

function installMcpConfig() {
  const codexHome = resolveCodexHome();
  const configPath = join(codexHome, 'config.toml');
  if (!existsSync(configPath)) {
    console.error(`未找到 Codex 配置文件：${configPath}`);
    process.exit(1);
  }
  const raw = readFileSync(configPath, 'utf8');
  const markerStart = '# >>> codex-usage-monitor >>>';
  const markerEnd = '# <<< codex-usage-monitor <<<';
  const escapedNode = process.execPath.replace(/\\/g, '\\\\');
  const escapedEntry = MCP_ENTRY_PATH.replace(/\\/g, '\\\\');
  const block = [
    markerStart,
    '[mcp_servers.codex_usage_monitor]',
    `command = "${escapedNode}"`,
    `args = ["${escapedEntry}"]`,
    'startup_timeout_sec = 30',
    markerEnd,
  ].join('\n');

  const backupPath = `${configPath}.usage-monitor.bak`;
  copyFileSync(configPath, backupPath);

  let updated;
  const re = new RegExp(`${markerStart}[\\s\\S]*?${markerEnd}\\r?\\n?`, 'm');
  if (re.test(raw)) {
    updated = raw.replace(re, `${block}\n`);
  } else if (/\[mcp_servers\.codex_usage_monitor\]/.test(raw)) {
    console.log('~/.codex/config.toml 中已存在 [mcp_servers.codex_usage_monitor]，跳过重复写入。');
    return;
  } else {
    updated = `${raw.trimEnd()}\n\n${block}\n`;
  }
  writeFileSync(configPath, updated, 'utf8');
  console.log(`已将零工具 MCP 保活插件写入：${configPath}`);
  console.log(`原配置已备份至：${backupPath}`);
  console.log('重启 Codex 桌面端后将自动随宿主拉起并挂载顶栏胶囊。');
}

function uninstallMcpConfig() {
  const codexHome = resolveCodexHome();
  const configPath = join(codexHome, 'config.toml');
  if (!existsSync(configPath)) {
    console.log('未找到 ~/.codex/config.toml，无需卸载。');
    return;
  }
  const raw = readFileSync(configPath, 'utf8');
  const re = /\r?\n?# >>> codex-usage-monitor >>>[\s\S]*?# <<< codex-usage-monitor <<<\r?\n?/m;
  if (!re.test(raw)) {
    console.log('未在 ~/.codex/config.toml 中找到插件配置块。');
    return;
  }
  copyFileSync(configPath, `${configPath}.usage-monitor.bak`);
  const updated = raw.replace(re, '\n').trimEnd() + '\n';
  writeFileSync(configPath, updated, 'utf8');
  console.log(`已从 ${configPath} 移除 codex_usage_monitor 配置。`);
}

function getWindowsStartupScriptPath() {
  const appData = process.env.APPDATA;
  if (!appData) return '';
  return join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'codex-usage-monitor.vbs');
}

function installWindowsStartup() {
  if (process.platform !== 'win32') {
    console.error('--install-startup 仅支持 Windows 平台。');
    process.exit(1);
  }
  const targetPath = getWindowsStartupScriptPath();
  if (!targetPath) {
    console.error('无法解析 APPDATA 路径。');
    process.exit(1);
  }
  const entryPath = resolve(BIN_DIR, 'codex-usage-monitor.mjs');
  const nodeExe = process.execPath;
  const vbs = [
    'Set shell = CreateObject("WScript.Shell")',
    `shell.Run """${nodeExe}"" ""${entryPath}""", 0, False`,
    '',
  ].join('\r\n');
  writeFileSync(targetPath, vbs, 'utf8');
  console.log(`已添加 Windows 开机静默自启项：${targetPath}`);
  console.log('后续无需启动 Antigravity，每次打开 Codex 桌面端（含通过 Codex++ 启动）均会自动挂载顶栏胶囊。');
}

function uninstallWindowsStartup() {
  const targetPath = getWindowsStartupScriptPath();
  if (!targetPath || !existsSync(targetPath)) {
    console.log('未找到 Windows 开机自启项，无需卸载。');
    return;
  }
  unlinkSync(targetPath);
  console.log(`已移除 Windows 开机自启项：${targetPath}`);
}

async function main() {
  if (process.argv[2] === 'usage') {
    process.stdout.write(`${runCliUsage(process.argv.slice(3))}\n`);
    return;
  }
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(`Codex Usage & Speed Monitor v${PLUGIN_VERSION}
用法：
  node bin/codex-usage-monitor.mjs [选项]
  node bin/codex-usage-monitor.mjs usage [overview|history|models|steps|quota|search] [选项]

选项：
  --port <port>        本地 Web 监控面板端口（默认 ${DEFAULT_HTTP_PORT}）
  --cdp-port <ports>   指定 Codex CDP 端口，逗号分隔（默认自动探测 9229,9222）
  --detach             在后台独立启动守护进程（默认复用同版本健康实例，加 --restart 强制重启）
  --watch-codex        Codex 关闭 45 秒后自动退出守护进程
  --no-cdp             仅启动独立 Web 面板，不注入 Codex 桌面窗口
  --no-http            仅注入 Codex 桌面窗口，不启动 HTTP 面板
  --statusline         输出单行终端状态胶囊（支持 --style pill|compact|plain 与 --json）
  --install-mcp        自动在 ~/.codex/config.toml 注册零工具 MCP 随启插件
  --uninstall-mcp      从 ~/.codex/config.toml 移除插件注册
  --install-startup    添加 Windows 开机静默自启项（独立于 Antigravity，打开 Codex 即自动挂载）
  --uninstall-startup  移除 Windows 开机静默自启项`);
    return;
  }

  if (args.installMcp) {
    installMcpConfig();
    return;
  }
  if (args.uninstallMcp) {
    uninstallMcpConfig();
    return;
  }
  if (args.installStartup) {
    installWindowsStartup();
    return;
  }
  if (args.uninstallStartup) {
    uninstallWindowsStartup();
    return;
  }

  if (args.statusline) {
    const settings = new SettingsStore().get();
    const pricingCatalog = new PricingCatalog();
    const scanner = new CodexScanner({ pricingCatalog });
    const scanResult = scanner.scan({ maxHistoryRollouts: 20 });
    const snap = buildTelemetrySnapshot({ scanResult, pricingCatalog, settings });
    if (args.json) {
      process.stdout.write(`${JSON.stringify(snap)}\n`);
    } else {
      process.stdout.write(`${printStatusLine(snap, { style: args.style })}\n`);
    }
    return;
  }

  if (args.detach) {
    const res = ensureDetachedDaemon({
      entryPath: resolve(BIN_DIR, 'codex-usage-monitor.mjs'),
      dataDir: resolveDataDir(),
      version: PLUGIN_VERSION,
      port: args.port,
      watchCodex: args.watchCodex,
      forceRestart: args.restart,
    });
    console.log(
      res.alreadyRunning
        ? `[codex-usage-monitor v${PLUGIN_VERSION}] 后台守护进程已在运行中 (PID: ${res.pid})`
        : `[codex-usage-monitor v${PLUGIN_VERSION}] 已在后台独立启动 (PID: ${res.pid})`
    );
    return;
  }

  const service = new CodexMonitorService({
    httpHost: args.host,
    httpPort: args.port,
    enableCdp: !args.noCdp,
    enableHttp: !args.noHttp,
    singleInstance: !args.noCdp,
    watchCodex: args.watchCodex,
    cdpPorts: args.cdpPorts,
  });

  const started = await service.start();
  const cdpInfo = service.bridge.getStatus();
  console.log(`[codex-usage-monitor v${PLUGIN_VERSION}] 已启动`);
  if (!args.noHttp && started.httpPort) {
    console.log(`  独立 Web 面板 : http://${started.httpHost}:${started.httpPort}`);
  }
  if (!args.noCdp) {
    console.log(
      cdpInfo.connected
        ? `  Codex 桌面挂载: 已连接 CDP 端口 ${cdpInfo.port} (${cdpInfo.targetTitle || 'Codex'})`
        : `  Codex 桌面挂载: 等待连接 Codex CDP（正在轮询探测 9229/9222）`
    );
  }
  console.log('  按 Ctrl+C 安全卸载胶囊并退出。');

  let stopping = false;
  const onStop = async () => {
    if (stopping) return;
    stopping = true;
    console.log('\n正在卸载 Codex 顶栏胶囊并退出...');
    await service.stop();
    process.exit(0);
  };
  process.on('SIGINT', onStop);
  process.on('SIGTERM', onStop);
}

main().catch((err) => {
  if (!(err instanceof MonitorServiceFallbackError)) {
    console.error('[codex-usage-monitor] 启动失败:', err?.message || err);
  }
  process.exit(1);
});
