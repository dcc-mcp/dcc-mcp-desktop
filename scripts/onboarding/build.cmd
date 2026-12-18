@echo off
setlocal DisableDelayedExpansion
call "%~dp0start.cmd" --build
set "RESULT=%ERRORLEVEL%"
if not "%RESULT%"=="0" pause
exit /b %RESULT%
