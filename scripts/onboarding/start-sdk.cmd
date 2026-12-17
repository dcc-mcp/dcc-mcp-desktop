@echo off
setlocal
set "DCC_BUDDY_PREVIEW_DIR=%~dp0..\..\src-tauri\target\guidekit-sdk\debug"
if not exist "%DCC_BUDDY_PREVIEW_DIR%\dcc-mcp-desktop.exe" (
  echo Build the isolated GuideKit preview first. See scripts\onboarding\README.md.
  if "%~1"=="" pause
  exit /b 1
)
if "%~1"=="" (
  call "%~dp0start.cmd" --previous-version 0.1.9
) else (
  call "%~dp0start.cmd" %*
)
exit /b %ERRORLEVEL%
