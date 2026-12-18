# Odinstalowanie KIP Bridge. Kopia tego pliku leży w folderze instalacji.
$ErrorActionPreference = 'Continue'
$dir = $PSScriptRoot
Set-Location $env:TEMP

Write-Host 'Zamykam KIP Bridge...'
Get-Process -Name 'KIP-Bridge', 'node' -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -and $_.Path.StartsWith($dir + '\', [StringComparison]::OrdinalIgnoreCase) } |
    Stop-Process -Force -ErrorAction SilentlyContinue

# Część systemowa (adresy, zapora, zadania) wymaga administratora.
$net = Join-Path $env:ProgramFiles 'KIP-Bridge-Net\kip-net.ps1'
if (-not (Test-Path -LiteralPath $net)) { $net = Join-Path $dir 'kip-net.ps1' }
if (Test-Path -LiteralPath $net) {
    Write-Host 'Usuwam ustawienia sieci i zapory (zgódź się na okno administratora)...'
    try {
        Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList @(
            '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$net`"", '-Action', 'Uninstall', '-AppDir', "`"$dir`"")
    } catch {
        Write-Host 'Pominięto usuwanie ustawień systemowych (brak zgody administratora).'
    }
}

Remove-Item -LiteralPath (Join-Path ([Environment]::GetFolderPath('Programs')) 'KIP Bridge.lnk') -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath (Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'KIP Bridge.lnk') -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\KIP-Bridge' -Recurse -Force -ErrorAction SilentlyContinue

# Ten skrypt leży w folderze instalacji, więc usuwamy go po zakończeniu.
Start-Process -FilePath 'cmd.exe' -WindowStyle Hidden -ArgumentList @('/c', "ping -n 3 127.0.0.1 >nul & rmdir /s /q `"$dir`"")
Write-Host 'Gotowe. KIP Bridge został usunięty.'
