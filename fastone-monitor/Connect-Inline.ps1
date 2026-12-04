param([string]$Request)
$ErrorActionPreference = 'Stop'
if ($args.Count -or $Request -cnotmatch '\Abach-dv-inline://connect/([23][0-9]{4})/([0-9a-f]{32})/([0-9a-f]{64})/?\z') { exit 2 }
$port = [int]$Matches[1]
$session = $Matches[2]
$digest = $Matches[3]
$destination = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'ssh-destination.txt')).Trim()
& (Join-Path $PSScriptRoot 'Open-FastoneMonitor.ps1') -SshHost $destination -InlineSession $session -InlinePort $port -InlineDigest $digest
