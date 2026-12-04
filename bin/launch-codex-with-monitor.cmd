@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0launch-codex-with-monitor.ps1" -ForceRestart %*
