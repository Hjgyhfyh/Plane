@echo off
setlocal
title Plane
node -e "const [major, minor] = process.versions.node.split('.').map(Number); process.exit(major > 22 || major === 22 && minor >= 13 ? 0 : 1)" 2>nul
if not errorlevel 1 goto launch

echo Installing Node.js LTS...
where winget.exe >nul 2>nul
if errorlevel 1 (
  echo WinGet is unavailable. Install Node.js LTS from https://nodejs.org/ and try again.
  pause
  exit /b 1
)
winget install --id OpenJS.NodeJS.LTS --exact --source winget
if errorlevel 1 (
  echo Node.js installation failed.
  pause
  exit /b 1
)
set "PATH=%ProgramFiles%\nodejs;%PATH%"

:launch
node "%~dp0launcher.mjs"
if errorlevel 1 pause
