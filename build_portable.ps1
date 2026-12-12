$ErrorActionPreference = "Stop"
$root = "C:\Users\kaiqu\orca\sure-bot"
$out  = Join-Path $root "betako-portable"

Write-Host "Limpando destino..."
Remove-Item -Recurse -Force $out -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $out | Out-Null

Write-Host "Copiando codigo..."
Get-ChildItem (Join-Path $root "betako") -File | Where-Object {
  $_.Name -notin @("exemplo_cpfs.xlsx") -and $_.Name -notlike "test_*.mjs"
} | ForEach-Object { Copy-Item $_.FullName $out }

Write-Host "Copiando node.exe..."
Copy-Item (Get-Command node).Source (Join-Path $out "node.exe")

if (Test-Path (Join-Path $root "betako\exemplo_cpfs.xlsx")) {
  Copy-Item (Join-Path $root "betako\exemplo_cpfs.xlsx") (Join-Path $out "contas_exemplo.xlsx")
}
$csv = "C:\Users\kaiqu\Pictures\auge.csv"
if (Test-Path $csv) { Copy-Item $csv (Join-Path $out "contas.csv") }

Write-Host "Instalando dependencias..."
Push-Location $out
$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $out "browsers"
npm install --omit=dev --no-audit --no-fund
if (-not (Test-Path (Join-Path $out "browsers"))) {
  node (Join-Path $out "node_modules\playwright\cli.js") install chromium
}
Pop-Location

Write-Host "Compilando lancador..."
$csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$src = Join-Path $root "betako\Launcher.cs"
$exe = Join-Path $out "Betako.exe"
& $csc /nologo /target:winexe "/out:$exe" $src

Write-Host "Pronto: $out"
