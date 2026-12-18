@echo off
setlocal DisableDelayedExpansion
if /i "%~1"=="--diagnostics" (
  set "DCC_BUDDY_GUIDE_DIAGNOSTICS=1"
  shift /1
)
set "DCC_MCP_DESKTOP_ISOLATED="
set "DCC_BUDDY_GUIDE_PREVIEW="
set "DCC_BUDDY_GUIDE_LIVE="
set "DCC_BUDDY_GUIDE_DIRECT="
set "DCC_BUDDY_GUIDE_FIXTURE="
if not defined DCC_BUDDY_PREVIEW_DIR set "DCC_BUDDY_PREVIEW_DIR=%~dp0..\..\src-tauri\target\live-guide\debug"
set "CLIENT=%DCC_BUDDY_PREVIEW_DIR%\dcc-mcp-desktop.exe"
if not exist "%CLIENT%" goto missing
if /i "%~1"=="--fixture-flow" goto flow
if /i "%~1"=="--fixture" goto fixture
if /i "%~1"=="--hint-bot" goto bot
if /i "%~1"=="--start-bot" goto bot
if "%~1"=="" goto localized
if /i "%~1"=="zh-CN" goto localized
if /i "%~1"=="en-US" goto localized
if /i "%~1"=="ja-JP" goto localized
echo Expected a supported language or a documented guide switch.
exit /b 2
:bot
if "%~4"=="" exit /b 2
if not "%~5"=="" exit /b 2
"%CLIENT%" --show-coach "%~1" "%~2" "%~3" "%~4"
goto done
:localized
set "COACH_LANG=zh-CN"
if /i "%~1"=="en-US" set "COACH_LANG=en-US"
if /i "%~1"=="ja-JP" set "COACH_LANG=ja-JP"
"%CLIENT%" --show-coach %COACH_LANG%
goto done
:flow
"%CLIENT%" --native-coach-flow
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
