<#
.SYNOPSIS
  KIP Bridge network helper: temporary extra IPv4 addresses (one per extra
  browser phone), firewall rule and the scheduled tasks that let the bridge
  ask for an address without a UAC prompt per player.

.DESCRIPTION
  Contract with the bridge (companion/bridge/src/playlink/slots.ts) and the
  installer (scripts/installer/setup.cs). Do not change these names:

    Script      C:\Program Files\KIP-Bridge-Net\kip-net.ps1   (admin-only folder)
    Tasks       \KIP-Bridge\AddSlot, \KIP-Bridge\RemoveSlots  (SYSTEM, no trigger,
                Authenticated Users may read + run, no arguments)
    Data        %ProgramData%\KIP-Bridge\
                  slot-request.json  {"consoleHost":"a.b.c.d"}  written by the bridge
                                     (users may read/write this one file in place,
                                     not create, rename or delete files)
                  slots.json         {"addresses":[{"ip","ifIndex","prefix"}],
                                      "lastError":string|null,"updatedAt":iso}
                  kip-net.log
    Limit       5 extra addresses (6 players)

  Addresses are added with -PolicyStore ActiveStore (gone after a reboot) and
  -SkipAsSource (Windows never picks them for its own outgoing traffic).

  The SYSTEM task only trusts one value from a user-writable place: the
  console address in slot-request.json. It must be a dotted RFC1918 IPv4
  literal; anything else is rejected. RemoveSlots only removes addresses that
  are listed in slots.json AND are ActiveStore, SkipAsSource, manual addresses.

.PARAMETER Action
  Install | Uninstall | AddSlot | RemoveSlots | Status | SelfTest

.PARAMETER AppDir
  Bridge install folder (holds node.exe). Used by Install for the firewall rule.

.PARAMETER User
  Optional DOMAIN\user that also gets write access to slot-request.json.

.PARAMETER DryRun
  AddSlot only: print the adapter and address that would be used, change nothing.

.PARAMETER ConsoleHost
  AddSlot -DryRun only: console address to plan for instead of reading
  slot-request.json. Ignored without -DryRun.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('Install', 'Uninstall', 'AddSlot', 'RemoveSlots', 'Status', 'SelfTest')]
    [string]$Action,
    [string]$AppDir,
    [string]$User,
    [switch]$DryRun,
    [string]$ConsoleHost
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

$script:MaxSlots = 5
$script:TaskFolder = 'KIP-Bridge'
$script:TaskAdd = 'AddSlot'
$script:TaskRemove = 'RemoveSlots'
$script:RuleName = 'KIP-Bridge'
$script:Full32 = [int64]4294967295

$programFiles = $env:ProgramW6432
if ([string]::IsNullOrEmpty($programFiles)) { $programFiles = $env:ProgramFiles }
$programData = $env:ProgramData
if ([string]::IsNullOrEmpty($programData)) { $programData = 'C:\ProgramData' }

$script:NetDir = Join-Path $programFiles 'KIP-Bridge-Net'
$script:InstalledScript = Join-Path $script:NetDir 'kip-net.ps1'
$script:DataDir = Join-Path $programData 'KIP-Bridge'
$script:RequestFile = Join-Path $script:DataDir 'slot-request.json'
$script:StateFile = Join-Path $script:DataDir 'slots.json'
$script:LogFile = Join-Path $script:DataDir 'kip-net.log'

# Well-known SIDs: locale independent (a Polish Windows calls Users "Użytkownicy").
$script:SidSystem = New-Object System.Security.Principal.SecurityIdentifier 'S-1-5-18'
$script:SidAdmins = New-Object System.Security.Principal.SecurityIdentifier 'S-1-5-32-544'
$script:SidUsers = New-Object System.Security.Principal.SecurityIdentifier 'S-1-5-32-545'

# Task folder: admins/SYSTEM full, Authenticated Users read.
# Task: admins/SYSTEM full, Authenticated Users read + execute (FRFX = 0x1200a9,
# what schtasks /Query and /Run need). Nobody else may change or create tasks.
$script:FolderSddl = 'D:(A;;FA;;;BA)(A;;FA;;;SY)(A;;FR;;;AU)'
$script:TaskSddl = 'D:(A;;FA;;;BA)(A;;FA;;;SY)(A;;FRFX;;;AU)'

$script:VirtualPattern = 'vEthernet|WSL|Hyper-V|VirtualBox|VMware|Tailscale|ZeroTier|Hamachi|Loopback|Bluetooth|docker|TAP-Windows|Wintun|WireGuard|OpenVPN|Npcap'
$script:Octet = '(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])'
$script:Ipv4Regex = '^' + $script:Octet + '(?:\.' + $script:Octet + '){3}\z'

# ---------------------------------------------------------------------------
# Pure helpers (covered by SelfTest, no system access)
# ---------------------------------------------------------------------------

function Test-KipIPv4String {
    param($Value)
    if (-not ($Value -is [string])) { return $false }
    if ($Value.Length -gt 15) { return $false }
    return [regex]::IsMatch($Value, $script:Ipv4Regex, [System.Text.RegularExpressions.RegexOptions]::CultureInvariant)
}

function ConvertTo-KipInt {
    param([string]$Ip)
    if (-not (Test-KipIPv4String $Ip)) { return $null }
    $value = [int64]0
    foreach ($part in $Ip.Split('.')) { $value = ($value * 256) + [int64]$part }
    return $value
}

function ConvertFrom-KipInt {
    param([int64]$Value)
    $a = [math]::Floor($Value / 16777216) % 256
    $b = [math]::Floor($Value / 65536) % 256
    $c = [math]::Floor($Value / 256) % 256
    $d = $Value % 256
    return ('{0}.{1}.{2}.{3}' -f $a, $b, $c, $d)
}

