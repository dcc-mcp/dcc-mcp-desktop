@echo off
setlocal DisableDelayedExpansion
if not defined DCC_BUDDY_PREVIEW_DIR set "DCC_BUDDY_PREVIEW_DIR=%~dp0..\..\src-tauri\target\live-guide\debug"
call "%~dp0start.cmd" --live-preview %*
set "RESULT=%ERRORLEVEL%"
if not "%RESULT%"=="0" pause
exit /b %RESULT%
