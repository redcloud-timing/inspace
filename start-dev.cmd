@echo off
chcp 65001 >nul
setlocal EnableExtensions
title inspace Dev
cd /d "%~dp0"
set "PATH=%APPDATA%\npm;%PATH%"
set "ELECTRON_RUN_AS_NODE="

where node >nul 2>nul
if errorlevel 1 goto :no_node
where pnpm >nul 2>nul
if errorlevel 1 goto :no_pnpm

echo [inspace] Starting the development version, please wait...
node "%~dp0scripts\start-dev.mjs" %*
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" goto :failed
exit /b 0

:no_node
echo.
echo [inspace] Node.js was not found. Install Node.js and double-click this file again.
pause
exit /b 1

:no_pnpm
echo.
echo [inspace] pnpm was not found. Run "npm install -g pnpm" and double-click this file again.
pause
exit /b 1

:failed
echo.
echo [inspace] Failed to start, exit code %EXIT_CODE%. See the error above.
pause
exit /b %EXIT_CODE%
