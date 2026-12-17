@echo off
setlocal
pushd "%~dp0..\.." || exit /b 1
set "DCC_MCP_DESKTOP_ISOLATED=1"
set "CLIENT=src-tauri\target\debug\dcc-mcp-desktop.exe"
if defined DCC_BUDDY_PREVIEW_DIR set "CLIENT=%DCC_BUDDY_PREVIEW_DIR%\dcc-mcp-desktop.exe"
if not exist "%CLIENT%" (
  echo Build the Windows client first. See scripts\onboarding\README.md.
  popd
  pause
  exit /b 1
)
if /i "%~1"=="--client" (
  start "DCC Buddy" "%CLIENT%"
  popd
  exit /b 0
)
set "VX_EXE="
for %%V in (vx.exe) do set "VX_EXE=%%~$PATH:V"
for %%V in ("%USERPROFILE%\.local\bin\vx.exe" "%USERPROFILE%\.vx\bin\vx.exe" "%USERPROFILE%\.cargo\bin\vx.exe") do if not defined VX_EXE if exist "%%~V" set "VX_EXE=%%~V"
if not defined VX_EXE (
  echo VX is required to run the isolated Blender demo.
  popd
  pause
  exit /b 1
)
for %%V in ("%VX_EXE%") do set "PATH=%%~dpV;%PATH%"
"%VX_EXE%" python scripts/onboarding/launch.py %*
set "RESULT=%ERRORLEVEL%"
popd
if not "%RESULT%"=="0" if "%~1"=="" pause
exit /b %RESULT%
