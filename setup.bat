@echo off
setlocal DisableDelayedExpansion
set "script=%~dp0setup.ps1"
if exist "%~dp0windows\setup.ps1" set "script=%~dp0windows\setup.ps1"
if /i "%~1"=="/filesonly" goto filesonly
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File "%script%"
set "result=%errorlevel%"
pause
exit /b %result%

:filesonly
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File "%script%" -FilesOnly
exit /b %errorlevel%