function Test-KipPrivateIPv4 {
    param($Value)
    # Check the type first: a [string] parameter would turn @('10.0.0.1') into '10.0.0.1'.
    if (-not (Test-KipIPv4String $Value)) { return $false }
    $n = ConvertTo-KipInt $Value
    if ($null -eq $n) { return $false }
    if ($n -ge (ConvertTo-KipInt '10.0.0.0') -and $n -le (ConvertTo-KipInt '10.255.255.255')) { return $true }
    if ($n -ge (ConvertTo-KipInt '172.16.0.0') -and $n -le (ConvertTo-KipInt '172.31.255.255')) { return $true }
    if ($n -ge (ConvertTo-KipInt '192.168.0.0') -and $n -le (ConvertTo-KipInt '192.168.255.255')) { return $true }
    return $false
}

function ConvertTo-KipMaskInt {
    param([int]$Prefix)
    if ($Prefix -lt 0 -or $Prefix -gt 32) { return $null }
    $hostBits = [int64][math]::Pow(2, 32 - $Prefix) - 1
    return ($script:Full32 -bxor $hostBits)
}

function ConvertTo-KipMask {
    param([int]$Prefix)
    $m = ConvertTo-KipMaskInt $Prefix
    if ($null -eq $m) { return $null }
    return ConvertFrom-KipInt $m
}

function ConvertTo-KipPrefixLength {
    param([string]$Mask)
    $m = ConvertTo-KipInt $Mask
    if ($null -eq $m) { return -1 }
    for ($p = 0; $p -le 32; $p++) {
        if ((ConvertTo-KipMaskInt $p) -eq $m) { return $p }
    }
    return -1
}

function Test-KipInSubnet {
    param([string]$Ip, [string]$SubnetIp, [int]$Prefix)
    $a = ConvertTo-KipInt $Ip
    $b = ConvertTo-KipInt $SubnetIp
    $m = ConvertTo-KipMaskInt $Prefix
    if ($null -eq $a -or $null -eq $b -or $null -eq $m) { return $false }
    return (($a -band $m) -eq ($b -band $m))
}

# Free-address candidates, from the top of the host range downwards: the last
# ~50 hosts (for /24: .250 .. .200), never the network or broadcast address,
# never anything in $Exclude.
function Get-KipCandidates {
    param([string]$SubnetIp, [int]$Prefix, [string[]]$Exclude = @(), [int]$Max = 51)
    $result = New-Object System.Collections.Generic.List[string]
    if ($Prefix -lt 8 -or $Prefix -gt 30) { return $result.ToArray() }
    $ip = ConvertTo-KipInt $SubnetIp
    if ($null -eq $ip) { return $result.ToArray() }
    $mask = ConvertTo-KipMaskInt $Prefix
    $network = $ip -band $mask
    $broadcast = $network + ([int64][math]::Pow(2, 32 - $Prefix) - 1)
    $firstHost = $network + 1
    $lastHost = $broadcast - 1
    $hosts = $lastHost - $firstHost + 1
    # Big subnets: leave the very top (.251-.254) to routers and access points.
    $top = $lastHost
    if ($hosts -ge 64) { $top = $lastHost - 4 }
    $skip = @{}
    foreach ($e in $Exclude) { if ($e) { $skip[$e] = $true } }
    $n = $top
    while ($n -ge $firstHost -and ($top - $n) -lt $Max) {
        $s = ConvertFrom-KipInt $n
        if (-not $skip.ContainsKey($s)) { $result.Add($s) }
        $n--
    }
    return $result.ToArray()
}

# Returns the validated console address from slot-request.json text, or $null.
function Read-KipSlotRequest {
    param($Text)
    if (-not ($Text -is [string])) { return $null }
    if ($Text.Length -eq 0 -or $Text.Length -gt 4096) { return $null }
    $Text = $Text.TrimStart([char]0xFEFF)
    try { $obj = ConvertFrom-Json -InputObject $Text } catch { return $null }
    if ($null -eq $obj -or -not ($obj -is [System.Management.Automation.PSCustomObject])) { return $null }
    $prop = $obj.PSObject.Properties['consoleHost']
    if ($null -eq $prop) { return $null }
    $value = $prop.Value
    if (-not (Test-KipPrivateIPv4 $value)) { return $null }
    return [string]$value
}

function Test-KipVirtualName {
    param([string]$Name)
    if ([string]::IsNullOrEmpty($Name)) { return $false }
    return [regex]::IsMatch($Name, $script:VirtualPattern, [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
}

function Test-KipSlotEntry {
    param($Entry)
    if ($null -eq $Entry) { return $false }
    $names = @($Entry.PSObject.Properties | ForEach-Object { $_.Name })
    if ($names -notcontains 'ip' -or $names -notcontains 'ifIndex' -or $names -notcontains 'prefix') { return $false }
    if (-not (Test-KipPrivateIPv4 $Entry.ip)) { return $false }
    $idx = $Entry.ifIndex -as [int]
    $prefix = $Entry.prefix -as [int]
    if ($null -eq $idx -or $idx -lt 1 -or $idx -gt 1000000) { return $false }
    if ($null -eq $prefix -or $prefix -lt 8 -or $prefix -gt 30) { return $false }
    return $true
}

function New-KipState {
    return [pscustomobject]@{ addresses = @(); lastError = $null; updatedAt = $null }
}

function ConvertFrom-KipStateJson {
    param($Text)
    $state = New-KipState
    if (-not ($Text -is [string]) -or $Text.Length -eq 0 -or $Text.Length -gt 65536) { return $state }
    try { $obj = ConvertFrom-Json -InputObject ($Text.TrimStart([char]0xFEFF)) } catch { return $state }
    if ($null -eq $obj) { return $state }
    $list = New-Object System.Collections.Generic.List[object]
    $addrProp = $obj.PSObject.Properties['addresses']
    if ($null -ne $addrProp -and $null -ne $addrProp.Value) {
        foreach ($e in @($addrProp.Value)) {
            if (Test-KipSlotEntry $e) {
                $list.Add([pscustomobject]@{ ip = [string]$e.ip; ifIndex = [int]$e.ifIndex; prefix = [int]$e.prefix })
            }
        }
    }
    $state.addresses = $list.ToArray()
    $errProp = $obj.PSObject.Properties['lastError']
    if ($null -ne $errProp -and $errProp.Value -is [string]) { $state.lastError = $errProp.Value }
    return $state
}

function ConvertTo-KipStateJson {
    param($State)
    $addresses = @()
    foreach ($e in @($State.addresses)) {
        $addresses += , ([ordered]@{ ip = [string]$e.ip; ifIndex = [int]$e.ifIndex; prefix = [int]$e.prefix })
    }
    $out = [ordered]@{
        addresses = $addresses
        lastError = $State.lastError
        updatedAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [System.Globalization.CultureInfo]::InvariantCulture)
    }
    return (ConvertTo-Json -InputObject $out -Depth 5 -Compress)
}

# ---------------------------------------------------------------------------
# System helpers
# ---------------------------------------------------------------------------

function Test-KipElevated {
    $id = [System.Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object System.Security.Principal.WindowsPrincipal $id
    return $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Assert-KipElevated {
    if (-not (Test-KipElevated)) {
        throw "Action '$Action' needs administrator rights. Run it from an elevated PowerShell (or let KIP-Bridge-Setup.exe do it)."
    }
}

function Test-KipReparsePoint {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return $false }
    $item = Get-Item -LiteralPath $Path -Force
    return (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)
}

# Deletes a folder tree without ever following a junction or symlink: links
# are removed as links, so a planted link cannot point the delete elsewhere.
function Remove-KipTree {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return }
    $item = Get-Item -LiteralPath $Path -Force
    if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0 -or -not $item.PSIsContainer) {
        if ($item.PSIsContainer) { [System.IO.Directory]::Delete($item.FullName, $false) }
        else { $item.Attributes = 'Normal'; [System.IO.File]::Delete($item.FullName) }
        return
    }
    foreach ($child in $item.GetFileSystemInfos()) { Remove-KipTree $child.FullName }
    $item.Attributes = 'Directory'
    [System.IO.Directory]::Delete($item.FullName, $false)
}

