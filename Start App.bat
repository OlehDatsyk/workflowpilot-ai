@echo off
setlocal
title WorkflowPilot AI
cd /d "%~dp0"

where node >nul 2>nul || goto nonode
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=19)?0:1)" || goto oldnode

rem Install again only when the lock file has changed since the last install.
fc /b package-lock.json node_modules\.installed-lock >nul 2>nul && goto start
echo Installing components. This takes a few minutes the first time...
call npm ci --no-audit --no-fund || goto noinstall
copy /y package-lock.json node_modules\.installed-lock >nul

:start
call npm run app -- --open
if errorlevel 1 goto failed
goto end

:nonode
echo Node.js is not installed. Get version 24 LTS from https://nodejs.org, then start this file again.
goto failed
:oldnode
echo This app needs Node.js 22.19 or newer. Installed:
node -v
echo Get version 24 LTS from https://nodejs.org, then start this file again.
goto failed
:noinstall
echo The installation failed. Close other windows of this app, check the internet connection
echo and read the messages above.
:failed
echo.
echo WorkflowPilot AI has stopped because of a problem. The messages above say why.
if not defined NO_PAUSE pause
exit /b 1
:end
