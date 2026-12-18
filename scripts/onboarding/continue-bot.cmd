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
if /i "%~1"=="en-US" set "COACH_LANG=en-US"
if /i "%~1"=="ja-JP" set "COACH_LANG=ja-JP"
"%CLIENT%" --show-coach --workbench %COACH_LANG%
if errorlevel 1 goto missing
exit /b 0
:missing
echo Check the desktop build and its guide-provider directory. See scripts\onboarding\README.md.
pause
exit /b 1
