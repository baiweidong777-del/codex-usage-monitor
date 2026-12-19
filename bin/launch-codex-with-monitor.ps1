<#
.SYNOPSIS
  Launch OpenAI Codex Desktop cleanly via its official MSIX execution alias
  (chatgpt-desktop.exe) with local CDP enabled (127.0.0.1:9229), while guarding
  against Codex's Electron will-quit shutdown race ("Connection for host ID local not found")
  and ensuring the independent Codex Usage Monitor background daemon is running.
#>
param(
  [switch]$ForceRestart,
  [switch]$WatchCodex,
  [switch]$RepairIfNeeded
)
$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$Entry = Join-Path $Root 'bin\codex-usage-monitor.mjs'
$AliasPath = Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\chatgpt-desktop.exe'

function Write-ShortcutStatus {
  param([string]$Status)
  if (-not $RepairIfNeeded) { return }
  try {
    $statusDir = Join-Path $env:LOCALAPPDATA 'CodexUsageMonitor'
    New-Item -ItemType Directory -Path $statusDir -Force | Out-Null
    $stamp = [DateTime]::UtcNow.ToString('o')
    Set-Content -LiteralPath (Join-Path $statusDir 'launch-status.log') -Value "$stamp $Status" -Encoding UTF8
  } catch {}
}

function Show-ShortcutNotice {
  param([string]$Status, [string]$Message)
  Write-ShortcutStatus $Status
  $shell = New-Object -ComObject WScript.Shell
  [void]$shell.Popup($Message, 0, 'Codex（带顶栏监控）', 48)
}

function Test-CodexCdp {
  try {
    $r = Invoke-WebRequest -Uri 'http://127.0.0.1:9229/json/version' -TimeoutSec 1 -UseBasicParsing -ErrorAction Stop
    return ($r.StatusCode -eq 200)
  } catch {
    return $false
  }
}

function Wait-CodexExit {
  param([int]$TimeoutSec = 12)
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    $procs = Get-Process -Name 'ChatGPT' -ErrorAction SilentlyContinue
    if (-not $procs) {
      Start-Sleep -Milliseconds 800
      return $true
    }
    Start-Sleep -Milliseconds 400
  }
  return $false
}

if (-not (Test-Path -LiteralPath $AliasPath)) {
  $cmd = Get-Command 'chatgpt-desktop.exe' -ErrorAction SilentlyContinue
  if ($cmd) {
    $AliasPath = $cmd.Source
  } else {
    Write-Error '未找到 OpenAI Codex 的 MSIX 启动别名 (chatgpt-desktop.exe)，请确认已安装 Codex 桌面端。'
    exit 1
  }
}

# 1) Start or reuse the independent background monitor daemon (does NOT depend on Antigravity)
$daemonArgs = @($Entry, '--detach')
if ($WatchCodex) { $daemonArgs += '--watch-codex' }
& node @daemonArgs

Write-ShortcutStatus 'starting'

