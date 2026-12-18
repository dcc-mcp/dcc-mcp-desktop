@echo off
setlocal DisableDelayedExpansion
call "%~dp0start-wecom-guide.cmd" --active-panel
exit /b %ERRORLEVEL%
