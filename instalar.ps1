# Instalador do Painel K1C (Windows).
# Uso normal: de dois cliques em instalar.cmd.
#
# Opcoes (para quem roda pelo terminal):
#   -PrinterIp 192.168.0.50   usa este IP em vez de procurar a impressora na rede
#   -NaoPerguntar             nao faz perguntas (usa a impressora encontrada e os padroes)
#   -SemInicializacao         nao adiciona o painel a inicializacao do Windows
#   -NaoIniciar               nao liga o painel no final
param(
  [string]$PrinterIp = '',
  [switch]$NaoPerguntar,
  [switch]$SemInicializacao,
  [switch]$NaoIniciar
)

$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {}

$Root = $PSScriptRoot
$Painel = Join-Path $Root 'painel'
$FluiddDir = Join-Path $Root 'fluidd'
$ConfigPath = Join-Path $Painel 'config.json'
$Launcher = Join-Path $Root 'Iniciar Painel K1C.vbs'

# Versao do Fluidd testada com o painel e o SHA256 publicado no release oficial.
$FluiddVersion = 'v1.38.2'
$FluiddUrl = "https://github.com/fluidd-core/fluidd/releases/download/$FluiddVersion/fluidd.zip"
$FluiddSha256 = 'FE57A4A7CD22F6BD9D39922F0F8A5E26475D823BD1E5F0763186391587F49D2D'

function Write-Step([string]$text) { Write-Host ''; Write-Host "==> $text" -ForegroundColor Cyan }
function Write-Done([string]$text) { Write-Host "    ok: $text" -ForegroundColor Green }
function Write-Note([string]$text) { Write-Host "    atencao: $text" -ForegroundColor Yellow }
function Stop-Install([string]$text) { Write-Host ''; Write-Host "ERRO: $text" -ForegroundColor Red; exit 1 }

function Read-YesNo([string]$question, [bool]$default) {
  if ($NaoPerguntar) { return $default }
  $suffix = if ($default) { '[S/n]' } else { '[s/N]' }
  $answer = Read-Host "$question $suffix"
  if ([string]::IsNullOrWhiteSpace($answer)) { return $default }
  $a = $answer.Trim().ToLower()
  return ($a.StartsWith('s') -or $a.StartsWith('y'))
}

function Test-IpFormat([string]$ip) {
  return ($ip -match '^\d{1,3}(\.\d{1,3}){3}$')
}

function Get-PrinterInfo([string]$ip) {
  try {
    $srv = Invoke-RestMethod -UseBasicParsing -TimeoutSec 4 -Uri "http://${ip}:7125/server/info"
    $inf = Invoke-RestMethod -UseBasicParsing -TimeoutSec 4 -Uri "http://${ip}:7125/printer/info"
  } catch {
    return $null
  }
  $camera = $false
  try {
    $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 4 -Uri "http://${ip}:8000/call/webrtc_local"
    $camera = ($r.StatusCode -eq 200)
  } catch {}
  return [pscustomobject]@{
    Ip       = $ip
    Nome     = ([string]$inf.result.hostname).Trim()
    Creality = [bool]$srv.result.nexusp_version
    Camera   = $camera
  }
}

# Procura, em cada rede /24 deste PC, quem tem a porta 7125 (API da impressora) aberta.
function Find-PrinterIps {
  $addrs = @()
  try {
    $addrs = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop |
      Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
      Select-Object -ExpandProperty IPAddress
  } catch {
    $addrs = [Net.Dns]::GetHostAddresses([Net.Dns]::GetHostName()) |
      Where-Object { $_.AddressFamily -eq 'InterNetwork' } |
      ForEach-Object { $_.ToString() }
  }
  $prefixes = New-Object System.Collections.Generic.List[string]
  foreach ($a in $addrs) {
    $p = ($a.Split('.')[0..2]) -join '.'
    if (-not $prefixes.Contains($p)) { $prefixes.Add($p) }
  }
  $found = New-Object System.Collections.Generic.List[string]
  foreach ($p in $prefixes) {
    Write-Host "    procurando em $p.1 a $p.254 ..."
    $pending = New-Object System.Collections.Generic.List[object]
    foreach ($i in 1..254) {
      $ip = "$p.$i"
      $client = New-Object System.Net.Sockets.TcpClient
      try {
        [void]$client.BeginConnect($ip, 7125, $null, $null)
        $pending.Add([pscustomobject]@{ Client = $client; Ip = $ip })
      } catch {
        $client.Close()
      }
    }
    Start-Sleep -Milliseconds 2000
    foreach ($x in $pending) {
      if ($x.Client.Connected) { $found.Add($x.Ip) }
      $x.Client.Close()
    }
  }
  return $found
}

