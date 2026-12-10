@echo off
rem Para o Painel K1C desta pasta (somente o node que roda painel\server.js daqui).
setlocal
powershell -NoProfile -Command "$t = ('%~dp0painel\server.js').ToLower(); $p = Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -and $_.CommandLine.ToLower().Contains($t) }; if ($p) { $p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; Write-Host ('Painel parado (PID ' + $_.ProcessId + ')') } } else { Write-Host 'O painel nao estava rodando.' }"
pause