function Assert-KipDataDir {
    if (-not (Test-Path -LiteralPath $script:DataDir -PathType Container)) {
        throw "KIP Bridge network helper is not installed ($($script:DataDir) is missing). Run KIP-Bridge-Setup.exe."
    }
    if (Test-KipReparsePoint $script:DataDir) { throw "$($script:DataDir) is a link; refusing to use it." }
}

function Write-KipLog {
    param([string]$Message)
    $line = '{0} [{1}] {2}' -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss', [System.Globalization.CultureInfo]::InvariantCulture), $Action, $Message
    Write-Verbose $line
    if ($DryRun -or $Action -eq 'SelfTest' -or $Action -eq 'Status') { return }
    try {
        if (-not (Test-Path -LiteralPath $script:DataDir -PathType Container)) { return }
        if (Test-KipReparsePoint $script:DataDir) { return }
        if ((Test-Path -LiteralPath $script:LogFile) -and (Get-Item -LiteralPath $script:LogFile).Length -gt 524288) {
            $old = $script:LogFile + '.old'
            if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Force }
            Move-Item -LiteralPath $script:LogFile -Destination $old -Force
        }
        [System.IO.File]::AppendAllText($script:LogFile, $line + "`r`n", (New-Object System.Text.UTF8Encoding $false))
    } catch {
        Write-Verbose "log write failed: $($_.Exception.Message)"
    }
}

function Read-KipState {
    if (-not (Test-Path -LiteralPath $script:StateFile -PathType Leaf)) { return New-KipState }
    try {
        return ConvertFrom-KipStateJson ([System.IO.File]::ReadAllText($script:StateFile))
    } catch {
        return New-KipState
    }
}

function Save-KipState {
    param($State)
    Assert-KipDataDir
    $json = ConvertTo-KipStateJson $State
    $tmp = $script:StateFile + '.tmp'
    [System.IO.File]::WriteAllText($tmp, $json, (New-Object System.Text.UTF8Encoding $false))
    if (Test-Path -LiteralPath $script:StateFile) {
        # PowerShell turns $null into "" for a .NET string argument, and File.Replace rejects ""
        # as the backup path ("path format is not supported"). [NullString]::Value passes a real null.
        [System.IO.File]::Replace($tmp, $script:StateFile, [NullString]::Value)
    } else {
        [System.IO.File]::Move($tmp, $script:StateFile)
    }
}

function Get-KipLiveAddress {
    param([string]$Ip, [int]$IfIndex)
    return Get-NetIPAddress -IPAddress $Ip -InterfaceIndex $IfIndex -AddressFamily IPv4 -PolicyStore ActiveStore -ErrorAction SilentlyContinue
}

# An address is ours only if it is a manual, SkipAsSource, ActiveStore-only
# address. Anything persistent was configured by a person, not by us.
function Test-KipOwnedAddress {
    param([string]$Ip, [int]$IfIndex)
    $live = Get-KipLiveAddress $Ip $IfIndex
    if ($null -eq $live) { return $false }
    if (-not $live.SkipAsSource) { return $false }
    if ("$($live.PrefixOrigin)" -ne 'Manual') { return $false }
    $persistent = Get-NetIPAddress -IPAddress $Ip -AddressFamily IPv4 -PolicyStore PersistentStore -ErrorAction SilentlyContinue
    if ($null -ne $persistent) { return $false }
    return $true
}

function Get-KipPhysicalAdapters {
    $adapters = Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Where-Object {
        "$($_.Status)" -eq 'Up' -and
        -not (Test-KipVirtualName $_.Name) -and
        -not (Test-KipVirtualName $_.InterfaceDescription)
    }
    return @($adapters)
}

function Get-KipPrimaryIPv4 {
    param([int]$IfIndex)
    $ips = Get-NetIPAddress -InterfaceIndex $IfIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object {
        -not $_.SkipAsSource -and
        $_.IPAddress -notlike '169.254.*' -and
        $_.PrefixLength -ge 8 -and $_.PrefixLength -le 30
    }
    return @($ips)
}

