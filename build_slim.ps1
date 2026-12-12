$ErrorActionPreference = "Stop"
$root = "C:\Users\kaiqu\orca\sure-bot"
$out  = Join-Path $root "betako-slim"

Remove-Item -Recurse -Force $out -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $out | Out-Null

Get-ChildItem (Join-Path $root "betako") -File | Where-Object {
  $_.Name -notin @("exemplo_cpfs.xlsx","Launcher.cs") -and $_.Name -notlike "test_*.mjs"
} | ForEach-Object { Copy-Item $_.FullName $out }

$csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
& $csc /nologo /target:winexe "/out:$(Join-Path $out 'Betako.exe')" (Join-Path $root "betako\Launcher.cs")

$csv = "C:\Users\kaiqu\Pictures\auge.csv"
$src200 = Join-Path $root "contas_200.xlsx"
if (Test-Path $src200) { Copy-Item $src200 (Join-Path $out "contas.xlsx") }
elseif (Test-Path $csv) { Copy-Item $csv (Join-Path $out "contas.csv") }

$zip = Join-Path $root "betako-slim.zip"
Remove-Item -Force $zip -ErrorAction SilentlyContinue
Compress-Archive -Path "$out\*" -DestinationPath $zip -CompressionLevel Optimal
"{0:N1} MB" -f ((Get-Item $zip).Length / 1MB)
