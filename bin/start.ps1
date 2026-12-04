param(
  [int]$Port = 8789,
  [switch]$NoCdp,
  [switch]$OpenWeb
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Entry = Join-Path $Root 'bin\codex-usage-monitor.mjs'

$nodeArgs = @($Entry, '--port', "$Port")
if ($NoCdp) { $nodeArgs += '--no-cdp' }

if ($OpenWeb) {
  Start-Job -ScriptBlock {
    param($p)
    Start-Sleep -Milliseconds 1200
    Start-Process "http://127.0.0.1:$p"
  } -ArgumentList $Port | Out-Null
}

& node @nodeArgs