function Select-KipAdapter {
    param([string]$Target)
    $adapters = @(Get-KipPhysicalAdapters)
    if ($adapters.Count -eq 0) { throw 'No connected physical network adapter found.' }
    foreach ($a in $adapters) {
        foreach ($ip in @(Get-KipPrimaryIPv4 $a.ifIndex)) {
            if (Test-KipInSubnet $Target $ip.IPAddress ([int]$ip.PrefixLength)) {
                return [pscustomobject]@{ Name = $a.Name; IfIndex = [int]$a.ifIndex; IPAddress = $ip.IPAddress; PrefixLength = [int]$ip.PrefixLength; Reason = 'console-subnet' }
            }
        }
    }
    # Fallback: the physical adapter that carries the default route.
    $byIndex = @{}
    foreach ($a in $adapters) { $byIndex[[int]$a.ifIndex] = $a }
    $routes = @(Get-NetRoute -DestinationPrefix '0.0.0.0/0' -AddressFamily IPv4 -ErrorAction SilentlyContinue | Sort-Object -Property RouteMetric)
    foreach ($r in $routes) {
        $idx = [int]$r.ifIndex
        if (-not $byIndex.ContainsKey($idx)) { continue }
        $ips = @(Get-KipPrimaryIPv4 $idx)
        if ($ips.Count -gt 0) {
            return [pscustomobject]@{ Name = $byIndex[$idx].Name; IfIndex = $idx; IPAddress = $ips[0].IPAddress; PrefixLength = [int]$ips[0].PrefixLength; Reason = 'default-route' }
        }
    }
    throw "No physical adapter has an IPv4 address in the console's network ($Target)."
}

function Get-KipBusyAddresses {
    param([int]$IfIndex)
    $busy = New-Object System.Collections.Generic.List[string]
    foreach ($ip in @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue)) { $busy.Add([string]$ip.IPAddress) }
    foreach ($r in @(Get-NetRoute -AddressFamily IPv4 -ErrorAction SilentlyContinue)) {
        if ($r.NextHop -and $r.NextHop -ne '0.0.0.0') { $busy.Add([string]$r.NextHop) }
    }
    foreach ($n in @(Get-NetNeighbor -AddressFamily IPv4 -InterfaceIndex $IfIndex -ErrorAction SilentlyContinue)) {
        if ("$($n.State)" -in @('Reachable', 'Stale', 'Permanent', 'Delay', 'Probe')) { $busy.Add([string]$n.IPAddress) }
    }
    return $busy.ToArray()
}

function Test-KipAddressInUse {
    param([string]$Ip, [int]$IfIndex)
    try {
        $ping = New-Object System.Net.NetworkInformation.Ping
        try {
            $reply = $ping.Send($Ip, 250)
            if ("$($reply.Status)" -eq 'Success') { return $true }
        } finally { $ping.Dispose() }
    } catch {
        # Ping itself failed (no route etc.); fall through to the ARP check.
    }
    # A host that drops ICMP still answers ARP for the ping above.
    $n = Get-NetNeighbor -IPAddress $Ip -InterfaceIndex $IfIndex -ErrorAction SilentlyContinue
    if ($null -ne $n -and "$($n.State)" -in @('Reachable', 'Stale', 'Permanent', 'Delay', 'Probe')) { return $true }
    return $false
}

function Get-KipConsoleHost {
    if ($DryRun -and $ConsoleHost) {
        if (-not (Test-KipPrivateIPv4 $ConsoleHost)) { throw 'ConsoleHost must be a private (RFC1918) IPv4 address.' }
        return $ConsoleHost
    }
    if (-not (Test-Path -LiteralPath $script:RequestFile -PathType Leaf)) { throw 'slot-request.json is missing.' }
    $info = Get-Item -LiteralPath $script:RequestFile -Force
    if ($info.Length -gt 4096) { throw 'slot-request.json is too large.' }
    $value = Read-KipSlotRequest ([System.IO.File]::ReadAllText($script:RequestFile))
    if ($null -eq $value) { throw 'slot-request.json does not hold a private IPv4 consoleHost.' }
    return $value
}

function Update-KipStateLive {
    param($State)
    $kept = @()
    foreach ($e in @($State.addresses)) {
        if ($null -ne (Get-KipLiveAddress $e.ip $e.ifIndex)) { $kept += , $e }
    }
    $State.addresses = $kept
}

