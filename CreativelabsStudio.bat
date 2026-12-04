@echo off
rem Starts CreativelabsStudio (CreativeLabsGTO). First run opens the setup wizard if anything is missing.
cd /d "%~dp0desktop"
if not exist node_modules (
  echo Installing app files, one moment...
  call npm install --no-audit --no-fund --loglevel=error || goto :fail
)
if not exist node_modules\electron\dist\electron.exe ( call npx --no-install install-electron || goto :fail )
if not exist dist\index.html ( call npm run build || goto :fail )
if not exist dist-electron\main.js ( call npm run build:electron || goto :fail )
start "" /b cmd /c "npx electron dist-electron\main.js"
exit /b 0
:fail
echo.
echo Something went wrong. Is Node.js installed? Run "Install CreativelabsStudio.bat" first.
pause
