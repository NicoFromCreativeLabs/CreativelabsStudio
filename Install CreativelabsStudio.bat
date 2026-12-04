@echo off
rem CreativelabsStudio installer: prepares the app shell, then opens the setup wizard.
title CreativelabsStudio - Setup
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required for the app shell. Installing it with winget...
  winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements
  echo.
  echo Node.js was installed. Please close this window and run this file again.
  pause
  exit /b 0
)
rem the app shell needs Node.js 22.12 or newer
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=12)?0:1)"
if errorlevel 1 (
  echo Your Node.js is too old for CreativelabsStudio. Updating it with winget...
  winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements
  echo.
  echo Please close this window and run this file again. If you see this message again,
  echo install the current "LTS" version from https://nodejs.org/
  pause
  exit /b 0
)
cd desktop
echo [1/3] Downloading app files. This takes a minute or two...
call npm install --no-audit --no-fund --loglevel=error || goto :fail
call npx --no-install install-electron || goto :fail
echo [2/3] Building the app...
call npm run build || goto :fail
cd ..
echo [3/3] Opening the setup wizard. Keep this window open while you use it.
rem --setup forces the wizard even if everything is already installed (repair / update)
start "" /b cmd /c "cd desktop && npx electron dist-electron\main.js --setup"
exit /b 0
:fail
echo.
echo Setup could not prepare the app. See the messages above.
pause
