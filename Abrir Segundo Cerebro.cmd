@echo off
title Segundo Cerebro
cd /d "%~dp0"
where node >nul 2>nul || (echo Instale o Node.js em https://nodejs.org e abra este arquivo de novo. & pause & exit /b 1)
if not exist node_modules call npm install
node server.mjs --abrir
if errorlevel 1 pause
