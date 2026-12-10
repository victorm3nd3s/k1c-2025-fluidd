# Adiciona (ou remove, com -Remover) o atalho do Painel K1C na pasta Inicializar do Windows.
#   Adicionar: powershell -NoProfile -ExecutionPolicy Bypass -File inicializacao-windows.ps1
#   Remover:   powershell -NoProfile -ExecutionPolicy Bypass -File inicializacao-windows.ps1 -Remover
param([switch]$Remover)

$startup = [Environment]::GetFolderPath('Startup')
$lnk = Join-Path $startup 'Painel K1C.lnk'
$vbs = Join-Path (Split-Path $PSScriptRoot -Parent) 'Iniciar Painel K1C.vbs'

if ($Remover) {
  if (Test-Path -LiteralPath $lnk) {
    Remove-Item -LiteralPath $lnk -Confirm:$false
    Write-Host "Removido: $lnk"
  } else {
    Write-Host "Nao havia atalho em: $lnk"
  }
  return
}

if (-not (Test-Path -LiteralPath $vbs)) { Write-Host "ERRO: nao achei $vbs"; exit 1 }

$shell = New-Object -ComObject WScript.Shell
$s = $shell.CreateShortcut($lnk)
$s.TargetPath = Join-Path $env:WINDIR 'System32\wscript.exe'
$s.Arguments = '"' + $vbs + '"'
$s.WorkingDirectory = Split-Path $vbs -Parent
$s.Description = 'Inicia o Painel K1C (Fluidd local + camera) para o OrcaSlicer'
$s.Save()

$check = $shell.CreateShortcut($lnk)
Write-Host "Atalho criado: $lnk"
Write-Host "  Alvo:       $($check.TargetPath)"
Write-Host "  Argumentos: $($check.Arguments)"