# 2) Check existing Codex Desktop processes & guard against Electron will-quit race
$existing = @(Get-Process -Name 'ChatGPT' -ErrorAction SilentlyContinue)
if ($existing.Count -gt 0) {
  if ((-not $ForceRestart) -and (Test-CodexCdp)) {
    if ($RepairIfNeeded) { Start-Process -FilePath $AliasPath }
    Write-ShortcutStatus 'reused'
    Write-Host 'Codex 已带本地调试端口 (9229) 运行，顶栏胶囊将自动保持挂载。'
    exit 0
  }

  $hasVisibleWindow = ($existing | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero }).Count -gt 0
  if ($RepairIfNeeded -and -not $ForceRestart) {
    if ($existing | Where-Object { $_.Path -notlike '*\WindowsApps\OpenAI.Codex_*\app\ChatGPT.exe' }) {
      Show-ShortcutNotice 'unexpected-process' '检测到无法确认归属的 ChatGPT 进程。请先关闭现有 Codex 窗口，再点一次此快捷方式。'
      exit 1
    }

    try {
      $snapshot = Invoke-RestMethod -Uri 'http://127.0.0.1:8789/api/telemetry?refresh=1' -TimeoutSec 4 -ErrorAction Stop
      if ($null -eq $snapshot.runningSessions) { throw 'Missing running sessions.' }
    } catch {
      Show-ShortcutNotice 'state-unavailable' '暂时无法确认 Codex 是否有任务在运行。请稍等片刻再点此快捷方式。'
      exit 1
    }
    if ($snapshot.runningSessions | Where-Object { $_.subagentRole -ne 'guardian' }) {
      Show-ShortcutNotice 'busy' 'Codex 还有任务在运行，当前窗口也没有可用的顶栏监控连接。等任务结束后再点一次此快捷方式，即可重新挂载。'
      exit 1
    }

    foreach ($window in ($existing | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero })) {
      [void]$window.CloseMainWindow()
    }
    if (-not (Wait-CodexExit -TimeoutSec 12)) {
      $remaining = @(Get-Process -Name 'ChatGPT' -ErrorAction SilentlyContinue)
      if ($remaining | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero -or $_.Path -notlike '*\WindowsApps\OpenAI.Codex_*\app\ChatGPT.exe' }) {
        Show-ShortcutNotice 'close-incomplete' 'Codex 窗口尚未关闭。请退出现有窗口，再点一次此快捷方式。'
        exit 1
      }
      $remaining | Stop-Process -Force -ErrorAction SilentlyContinue
      if (-not (Wait-CodexExit -TimeoutSec 6)) {
        Show-ShortcutNotice 'close-timeout' 'Codex 旧进程还没有退出。请稍等片刻再点一次此快捷方式。'
        exit 1
      }
    }
  } elseif ($ForceRestart) {
    Write-Host '正在关闭旧 Codex 实例并等待其完全释放后台进程...'
    $existing | Stop-Process -Force -ErrorAction SilentlyContinue
    if (-not (Wait-CodexExit -TimeoutSec 12)) {
      Write-Warning '旧 ChatGPT.exe 进程尚未完全退出，请稍等数秒后再试。'
      exit 1
    }
  } elseif (-not $hasVisibleWindow) {
    # Codex main window was just closed and is still draining will-quit (~5s); launching now causes
    # Electron second-instance to hit a disposed appServerConnectionRegistry ("host ID local not found")!
    Write-Host '检测到旧 Codex 正在完成退出清理（约 5 秒），等待其彻底退出后再启动...'
    if (-not (Wait-CodexExit -TimeoutSec 12)) {
      Write-Host '旧后台进程退出超时，正在清理残留进程...'
      Get-Process -Name 'ChatGPT' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
      Wait-CodexExit -TimeoutSec 6 | Out-Null
    }
  } else {
    Write-Warning '检测到 Codex 正在运行但未开启 9229 调试端口。请先关闭 Codex 并等待 5 秒，或加 -ForceRestart 参数重启。'
    exit 1
  }
}

# 3) Launch Codex via official MSIX execution alias (preserves full MSIX Package Identity + passes CDP args)
Start-Process -FilePath $AliasPath -ArgumentList '--remote-debugging-port=9229', '--remote-allow-origins=http://127.0.0.1:9229'

$ready = $false
$readyChecks = if ($RepairIfNeeded) { 30 } else { 20 }
for ($i = 0; $i -lt $readyChecks; $i++) {
  Start-Sleep -Milliseconds 500
  if (Test-CodexCdp) {
    $ready = $true
    break
  }
}

if ($ready) {
  Write-ShortcutStatus 'ready'
  Write-Host '已通过官方 MSIX 别名启动 Codex 桌面端 (CDP: 9229)，顶栏胶囊将在 1~2 秒内自动挂载。'
} elseif ($RepairIfNeeded) {
  Show-ShortcutNotice 'debug-port-unavailable' 'Codex 已打开，但监控连接没有就绪。可暂时在 http://127.0.0.1:8789 查看用量。'
  exit 1
} else {
  Write-Host '已发起启动 Codex 桌面端，请等待窗口加载完成（若 9229 端口未就绪，可访问 http://127.0.0.1:8789 查看独立面板）。'
}
