@echo off
setlocal DisableDelayedExpansion
if /i "%~1"=="--diagnostics" (
  set "DCC_BUDDY_GUIDE_DIAGNOSTICS=1"
  shift
)
set "DCC_MCP_DESKTOP_ISOLATED="
set "DCC_BUDDY_GUIDE_PREVIEW="
set "DCC_BUDDY_GUIDE_LIVE="
set "DCC_BUDDY_GUIDE_DIRECT="
set "DCC_BUDDY_GUIDE_FIXTURE="
if not defined DCC_BUDDY_PREVIEW_DIR set "DCC_BUDDY_PREVIEW_DIR=%~dp0..\..\src-tauri\target\live-guide\debug"
set "CLIENT=%DCC_BUDDY_PREVIEW_DIR%\dcc-mcp-desktop.exe"
if not exist "%CLIENT%" goto missing
if /i "%~1"=="--fixture" goto fixture
set "COACH_LANG=zh-CN"
if /i "%~1"=="en-US" set "COACH_LANG=en-US"
if /i "%~1"=="ja-JP" set "COACH_LANG=ja-JP"
"%CLIENT%" --show-coach %COACH_LANG%
goto done
:fixture
"%CLIENT%" --native-coach-fixture
:done
if errorlevel 1 (
  echo DCC Buddy could not open its native coach.
  pause
  exit /b 1
)
exit /b 0
:missing
echo Build DCC Buddy first using scripts\onboarding\build-live.cmd.
pause
exit /b 1
