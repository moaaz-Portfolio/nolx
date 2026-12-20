@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo === DeepSeek Agent setup ===
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install it from https://nodejs.org then run this again.
  pause
  exit /b 1
)
if not exist node_modules (
  echo Installing packages...
  call npm install
)
if not exist .env (
  echo Creating .env from .env.example ...
  copy .env.example .env >nul
  notepad .env
)
echo Installing the browser (patchright + chrome) if needed...
call npx patchright install chrome
echo.
echo Starting the bot. Keep this window open.
call npm start
pause