function Get-PanelStatus([int]$port) {
  try {
    return Invoke-RestMethod -UseBasicParsing -TimeoutSec 2 -Uri "http://127.0.0.1:$port/k1c-painel/status"
  } catch {
    return $null
  }
}

function Test-PortFree([int]$port) {
  try {
    $listener = New-Object System.Net.Sockets.TcpListener([Net.IPAddress]::Loopback, $port)
    $listener.Start()
    $listener.Stop()
    return $true
  } catch {
    return $false
  }
}

function Stop-ThisPanel {
  $target = (Join-Path $Painel 'server.js').ToLower()
  $procs = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine.ToLower().Contains($target) }
  foreach ($p in $procs) {
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    Write-Done "painel anterior parado (PID $($p.ProcessId))"
  }
  if ($procs) { Start-Sleep -Seconds 1 }
}

Write-Host ''
Write-Host 'Painel K1C - Fluidd + camera para Creality K1C 2025 no OrcaSlicer' -ForegroundColor White
Write-Host "Pasta: $Root"

# 1. Node.js -----------------------------------------------------------------
Write-Step 'Verificando o Node.js'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Stop-Install 'Node.js nao encontrado. Instale a versao LTS em https://nodejs.org (ou rode: winget install OpenJS.NodeJS.LTS), feche esta janela e rode o instalador de novo.'
}
$nodeVersion = ((& node --version) | Out-String).Trim().TrimStart('v')
$nodeMajor = 0
[void][int]::TryParse($nodeVersion.Split('.')[0], [ref]$nodeMajor)
if ($nodeMajor -lt 18) { Stop-Install "Node.js $nodeVersion e antigo demais: precisa da versao 18 ou mais nova (https://nodejs.org)." }
Write-Done "Node.js v$nodeVersion"

# Arquivos baixados da internet ganham a marca "veio da internet"; tira essa marca
# so dos arquivos desta pasta para o Windows nao bloquear os scripts do painel.
Get-ChildItem -LiteralPath $Root -Recurse -File -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -notlike "$FluiddDir*" -and $_.FullName -notlike '*\node_modules\*' } |
  Unblock-File -ErrorAction SilentlyContinue

# 2. Para o painel desta pasta, se estiver rodando ----------------------------
Write-Step 'Preparando'
Stop-ThisPanel
Write-Done 'pronto para instalar'

# 3. Dependencias -------------------------------------------------------------
Write-Step 'Instalando as dependencias do painel (npm)'
Push-Location $Painel
& npm.cmd ci --omit=dev --no-fund --no-audit --loglevel=error
$npmCode = $LASTEXITCODE
if ($npmCode -ne 0) {
  & npm.cmd install --omit=dev --no-fund --no-audit --loglevel=error
  $npmCode = $LASTEXITCODE
}
Pop-Location
if ($npmCode -ne 0) { Stop-Install 'o npm nao conseguiu instalar as dependencias. Confira sua internet e tente de novo.' }
Write-Done 'dependencias instaladas'

