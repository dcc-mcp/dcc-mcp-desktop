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
set "DCC_BUDDY_PREVIEW_DIR=%~dp0..\..\src-tauri\target\live-guide\debug"
set "CLIENT=%DCC_BUDDY_PREVIEW_DIR%\dcc-mcp-desktop.exe"
if not exist "%CLIENT%" goto missing
if not exist "%DCC_BUDDY_PREVIEW_DIR%\guide-provider\dcc-cua.exe" goto missing
set "COACH_LANG=zh-CN"
set "SCOPE=apps"
if /i "%~1"=="--with-rail" (
  set "SCOPE=both"
  shift /1
)
if /i "%~1"=="--rail-only" (
  if not "%SCOPE%"=="apps" exit /b 2
  set "SCOPE=rail"
  shift /1
)
if /i "%~1"=="--active-panel" (
  if not "%SCOPE%"=="apps" exit /b 2
  set "SCOPE=panel"
  shift /1
)
if not "%~2"=="" exit /b 2
if "%~1"=="" goto launch
if /i "%~1"=="zh-CN" goto launch
if /i "%~1"=="en-US" set "COACH_LANG=en-US"
if /i "%~1"=="ja-JP" set "COACH_LANG=ja-JP"
if /i not "%~1"=="%COACH_LANG%" exit /b 2
:launch
if "%SCOPE%"=="rail" goto rail
if "%SCOPE%"=="panel" goto panel
if "%SCOPE%"=="both" goto both
"%CLIENT%" --show-coach --guide-wecom %COACH_LANG%
goto done
:rail
"%CLIENT%" --show-coach --open-workbench %COACH_LANG%
goto done
:panel
"%CLIENT%" --show-coach --open-active-bot %COACH_LANG%
goto done
:both
"%CLIENT%" --show-coach --guide-wecom-with-rail %COACH_LANG%
:done
if errorlevel 1 goto missing
exit /b 0
:missing
echo Check the desktop build and its guide-provider directory. See scripts\onboarding\README.md.
pause
exit /b 1
