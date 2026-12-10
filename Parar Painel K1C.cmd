@echo off
rem Para o Painel K1C (somente o node que roda painel\server.js).
powershell -NoProfile -Command "$p = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -like '*painel\server.js*' }; if ($p) { $p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; Write-Host ('Painel parado (PID ' + $_.ProcessId + ')') } } else { Write-Host 'O painel nao estava rodando.' }"
pause
