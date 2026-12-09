<#
=============================================================================
 Instalação / atualização do Hero Sures no Windows Server (VPS)

 Uso (PowerShell como Administrador, na pasta do pacote: dist, public, package*.json, deploy):
   Set-ExecutionPolicy -Scope Process Bypass -Force
   .\deploy\windows\install.ps1

 Rodar de novo = atualizar: para o serviço, troca o código, reinstala as dependências e religa.
 Configuração e dados (C:\herosures\config e data) não são tocados.

 O que faz (idempotente):
  1. confere o Node.js (>= 22.13) e o NSSM
  2. cria C:\herosures\{app,data,config,backups,logs,tools} com permissões fechadas
  3. copia dist/public/package*.json para C:\herosures\app e roda npm ci --omit=dev
  4. serviço "HeroSures" (NSSM) com a conta virtual NT SERVICE\HeroSures, prioridade ABAIXO DO
     NORMAL (a VPS é dividida com o CopyTrade e o HeroBot, que têm prioridade), memória limitada,
     reinício automático e logs com rotação
  5. porta do painel aberta só para a rede do Tailscale (100.64.0.0/10)
  6. backup diário dos bancos (auth.db e sure-bot.db)
=============================================================================
#>
[CmdletBinding()]
param(
  [string]$Root = "C:\herosures",
  [string]$ServiceName = "HeroSures",
  [int]$Port = 3000,
  [int]$HeapMB = 1536,
  [string]$BackupTime = "03:50"
)
$ErrorActionPreference = "Stop"

function Log($msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }
function Warn($msg) { Write-Host "!!! $msg" -ForegroundColor Yellow }
# Avisos no stderr de programas externos (npm, nssm) não devem derrubar o script: vale o código de saída.
function Exec([string]$exe, [string[]]$argv) {
  $prev = $ErrorActionPreference; $ErrorActionPreference = "Continue"
  try { & $exe @argv 2>&1 | ForEach-Object { "$_" } } finally { $ErrorActionPreference = $prev }
  if ($LASTEXITCODE -ne 0) { throw "falhou ($LASTEXITCODE): $exe $($argv -join ' ')" }
}

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw "Rode este script como Administrador." }

$SrcDir  = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$AppDir  = Join-Path $Root "app"
$DataDir = Join-Path $Root "data"
$ConfDir = Join-Path $Root "config"
$BackDir = Join-Path $Root "backups"
$LogDir  = Join-Path $Root "logs"
$ToolDir = Join-Path $Root "tools"
$EnvFile = Join-Path $ConfDir "herosures.env"
$Nssm    = Join-Path $ToolDir "nssm.exe"
$SvcAcct = "NT SERVICE\$ServiceName"

# ---------------------------------------------------------------- Node.js
Log "Node.js"
$nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCmd) { throw "Node.js não encontrado (precisa de >= 22.13)." }
$Node = $nodeCmd.Source
$ver = (& $Node -p "process.versions.node").Trim()
$parts = $ver.Split(".") | ForEach-Object { [int]$_ }
if ($parts[0] -lt 22 -or ($parts[0] -eq 22 -and $parts[1] -lt 13)) { throw "Node $ver é antigo demais; precisa de >= 22.13." }
Write-Host "node $ver em $Node"

# ---------------------------------------------------------------- pastas e permissões
Log "Pastas em $Root"
foreach ($d in @($Root, $AppDir, $DataDir, $ConfDir, $BackDir, $LogDir, $ToolDir)) { New-Item -ItemType Directory -Force -Path $d | Out-Null }
# Raiz sem a herança de C:\ (que dá "Modificar" a Usuários Autenticados): só administradores escrevem.
Exec icacls.exe @($Root, "/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", "*S-1-5-32-545:(OI)(CI)RX", "/Q")
# config (segredos) e backups: usuários comuns não leem nada
foreach ($d in @($ConfDir, $BackDir)) {
  Exec icacls.exe @($d, "/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", "/Q")
}

# ---------------------------------------------------------------- NSSM (o mesmo das outras apps da VPS)
if (-not (Test-Path $Nssm)) {
  $existing = @("C:\herobot\tools\nssm.exe", "C:\copytrade\tools\nssm.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $existing) { throw "NSSM não encontrado: coloque nssm.exe em $Nssm" }
  Copy-Item $existing $Nssm
}

# ---------------------------------------------------------------- para o serviço (atualização)
$svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($svc -and $svc.Status -ne "Stopped") {
  Log "Parando o serviço para atualizar"
  Stop-Service -Name $ServiceName -Force
  (Get-Service -Name $ServiceName).WaitForStatus("Stopped", [TimeSpan]::FromSeconds(60))
}

# ---------------------------------------------------------------- código
Log "Copiando o código para $AppDir"
foreach ($f in @("package.json", "package-lock.json")) { Copy-Item (Join-Path $SrcDir $f) (Join-Path $AppDir $f) -Force }
foreach ($d in @("dist", "public", "deploy")) {
  robocopy.exe (Join-Path $SrcDir $d) (Join-Path $AppDir $d) /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "robocopy falhou em $d ($LASTEXITCODE)" }
}
$global:LASTEXITCODE = 0

