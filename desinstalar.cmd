@echo off
rem Desliga o Painel K1C e tira ele da inicializacao do Windows.
rem Depois disso, e so apagar esta pasta.
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0painel\inicializacao-windows.ps1" -Remover
powershell -NoProfile -Command "$t = ('%~dp0painel\server.js').ToLower(); $p = Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -and $_.CommandLine.ToLower().Contains($t) }; if ($p) { $p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; Write-Host ('Painel parado (PID ' + $_.ProcessId + ')') } } else { Write-Host 'O painel nao estava rodando.' }"
echo.
echo Pronto. Agora voce pode apagar esta pasta.
echo No OrcaSlicer, apague o campo Device UI da impressora.
echo.
pause
