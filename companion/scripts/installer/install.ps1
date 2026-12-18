# Instalacja KIP Bridge: irm https://github.com/stasiron/kip-bridge/releases/latest/download/install.ps1 | iex
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$url = 'https://github.com/stasiron/kip-bridge/releases/latest/download/KIP-Bridge-Setup.exe'
$file = Join-Path $env:TEMP 'KIP-Bridge-Setup.exe'
Write-Host 'Pobieram instalator KIP Bridge...'
Invoke-WebRequest -Uri $url -OutFile $file -UseBasicParsing
Write-Host 'Uruchamiam instalator...'
Start-Process -FilePath $file -Wait
Write-Host 'Gotowe.'
