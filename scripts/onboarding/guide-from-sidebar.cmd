@echo off
setlocal DisableDelayedExpansion
call "%~dp0start-wecom-guide.cmd" --with-rail
exit /b %ERRORLEVEL%