# 4. Fluidd -------------------------------------------------------------------
Write-Step "Baixando o Fluidd $FluiddVersion (release oficial)"
$marker = Join-Path $FluiddDir '.versao'
$installed = (Test-Path (Join-Path $FluiddDir 'index.html')) -and (Test-Path $marker) -and ((Get-Content $marker -Raw).Trim() -eq $FluiddVersion)
if ($installed) {
  Write-Done 'ja estava instalado'
} else {
  $tmp = Join-Path $env:TEMP ('fluidd-' + [guid]::NewGuid().ToString('N') + '.zip')
  try {
    Invoke-WebRequest -UseBasicParsing -Uri $FluiddUrl -OutFile $tmp -ErrorAction Stop
  } catch {
    Stop-Install "nao consegui baixar o Fluidd ($FluiddUrl): $($_.Exception.Message)"
  }
  $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $tmp).Hash
  if ($hash -ne $FluiddSha256) {
    Remove-Item -LiteralPath $tmp -Force
    Stop-Install "o arquivo baixado nao confere com o release oficial (SHA256 $hash)."
  }
  if (Test-Path $FluiddDir) { Remove-Item -LiteralPath $FluiddDir -Recurse -Force }
  Expand-Archive -LiteralPath $tmp -DestinationPath $FluiddDir -Force
  Remove-Item -LiteralPath $tmp -Force
  [IO.File]::WriteAllText($marker, $FluiddVersion)
  Write-Done "Fluidd $FluiddVersion instalado (SHA256 conferido)"
}

# 5. Impressora ---------------------------------------------------------------
Write-Step 'Localizando a impressora'
$printer = $null
$oldConfig = $null
if (Test-Path $ConfigPath) {
  try { $oldConfig = Get-Content $ConfigPath -Raw | ConvertFrom-Json } catch {}
}

if ($PrinterIp) {
  if (-not (Test-IpFormat $PrinterIp)) { Stop-Install "IP invalido: $PrinterIp" }
  $printer = Get-PrinterInfo $PrinterIp
  if (-not $printer) {
    Write-Note "nada respondeu na porta 7125 de $PrinterIp (impressora desligada?). Vou salvar esse IP mesmo assim."
    $printer = [pscustomobject]@{ Ip = $PrinterIp; Nome = '?'; Creality = $true; Camera = $true }
  }
} elseif ($oldConfig -and $oldConfig.printerIp) {
  $printer = Get-PrinterInfo ([string]$oldConfig.printerIp)
  if ($printer) { Write-Done "a impressora ja configurada respondeu em $($printer.Ip)" }
  else { Write-Note "a impressora configurada antes ($($oldConfig.printerIp)) nao respondeu; vou procurar na rede." }
}

if (-not $printer) {
  $list = @()
  foreach ($ip in (Find-PrinterIps)) {
    $info = Get-PrinterInfo $ip
    if ($info) { $list += $info }
  }
  $list = @($list | Sort-Object -Property @{ Expression = 'Creality'; Descending = $true }, @{ Expression = 'Camera'; Descending = $true })

  if ($list.Count -eq 0) {
    Write-Note 'nenhuma impressora encontrada. Confira se ela esta ligada e na mesma rede deste PC.'
    if ($NaoPerguntar) { Stop-Install 'rode de novo informando o IP: instalar.cmd -PrinterIp 192.168.0.50' }
    do {
      $typed = (Read-Host 'Digite o IP da impressora (aparece na tela dela, nas configuracoes de rede)').Trim()
    } until (Test-IpFormat $typed)
    $printer = Get-PrinterInfo $typed
    if (-not $printer) {
      Write-Note "nada respondeu em $typed; vou salvar esse IP mesmo assim."
      $printer = [pscustomobject]@{ Ip = $typed; Nome = '?'; Creality = $true; Camera = $true }
    }
  } elseif ($list.Count -eq 1 -or $NaoPerguntar) {
    $printer = $list[0]
  } else {
    Write-Host '    Encontrei mais de uma impressora:'
    for ($i = 0; $i -lt $list.Count; $i++) {
      $tag = if ($list[$i].Creality) { 'Creality' } else { 'Klipper/Moonraker' }
      Write-Host ("      {0}) {1}  {2}  ({3})" -f ($i + 1), $list[$i].Ip, $list[$i].Nome, $tag)
    }
    do {
      $n = 0
      [void][int]::TryParse((Read-Host '    Numero da impressora'), [ref]$n)
    } until ($n -ge 1 -and $n -le $list.Count)
    $printer = $list[$n - 1]
  }
}

