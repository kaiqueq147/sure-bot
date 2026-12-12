@echo off
cd /d "%~dp0"
where node >nul 2>nul || (echo Instale o Node.js 22+ em https://nodejs.org & pause & exit /b 1)
if not exist node_modules (echo Instalando dependencias... & call npm install)
echo Abrindo em http://127.0.0.1:8787
start "" http://127.0.0.1:8787
node server.mjs
pause
