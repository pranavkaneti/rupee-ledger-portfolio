@echo off
cd /d "%~dp0"
if exist "%~dp0.tools\node\node.exe" set "PATH=%~dp0.tools\node;%PATH%"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 24 or newer is required. See README.md.
  pause
  exit /b 1
)
if not exist "node_modules\express\package.json" (
  echo Project dependencies are missing. See README.md for the setup steps.
  pause
  exit /b 1
)
node server.js
if errorlevel 1 pause