Write-Done "impressora: $($printer.Nome) em $($printer.Ip)"
if (-not $printer.Creality) { Write-Note 'a API dessa impressora nao parece ser a da Creality (nexusp); o painel deve funcionar, mas foi feito para a K1C 2025.' }
if (-not $printer.Camera) { Write-Note 'a camera WebRTC (porta 8000) nao respondeu; o painel funciona, mas pode ficar sem video.' }

# 6. Porta e configuracao -----------------------------------------------------
Write-Step 'Salvando a configuracao'
$port = 4408
if ($oldConfig -and $oldConfig.listenPort) { $port = [int]$oldConfig.listenPort }
$chosen = 0
for ($p = $port; $p -lt $port + 30; $p++) {
  if (Test-PortFree $p) { $chosen = $p; break }
}
if ($chosen -eq 0) { Stop-Install "nao achei porta livre entre $port e $($port + 29)." }
if ($chosen -ne $port) { Write-Note "a porta $port ja esta em uso por outro programa; vou usar a $chosen." }

$cfg = [ordered]@{
  printerIp     = $printer.Ip
  moonrakerPort = 7125
  cameraPort    = 8000
  listenHost    = '127.0.0.1'
  listenPort    = $chosen
}
[IO.File]::WriteAllText($ConfigPath, ($cfg | ConvertTo-Json), (New-Object System.Text.UTF8Encoding($false)))
Write-Done "painel/config.json (impressora $($printer.Ip), porta $chosen)"
$url = "http://127.0.0.1:$chosen"

# 7. Liga o painel ------------------------------------------------------------
if (-not $NaoIniciar) {
  Write-Step 'Ligando o painel'
  Start-Process -FilePath (Join-Path $env:WINDIR 'System32\wscript.exe') -ArgumentList ('"' + $Launcher + '"')
  $status = $null
  for ($i = 0; $i -lt 20 -and -not $status; $i++) {
    Start-Sleep -Milliseconds 500
    $status = Get-PanelStatus $chosen
  }
  if ($status) { Write-Done "painel no ar em $url" }
  else { Write-Note "o painel nao respondeu em $url. Veja o arquivo painel\painel.log." }
}

# 8. Inicializacao do Windows -------------------------------------------------
if (-not $SemInicializacao) {
  Write-Step 'Inicializacao do Windows'
  if (Read-YesNo '    Ligar o painel automaticamente quando o Windows iniciar?' $true) {
    & (Join-Path $Painel 'inicializacao-windows.ps1')
  } else {
    Write-Done 'nao adicionado (para ligar, use "Iniciar Painel K1C.vbs")'
  }
}

# 9. Instrucoes do OrcaSlicer -------------------------------------------------
Write-Host ''
Write-Host '==================================================================' -ForegroundColor Green
Write-Host " Pronto! Painel: $url" -ForegroundColor Green
Write-Host '==================================================================' -ForegroundColor Green
Write-Host ''
Write-Host ' Falta so configurar o OrcaSlicer (uma vez):'
Write-Host '   1. Clique no icone de Wi-Fi ao lado do nome da impressora.'
Write-Host "   2. Tipo de host: CrealityPrint    Hostname/IP: $($printer.Ip)"
Write-Host "   3. Device UI: $url"
Write-Host '   4. OK, e abra a aba Dispositivo (Device).'
Write-Host ''
Write-Host ' Dica: reserve um IP fixo para a impressora no seu roteador (reserva de DHCP).'
Write-Host ''

if (-not $NaoPerguntar -and -not $NaoIniciar) {
  if (Read-YesNo ' Abrir o painel no navegador agora?' $true) { Start-Process $url }
}
exit 0