function Invoke-KipWithLock {
    param([scriptblock]$Body)
    $mutex = New-Object System.Threading.Mutex($false, 'Global\KIP-Bridge-Net')
    $owned = $false
    try {
        try { $owned = $mutex.WaitOne(60000) } catch [System.Threading.AbandonedMutexException] { $owned = $true }
        if (-not $owned) { throw 'Another kip-net.ps1 run is still busy.' }
        & $Body
    } finally {
        if ($owned) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}

# ---------------------------------------------------------------------------
# Actions
# ---------------------------------------------------------------------------

function Invoke-KipAddSlot {
    $target = Get-KipConsoleHost
    $choice = Select-KipAdapter $target
    $busy = @(Get-KipBusyAddresses $choice.IfIndex) + @($target)
    $candidates = @(Get-KipCandidates -SubnetIp $choice.IPAddress -Prefix $choice.PrefixLength -Exclude $busy)

    if ($DryRun) {
        $picked = $null
        foreach ($c in $candidates) {
            if (-not (Test-KipAddressInUse $c $choice.IfIndex)) { $picked = $c; break }
        }
        [ordered]@{
            dryRun       = $true
            consoleHost  = $target
            adapter      = $choice.Name
            ifIndex      = $choice.IfIndex
            adapterIp    = $choice.IPAddress
            prefix       = $choice.PrefixLength
            reason       = $choice.Reason
            address      = $picked
            candidates   = $candidates.Count
        } | ConvertTo-Json -Depth 3
        return
    }

    Assert-KipDataDir
    $state = Read-KipState
    Update-KipStateLive $state
    # Forget the previous run's error so the bridge never reports a stale one.
    $state.lastError = $null
    Save-KipState $state
    if (@($state.addresses).Count -ge $script:MaxSlots) {
        throw "All $($script:MaxSlots) extra addresses are in use (6 players at most)."
    }
    Write-KipLog "console $target via '$($choice.Name)' (ifIndex $($choice.IfIndex), $($choice.IPAddress)/$($choice.PrefixLength), $($choice.Reason))"

    $ipif = Get-NetIPInterface -InterfaceIndex $choice.IfIndex -AddressFamily IPv4 -ErrorAction Stop
    $wasDhcp = ("$($ipif.Dhcp)" -eq 'Enabled')
    if ($wasDhcp) {
        $netsh = Join-Path $env:SystemRoot 'System32\netsh.exe'
        $out = & $netsh interface ipv4 set interface ([string]$choice.IfIndex) 'dhcpstaticipcoexistence=enabled' 2>&1
        if ($LASTEXITCODE -ne 0) {
            throw "Windows refused to keep DHCP next to an extra address (netsh dhcpstaticipcoexistence: $($out -join ' ')). Windows 10 2004 or newer is needed."
        }
    }

    $added = $null
    $attempts = 0
    foreach ($c in $candidates) {
        if ($attempts -ge 3) { break }
        if (Test-KipAddressInUse $c $choice.IfIndex) { continue }
        $attempts++
        New-NetIPAddress -InterfaceIndex $choice.IfIndex -IPAddress $c -PrefixLength $choice.PrefixLength -AddressFamily IPv4 -Type Unicast -SkipAsSource $true -PolicyStore ActiveStore -ErrorAction Stop | Out-Null
        # Record it at once so a crash below still gets cleaned up by RemoveSlots.
        $state.addresses = @($state.addresses) + , ([pscustomobject]@{ ip = $c; ifIndex = $choice.IfIndex; prefix = $choice.PrefixLength })
        Save-KipState $state
        Write-KipLog "added $c/$($choice.PrefixLength)"

        if ($wasDhcp) {
            $now = Get-NetIPInterface -InterfaceIndex $choice.IfIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue
            if ($null -ne $now -and "$($now.Dhcp)" -ne 'Enabled') {
                Remove-NetIPAddress -IPAddress $c -InterfaceIndex $choice.IfIndex -PolicyStore ActiveStore -Confirm:$false -ErrorAction SilentlyContinue
                Set-NetIPInterface -InterfaceIndex $choice.IfIndex -AddressFamily IPv4 -Dhcp Enabled -ErrorAction SilentlyContinue
                $state.addresses = @($state.addresses | Where-Object { $_.ip -ne $c })
                Save-KipState $state
                throw 'Adding the address switched the adapter off DHCP; it was removed again and DHCP restored.'
            }
        }

        $deadline = (Get-Date).AddSeconds(10)
        $addrState = ''
        while ((Get-Date) -lt $deadline) {
            $live = Get-KipLiveAddress $c $choice.IfIndex
            $addrState = if ($null -ne $live) { "$($live.AddressState)" } else { 'Missing' }
            if ($addrState -eq 'Preferred' -or $addrState -eq 'Duplicate' -or $addrState -eq 'Missing') { break }
            Start-Sleep -Milliseconds 250
        }
        if ($addrState -eq 'Preferred') { $added = $c; break }
        if ($addrState -eq 'Tentative') {
            Write-KipLog "$c still tentative after 10 s; leaving it for the bridge to retry"
            $added = $c
            break
        }
        Write-KipLog "$c ended as $addrState; trying another address"
        Remove-NetIPAddress -IPAddress $c -InterfaceIndex $choice.IfIndex -PolicyStore ActiveStore -Confirm:$false -ErrorAction SilentlyContinue
        $state.addresses = @($state.addresses | Where-Object { $_.ip -ne $c })
        Save-KipState $state
    }
    if ($null -eq $added) {
        throw "No free address found in $($choice.IPAddress)/$($choice.PrefixLength)."
    }
    $state.lastError = $null
    Save-KipState $state
    Write-Output $added
}

function Invoke-KipRemoveSlots {
    if (-not (Test-Path -LiteralPath $script:DataDir -PathType Container)) { return }
    Assert-KipDataDir
    $state = Read-KipState
    foreach ($e in @($state.addresses)) {
        try {
            if (Test-KipOwnedAddress $e.ip $e.ifIndex) {
                Remove-NetIPAddress -IPAddress $e.ip -InterfaceIndex $e.ifIndex -PolicyStore ActiveStore -Confirm:$false -ErrorAction Stop
                Write-KipLog "removed $($e.ip)"
            } else {
                Write-KipLog "skipped $($e.ip): not present or not a temporary KIP address"
            }
        } catch {
            Write-KipLog "remove $($e.ip) failed: $($_.Exception.Message)"
        }
    }
    $state.addresses = @()
    $state.lastError = $null
    Save-KipState $state
}

function Get-KipScheduler {
    $svc = New-Object -ComObject 'Schedule.Service'
    $svc.Connect()
    return $svc
}

function Get-KipTaskFolder {
    param($Service, [switch]$Create)
    $root = $Service.GetFolder('\')
    try { return $root.GetFolder($script:TaskFolder) } catch {
        if (-not $Create) { return $null }
        return $root.CreateFolder($script:TaskFolder, $script:FolderSddl)
    }
}

function Register-KipTask {
    param($Service, $Folder, [string]$Name, [string]$TaskAction)
    $def = $Service.NewTask(0)
    $def.RegistrationInfo.Description = "KIP Bridge: $TaskAction temporary IPv4 addresses for extra phones. Takes no input except the validated console address in $($script:RequestFile)."
    $def.RegistrationInfo.Author = 'KIP Bridge'
    $def.Principal.LogonType = 5      # TASK_LOGON_SERVICE_ACCOUNT
    $def.Principal.RunLevel = 1       # TASK_RUNLEVEL_HIGHEST
    $def.Settings.Enabled = $true
    $def.Settings.AllowDemandStart = $true
    $def.Settings.StartWhenAvailable = $false
    $def.Settings.DisallowStartIfOnBatteries = $false
    $def.Settings.StopIfGoingOnBatteries = $false
    $def.Settings.ExecutionTimeLimit = 'PT2M'
    $def.Settings.MultipleInstances = 1   # TASK_INSTANCES_QUEUE
    $def.Settings.Priority = 4
    $exec = $def.Actions.Create(0)        # TASK_ACTION_EXEC
    $exec.Path = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $exec.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $script:InstalledScript + '" -Action ' + $TaskAction
    # 6 = TASK_CREATE_OR_UPDATE, 5 = TASK_LOGON_SERVICE_ACCOUNT
    $Folder.RegisterTaskDefinition($Name, $def, 6, 'SYSTEM', $null, 5, $script:TaskSddl) | Out-Null
}

function Remove-KipTasks {
    $svc = Get-KipScheduler
    $folder = Get-KipTaskFolder $svc
    if ($null -eq $folder) { return }
    foreach ($name in @($script:TaskAdd, $script:TaskRemove)) {
        try { $folder.DeleteTask($name, 0) } catch { }
    }
    try { $svc.GetFolder('\').DeleteFolder($script:TaskFolder, 0) } catch { }
}

function Test-KipTaskExists {
    param([string]$Name)
    try {
        $svc = Get-KipScheduler
        $folder = Get-KipTaskFolder $svc
        if ($null -eq $folder) { return $false }
        $null = $folder.GetTask($Name)
        return $true
    } catch { return $false }
}

function Resolve-KipAppDir {
    if ([string]::IsNullOrWhiteSpace($AppDir)) { throw 'Install needs -AppDir <bridge folder>.' }
    if ($AppDir.IndexOfAny([System.IO.Path]::GetInvalidPathChars()) -ge 0 -or $AppDir -match '[*?"]') { throw 'AppDir contains invalid characters.' }
    if (-not [System.IO.Path]::IsPathRooted($AppDir)) { throw 'AppDir must be an absolute path.' }
    return [System.IO.Path]::GetFullPath($AppDir).TrimEnd('\')
}

function Resolve-KipUserSid {
    if ([string]::IsNullOrWhiteSpace($User)) { return $null }
    try {
        $account = New-Object System.Security.Principal.NTAccount $User
        return $account.Translate([System.Security.Principal.SecurityIdentifier])
    } catch {
        throw "Unknown user account '$User'."
    }
}

function Install-KipDataDir {
    param($UserSid)
    # Start clean: a pre-existing folder may be owned by (and so re-ACLable by)
    # an ordinary user.
    Remove-KipTree $script:DataDir
    # No -Force: if someone re-creates the folder in between, fail instead of
    # adopting a folder an ordinary user owns.
    try { $dir = New-Item -ItemType Directory -Path $script:DataDir -ErrorAction Stop }
    catch { throw "Could not create a clean $($script:DataDir): $($_.Exception.Message)" }
    $inherit = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
    $none = [System.Security.AccessControl.PropagationFlags]::None
    $allow = [System.Security.AccessControl.AccessControlType]::Allow
    $acl = New-Object System.Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true, $false)
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($script:SidSystem, 'FullControl', $inherit, $none, $allow)))
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($script:SidAdmins, 'FullControl', $inherit, $none, $allow)))
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($script:SidUsers, 'ReadAndExecute', $inherit, $none, $allow)))
    $dir.SetAccessControl($acl)

    [System.IO.File]::WriteAllText($script:RequestFile, '{}', (New-Object System.Text.UTF8Encoding $false))
    $fileAcl = (Get-Item -LiteralPath $script:RequestFile).GetAccessControl('Access')
    $rw = [System.Security.AccessControl.FileSystemRights]'Read, Write'
    $fileAcl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($script:SidUsers, $rw, $allow)))
    if ($null -ne $UserSid) {
        $fileAcl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($UserSid, $rw, $allow)))
    }
    (Get-Item -LiteralPath $script:RequestFile).SetAccessControl($fileAcl)

    Save-KipState (New-KipState)
}

