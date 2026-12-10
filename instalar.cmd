@echo off
rem Instalador do Painel K1C: de dois cliques neste arquivo.
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0instalar.ps1" %*
echo.
pause
