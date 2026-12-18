@echo off
setlocal DisableDelayedExpansion
call "%~dp0start.cmd" %*
exit /b %ERRORLEVEL%
