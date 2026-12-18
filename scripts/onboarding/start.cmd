@echo off
setlocal DisableDelayedExpansion
pushd "%~dp0..\.." || exit /b 1
set "VX_EXE="
for %%V in (vx.exe) do set "VX_EXE=%%~$PATH:V"
for %%V in ("%USERPROFILE%\.local\bin\vx.exe" "%USERPROFILE%\.vx\bin\vx.exe" "%USERPROFILE%\.cargo\bin\vx.exe" "%LOCALAPPDATA%\Microsoft\WinGet\Links\vx.exe") do if not defined VX_EXE if exist "%%~V" set "VX_EXE=%%~V"
if not defined VX_EXE (
  echo Install VX and prepare Python 3.12. See scripts\onboarding\README.md. 1>&2
  popd
  if "%~1"=="" pause
  exit /b 1
)
for %%V in ("%VX_EXE%") do set "PATH=%%~dpV;%PATH%"
set "DCC_BUDDY_VX=%VX_EXE%"
set "CACHE=--cache-mode offline"
if /i "%~1"=="--build" set "CACHE="
if /i "%~1"=="--verify" set "CACHE="
if /i "%~1"=="--self-test" (
  "%VX_EXE%" %CACHE% python -B -E -s scripts/onboarding/test_launch.py
) else (
  "%VX_EXE%" %CACHE% python -B -E -s scripts/onboarding/launch.py %*
)
set "RESULT=%ERRORLEVEL%"
popd
if not "%RESULT%"=="0" if "%~1"=="" pause
exit /b %RESULT%
