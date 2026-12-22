@echo off
setlocal
title Plane

set "PLANE_NODE_VERSION=v26.15.1"
set "PLANE_NODE_ARCH=x64"
set "PLANE_NODE_HASH=d2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e"
if /i "%PROCESSOR_ARCHITECTURE%"=="ARM64" goto arm
if /i "%PROCESSOR_ARCHITEW6432%"=="ARM64" goto arm
goto runtime

:arm
set "PLANE_NODE_ARCH=arm64"
set "PLANE_NODE_HASH=41319cc1ed09ff2ec785fcc23343867d03e9479c5ebed3546a7fa50fb220729a"

:runtime
set "PLANE_RUNTIME_ROOT=%LOCALAPPDATA%\Plane\runtime"
set "PLANE_NODE_NAME=node-%PLANE_NODE_VERSION%-win-%PLANE_NODE_ARCH%"
set "PLANE_NODE_HOME=%PLANE_RUNTIME_ROOT%\%PLANE_NODE_NAME%"
if exist "%PLANE_NODE_HOME%\node.exe" if exist "%PLANE_NODE_HOME%\node_modules\npm\bin\npm-cli.js" goto launch

echo Downloading Node.js LTS for Plane...
powershell.exe -NoProfile -Command ^
  "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue';" ^
  "$root = [IO.Path]::GetFullPath($env:PLANE_RUNTIME_ROOT); $target = [IO.Path]::GetFullPath($env:PLANE_NODE_HOME);" ^
  "$stage = Join-Path $root ([guid]::NewGuid().ToString()); $archive = Join-Path $stage 'node.zip';" ^
  "if ([IO.Path]::GetDirectoryName($target) -ne $root -or [IO.Path]::GetDirectoryName($stage) -ne $root) { throw 'Invalid runtime path.' }" ^
  "[void](New-Item -ItemType Directory -Path $stage -Force);" ^
  "try {" ^
  "  $url = 'https://nodejs.org/dist/' + $env:PLANE_NODE_VERSION + '/' + $env:PLANE_NODE_NAME + '.zip';" ^
  "  Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $archive -TimeoutSec 120;" ^
  "  $sha = [Security.Cryptography.SHA256]::Create(); $stream = [IO.File]::OpenRead($archive);" ^
  "  try { $hash = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') } finally { $stream.Dispose(); $sha.Dispose() }" ^
  "  if ($hash -ne $env:PLANE_NODE_HASH) { throw 'Node.js archive checksum mismatch.' }" ^
  "  & (Join-Path $env:SystemRoot 'System32\tar.exe') -xf $archive -C $stage;" ^
  "  if ($LASTEXITCODE -ne 0) { throw 'Could not extract Node.js archive.' }" ^
  "  $extracted = Join-Path $stage $env:PLANE_NODE_NAME;" ^
  "  try { [IO.Directory]::Move($extracted, $target) } catch { if (-not (Test-Path -LiteralPath (Join-Path $target 'node.exe'))) { throw } }" ^
  "} finally { Remove-Item -LiteralPath $stage -Recurse -Force }"
if errorlevel 1 (
  pause
  exit /b 1
)

:launch
if /i "%~1"=="--runtime-path" (
  echo "%PLANE_NODE_HOME%"
  exit /b 0
)
set "PATH=%PLANE_NODE_HOME%;%PATH%"
if not defined NODE_USE_SYSTEM_CA set "NODE_USE_SYSTEM_CA=1"
"%PLANE_NODE_HOME%\node.exe" "%~dp0launcher.mjs"
if errorlevel 1 pause
