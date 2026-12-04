<#
.SYNOPSIS
  Launch OpenAI Codex Desktop cleanly via its official MSIX execution alias
  (chatgpt-desktop.exe) with local CDP enabled (127.0.0.1:9229), while guarding
  against Codex's Electron will-quit shutdown race ("Connection for host ID local not found")
  and ensuring the independent Codex Usage Monitor background daemon is running.
#>
param(
  [switch]$ForceRestart,
  [switch]$WatchCodex
)
$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$Entry = Join-Path $Root 'bin\codex-usage-monitor.mjs'
$AliasPath = Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\chatgpt-desktop.exe'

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

# 2) Check existing Codex Desktop processes & guard against Electron will-quit race
$existing = @(Get-Process -Name 'ChatGPT' -ErrorAction SilentlyContinue)
if ($existing.Count -gt 0) {
  if ((-not $ForceRestart) -and (Test-CodexCdp)) {
    Write-Host 'Codex 已带本地调试端口 (9229) 运行，顶栏胶囊将自动保持挂载。'
    exit 0
  }

  $hasVisibleWindow = ($existing | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero }).Count -gt 0
  if ($ForceRestart) {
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
for ($i = 0; $i -lt 20; $i++) {
  Start-Sleep -Milliseconds 500
  if (Test-CodexCdp) {
    $ready = $true
    break
  }
}

if ($ready) {
  Write-Host '已通过官方 MSIX 别名启动 Codex 桌面端 (CDP: 9229)，顶栏胶囊将在 1~2 秒内自动挂载。'
} else {
  Write-Host '已发起启动 Codex 桌面端，请等待窗口加载完成（若 9229 端口未就绪，可访问 http://127.0.0.1:8789 查看独立面板）。'
}