function Install-KipFirewall {
    param([string]$Dir)
    $node = Join-Path $Dir 'node.exe'
    if (-not (Test-Path -LiteralPath $node -PathType Leaf)) {
        Write-Warning "node.exe not found in $Dir; the firewall rule is created anyway."
    }
    # Rules Windows created when someone pressed Cancel on the firewall prompt.
    $blocked = @(Get-NetFirewallApplicationFilter -Program $node -ErrorAction SilentlyContinue |
        Get-NetFirewallRule -ErrorAction SilentlyContinue |
        Where-Object { "$($_.Action)" -eq 'Block' -and "$($_.Direction)" -eq 'Inbound' })
    foreach ($r in $blocked) {
        Remove-NetFirewallRule -Name $r.Name -ErrorAction SilentlyContinue
        Write-KipLog "removed blocking firewall rule '$($r.DisplayName)'"
    }
    Get-NetFirewallRule -DisplayName $script:RuleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
    New-NetFirewallRule -Name $script:RuleName -DisplayName $script:RuleName -Description 'KIP Bridge: phones (TCP 8787) and the PlayStation (UDP 9060, discovery replies).' `
        -Direction Inbound -Action Allow -Program $node -Profile Any -Enabled True | Out-Null
}

function Invoke-KipInstall {
    Assert-KipElevated
    $dir = Resolve-KipAppDir
    $userSid = Resolve-KipUserSid

    # Clean up addresses from an earlier install before the state file is reset.
    if (Test-Path -LiteralPath $script:StateFile) { try { Invoke-KipRemoveSlots } catch { } }

    if (-not (Test-Path -LiteralPath $script:NetDir)) { New-Item -ItemType Directory -Path $script:NetDir -Force | Out-Null }
    $self = [System.IO.Path]::GetFullPath($PSCommandPath)
    if ($self -ine [System.IO.Path]::GetFullPath($script:InstalledScript)) {
        Copy-Item -LiteralPath $self -Destination $script:InstalledScript -Force
    }

    Install-KipDataDir $userSid

    $svc = Get-KipScheduler
    $folder = Get-KipTaskFolder $svc -Create
    $folder.SetSecurityDescriptor($script:FolderSddl, 0)
    Register-KipTask $svc $folder $script:TaskAdd 'AddSlot'
    Register-KipTask $svc $folder $script:TaskRemove 'RemoveSlots'

    Install-KipFirewall $dir
    Write-KipLog "installed for $dir"
    Write-Output "KIP Bridge network helper installed ($dir)."
}

function Invoke-KipUninstall {
    Assert-KipElevated
    try { Invoke-KipRemoveSlots } catch { Write-Warning "RemoveSlots: $($_.Exception.Message)" }
    Remove-KipTasks
    Get-NetFirewallRule -DisplayName $script:RuleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
    Remove-KipTree $script:DataDir
    Remove-KipTree $script:NetDir
    Write-Output 'KIP Bridge network helper removed.'
}

function Invoke-KipStatus {
    $slots = $null
    if (Test-Path -LiteralPath $script:StateFile -PathType Leaf) {
        try { $slots = ConvertFrom-KipStateJson ([System.IO.File]::ReadAllText($script:StateFile)) } catch { }
    }
    $rule = $false
    try { $rule = $null -ne (Get-NetFirewallRule -DisplayName $script:RuleName -ErrorAction SilentlyContinue) } catch { }
    [ordered]@{
        elevated     = (Test-KipElevated)
        script       = $script:InstalledScript
        installed    = (Test-Path -LiteralPath $script:InstalledScript -PathType Leaf)
        tasks        = [ordered]@{ AddSlot = (Test-KipTaskExists $script:TaskAdd); RemoveSlots = (Test-KipTaskExists $script:TaskRemove) }
        firewallRule = $rule
        dataDir      = $script:DataDir
        dataDirExists = (Test-Path -LiteralPath $script:DataDir -PathType Container)
        slots        = $slots
    } | ConvertTo-Json -Depth 5
}

function Invoke-KipSelfTest {
    $script:pass = 0
    $script:fail = 0
    function Check([string]$Name, $Actual, $Expected) {
        $ok = $false
        if ($Expected -is [array]) {
            $ok = (@($Actual).Count -eq $Expected.Count)
            if ($ok) { for ($i = 0; $i -lt $Expected.Count; $i++) { if ("$(@($Actual)[$i])" -ne "$($Expected[$i])") { $ok = $false } } }
        } else {
            $ok = ("$Actual" -ceq "$Expected")
        }
        if ($ok) { $script:pass++; Write-Output "PASS  $Name" }
        else { $script:fail++; Write-Output "FAIL  $Name  (got '$(@($Actual) -join ',')', want '$(@($Expected) -join ',')')" }
    }

    # IPv4 parsing
    Check 'ipv4 valid' (Test-KipIPv4String '192.168.1.10') $true
    Check 'ipv4 leading zero' (Test-KipIPv4String '192.168.001.10') $false
    Check 'ipv4 octet > 255' (Test-KipIPv4String '256.1.1.1') $false
    Check 'ipv4 trailing newline' (Test-KipIPv4String "192.168.1.10`n") $false
    Check 'ipv4 trailing space' (Test-KipIPv4String '10.0.0.1 ') $false
    Check 'ipv4 unicode digits' (Test-KipIPv4String ('19' + [char]0x0662 + '.168.1.1')) $false
    Check 'ipv4 three parts' (Test-KipIPv4String '10.0.1') $false
    Check 'ipv4 not a string' (Test-KipIPv4String 12345) $false
    Check 'ipv4 null' (Test-KipIPv4String $null) $false
    Check 'int roundtrip' (ConvertFrom-KipInt (ConvertTo-KipInt '172.31.254.7')) '172.31.254.7'
    Check 'int max' (ConvertTo-KipInt '255.255.255.255') '4294967295'

    # RFC1918
    Check 'private 10/8' (Test-KipPrivateIPv4 '10.20.30.40') $true
    Check 'private 172.16/12 low' (Test-KipPrivateIPv4 '172.16.0.1') $true
    Check 'private 172.16/12 high' (Test-KipPrivateIPv4 '172.31.255.1') $true
    Check 'public 172.15' (Test-KipPrivateIPv4 '172.15.0.1') $false
    Check 'public 172.32' (Test-KipPrivateIPv4 '172.32.0.1') $false
    Check 'private 192.168/16' (Test-KipPrivateIPv4 '192.168.0.50') $true
    Check 'public 8.8.8.8' (Test-KipPrivateIPv4 '8.8.8.8') $false
    Check 'public 192.169' (Test-KipPrivateIPv4 '192.169.0.1') $false
    Check 'loopback' (Test-KipPrivateIPv4 '127.0.0.1') $false
    Check 'link-local' (Test-KipPrivateIPv4 '169.254.1.1') $false
    Check 'cgnat' (Test-KipPrivateIPv4 '100.64.0.1') $false

    # Masks
    Check 'mask /24' (ConvertTo-KipMask 24) '255.255.255.0'
    Check 'mask /20' (ConvertTo-KipMask 20) '255.255.240.0'
    Check 'mask /0' (ConvertTo-KipMask 0) '0.0.0.0'
    Check 'mask /32' (ConvertTo-KipMask 32) '255.255.255.255'
    Check 'prefix 255.255.255.0' (ConvertTo-KipPrefixLength '255.255.255.0') 24
    Check 'prefix 255.255.252.0' (ConvertTo-KipPrefixLength '255.255.252.0') 22
    Check 'prefix non-contiguous' (ConvertTo-KipPrefixLength '255.0.255.0') -1
    Check 'prefix garbage' (ConvertTo-KipPrefixLength 'abc') -1

    # Subnets
    Check 'subnet same /24' (Test-KipInSubnet '192.168.1.200' '192.168.1.17' 24) $true
    Check 'subnet other /24' (Test-KipInSubnet '192.168.2.1' '192.168.1.17' 24) $false
    Check 'subnet same /16' (Test-KipInSubnet '10.1.200.3' '10.1.0.9' 16) $true
    Check 'subnet edge /25' (Test-KipInSubnet '192.168.1.128' '192.168.1.5' 25) $false
    Check 'subnet bad ip' (Test-KipInSubnet '1.2.3.4; rm' '1.2.3.0' 24) $false

    # Candidates
    $c24 = @(Get-KipCandidates -SubnetIp '192.168.1.17' -Prefix 24)
    Check 'cand /24 count' $c24.Count 51
    Check 'cand is a flat string list' ($c24[0] -is [string]) $true
    Check 'cand /24 first' $c24[0] '192.168.1.250'
    Check 'cand /24 last' $c24[$c24.Count - 1] '192.168.1.200'
    $cx = @(Get-KipCandidates -SubnetIp '192.168.1.17' -Prefix 24 -Exclude @('192.168.1.250', '192.168.1.248'))
    Check 'cand exclude' @($cx[0], $cx[1]) @('192.168.1.249', '192.168.1.247')
    $c28 = @(Get-KipCandidates -SubnetIp '10.0.0.37' -Prefix 28)
    Check 'cand /28 range' @($c28[0], $c28[$c28.Count - 1], $c28.Count) @('10.0.0.46', '10.0.0.33', 14)
    $c16 = @(Get-KipCandidates -SubnetIp '172.20.5.5' -Prefix 16)
    Check 'cand /16 top' @($c16[0], $c16.Count) @('172.20.255.250', 51)
    Check 'cand /31 none' @(Get-KipCandidates -SubnetIp '10.0.0.0' -Prefix 31).Count 0
    Check 'cand bad ip none' @(Get-KipCandidates -SubnetIp 'x' -Prefix 24).Count 0
    $noEdge = $true
    foreach ($c in @(Get-KipCandidates -SubnetIp '192.168.7.1' -Prefix 26 -Max 100)) { if ($c -eq '192.168.7.0' -or $c -eq '192.168.7.63') { $noEdge = $false } }
    Check 'cand skips network/broadcast' $noEdge $true

    # slot-request.json validation
    Check 'request ok' (Read-KipSlotRequest '{"consoleHost":"192.168.1.20"}') '192.168.1.20'
    Check 'request ok with BOM' (Read-KipSlotRequest ([string][char]0xFEFF + '{"consoleHost":"10.0.0.5"}')) '10.0.0.5'
    Check 'request injection ;' ($null -eq (Read-KipSlotRequest '{"consoleHost":"1.2.3.4; rm"}')) $true
    Check 'request injection private ;' ($null -eq (Read-KipSlotRequest '{"consoleHost":"192.168.1.20; calc"}')) $true
    Check 'request injection $()' ($null -eq (Read-KipSlotRequest '{"consoleHost":"$(calc)"}')) $true
    Check 'request newline' ($null -eq (Read-KipSlotRequest '{"consoleHost":"192.168.1.20\n"}')) $true
    Check 'request public' ($null -eq (Read-KipSlotRequest '{"consoleHost":"8.8.8.8"}')) $true
    Check 'request array' ($null -eq (Read-KipSlotRequest '{"consoleHost":["192.168.1.20"]}')) $true
    Check 'request number' ($null -eq (Read-KipSlotRequest '{"consoleHost":3232235796}')) $true
    Check 'request missing' ($null -eq (Read-KipSlotRequest '{"host":"192.168.1.20"}')) $true
    Check 'request empty object' ($null -eq (Read-KipSlotRequest '{}')) $true
    Check 'request garbage' ($null -eq (Read-KipSlotRequest 'not json')) $true
    Check 'request top-level string' ($null -eq (Read-KipSlotRequest '"192.168.1.20"')) $true
    Check 'request too big' ($null -eq (Read-KipSlotRequest ('{"consoleHost":"192.168.1.20","pad":"' + ('x' * 5000) + '"}'))) $true

    # Virtual adapters
    Check 'virtual WSL' (Test-KipVirtualName 'vEthernet (WSL)') $true
    Check 'virtual Hyper-V' (Test-KipVirtualName 'Hyper-V Virtual Ethernet Adapter') $true
    Check 'virtual tailscale' (Test-KipVirtualName 'Tailscale') $true
    Check 'physical Ethernet' (Test-KipVirtualName 'Ethernet') $false
    Check 'physical Wi-Fi' (Test-KipVirtualName 'Wi-Fi') $false

    # slots.json round trip (PowerShell 5.1 likes to unwrap one-element arrays)
    $s = New-KipState
    $s.addresses = @([pscustomobject]@{ ip = '192.168.1.250'; ifIndex = 12; prefix = 24 })
    $json = ConvertTo-KipStateJson $s
    Check 'state one address is array' ($json -like '*"addresses":`[{*') $true
    Check 'state lastError null' ($json -like '*"lastError":null*') $true
    $back = ConvertFrom-KipStateJson $json
    Check 'state roundtrip' @(@($back.addresses).Count, $back.addresses[0].ip, $back.addresses[0].ifIndex) @(1, '192.168.1.250', 12)
    Check 'state empty is array' ((ConvertTo-KipStateJson (New-KipState)) -like '*"addresses":`[`]*') $true
    $evil = ConvertFrom-KipStateJson '{"addresses":[{"ip":"8.8.8.8","ifIndex":1,"prefix":24},{"ip":"10.0.0.9","ifIndex":"x","prefix":24},{"ip":"10.0.0.8","ifIndex":3,"prefix":24}],"lastError":"boom"}'
    Check 'state drops invalid entries' @(@($evil.addresses).Count, $evil.addresses[0].ip, $evil.lastError) @(1, '10.0.0.8', 'boom')
    Check 'state garbage' @((ConvertFrom-KipStateJson 'nope').addresses).Count 0

    Write-Output ("{0} passed, {1} failed" -f $script:pass, $script:fail)
    if ($script:fail -gt 0) { exit 1 }
}

# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

if ($Action -eq 'SelfTest') {
    Invoke-KipSelfTest
    exit 0
}

try {
    switch ($Action) {
        'Install' { Invoke-KipInstall }
        'Uninstall' { Invoke-KipUninstall }
        'Status' { Invoke-KipStatus }
        'RemoveSlots' {
            Assert-KipElevated
            Invoke-KipWithLock { Invoke-KipRemoveSlots }
        }
        'AddSlot' {
            if ($DryRun) {
                Invoke-KipAddSlot
            } else {
                Assert-KipElevated
                Invoke-KipWithLock { Invoke-KipAddSlot }
            }
        }
    }
    exit 0
} catch {
    $message = $_.Exception.Message
    Write-KipLog "error: $message"
    if ($Action -eq 'AddSlot' -and -not $DryRun) {
        try {
            if ((Test-Path -LiteralPath $script:DataDir -PathType Container) -and -not (Test-KipReparsePoint $script:DataDir)) {
                $state = Read-KipState
                $state.lastError = $message
                Save-KipState $state
            }
        } catch { }
    }
    [Console]::Error.WriteLine("kip-net: $message")
    exit 1
}
