@echo off
setlocal DisableDelayedExpansion
call "%~dp0start-wecom-guide.cmd" --rail-only
exit /b %ERRORLEVEL%
