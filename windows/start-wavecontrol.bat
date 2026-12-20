@echo off
setlocal DisableDelayedExpansion
set "script=%~dp0app\run-wavecontrol.ps1"
if not exist "%script%" set "script=%~dp0run-wavecontrol.ps1"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File "%script%" -WorkDirectory "%~dp0."
if errorlevel 1 (
  pause
  exit /b 1
)