Log "npm ci (só produção; o navegador é o Edge da VPS, sem baixar o Chromium do Playwright)"
Push-Location $AppDir
try {
  $env:PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1"
  Exec npm.cmd @("ci", "--omit=dev", "--no-audit", "--no-fund")
} finally { Pop-Location }

if (-not (Test-Path $EnvFile)) { Warn "Falta $EnvFile (AUTH_SECRET, ADMIN_EMAIL, GOLAZO_API_KEY, DATA_DIR...)" }

# ---------------------------------------------------------------- serviço
Log "Serviço $ServiceName (NSSM)"
if (-not (Get-Service -Name $ServiceName -ErrorAction SilentlyContinue)) { Exec $Nssm @("install", $ServiceName, $Node) }
$appParams = "--enable-source-maps --max-old-space-size=$HeapMB --env-file=`"$EnvFile`" `"$(Join-Path $AppDir 'dist\index.js')`""
$settings = @(
  @("Application", $Node),
  @("AppParameters", $appParams),
  @("AppDirectory", $AppDir),
  @("DisplayName", "Hero Sures (monitor de odds)"),
  @("Description", "Painel de arbitragens e odds aumentadas (Hero Sures)"),
  @("Start", "SERVICE_DELAYED_AUTO_START"),
  # A VPS é dividida com o CopyTrade e o HeroBot (operam dinheiro): eles têm prioridade de CPU.
  @("AppPriority", "BELOW_NORMAL_PRIORITY_CLASS"),
  @("AppStdout", (Join-Path $LogDir "herosures.log")),
  @("AppStderr", (Join-Path $LogDir "herosures.log")),
  @("AppRotateFiles", "1"),
  @("AppRotateOnline", "1"),
  @("AppRotateBytes", "20971520"),
  @("AppExit", "Default", "Restart"),
  @("AppRestartDelay", "5000"),
  @("AppThrottle", "15000"),
  @("AppStopMethodSkip", "0"),
  @("AppStopMethodConsole", "15000"),
  @("AppStopMethodWindow", "5000"),
  @("AppStopMethodThreads", "5000")
)
foreach ($s in $settings) { Exec $Nssm (@("set", $ServiceName) + $s) | Out-Null }
Exec sc.exe @("config", $ServiceName, "obj=", $SvcAcct)
Exec sc.exe @("failure", $ServiceName, "reset=", "300", "actions=", "restart/5000/restart/10000/restart/60000")

Log "Permissões da conta $SvcAcct"
Exec icacls.exe @($Root,    "/grant:r", "${SvcAcct}:(OI)(CI)RX", "/Q")
Exec icacls.exe @($ConfDir, "/grant:r", "${SvcAcct}:(OI)(CI)R", "/Q")
# data guarda os bancos e o perfil do navegador das casas
Exec icacls.exe @($DataDir, "/grant:r", "${SvcAcct}:(OI)(CI)M", "/Q")
Exec icacls.exe @($LogDir,  "/grant:r", "${SvcAcct}:(OI)(CI)M", "/Q")

# ---------------------------------------------------------------- firewall
Log "Firewall: porta $Port só pela rede do Tailscale"
$rule = "Hero Sures via Tailscale"
Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName $rule -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port -RemoteAddress "100.64.0.0/10" -Profile Any | Out-Null

# ---------------------------------------------------------------- backup diário
Log "Tarefa agendada de backup ($BackupTime)"
$action  = New-ScheduledTaskAction -Execute $Node -Argument "`"$(Join-Path $AppDir 'deploy\windows\backup.mjs')`" `"$DataDir`" `"$BackDir`" 14"
$trigger = New-ScheduledTaskTrigger -Daily -At $BackupTime
$taskPrincipal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName "$ServiceName Backup" -Action $action -Trigger $trigger -Principal $taskPrincipal -Force | Out-Null

# ---------------------------------------------------------------- start
if (Test-Path $EnvFile) {
  Log "Iniciando o serviço"
  Start-Service -Name $ServiceName
  Start-Sleep -Seconds 5
  Get-Service -Name $ServiceName | Format-Table -AutoSize
} else {
  Warn "Serviço NÃO iniciado: crie $EnvFile e rode  Start-Service $ServiceName"
}

Write-Host @"

=====================================================================
Pronto. Painel: http://<ip-tailscale-da-vps>:$Port
  notepad $EnvFile                 (config; depois Restart-Service $ServiceName)
  Get-Content $LogDir\herosures.log -Tail 50 -Wait   (logs ao vivo)
  Start-ScheduledTask "$ServiceName Backup"          (backup agora)
=====================================================================
"@
