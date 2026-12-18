# Instalacja KIP Bridge: irm https://github.com/stasiron/kip-bridge/releases/latest/download/install.ps1 | iex
# ASCII only, no BOM: GitHub serves release assets as octet-stream, so irm may decode them as Latin-1.
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$url = 'https://github.com/stasiron/kip-bridge/releases/latest/download/KIP-Bridge-Setup.exe'
$file = Join-Path $env:TEMP 'KIP-Bridge-Setup.exe'
Write-Host 'Pobieram instalator KIP Bridge...'
Invoke-WebRequest -Uri $url -OutFile $file -UseBasicParsing
Unblock-File -LiteralPath $file -ErrorAction SilentlyContinue
Write-Host 'Uruchamiam instalator. Dokoncz instalacje w jego oknie.'
Start-Process -FilePath $file
