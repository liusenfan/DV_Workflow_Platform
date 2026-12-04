param([string]$SshHost = 'fastone')
$ErrorActionPreference = 'Stop'
if ($SshHost -notmatch '^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9][a-zA-Z0-9.-]*$') { throw 'Invalid SSH destination' }
$appDir = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'FastoneMonitor'
[void][IO.Directory]::CreateDirectory($appDir)
$launcher = Join-Path $appDir 'Open-FastoneMonitor.ps1'
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Open-FastoneMonitor.ps1') -Destination $launcher -Force
$desktop = [Environment]::GetFolderPath('DesktopDirectory')
$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut((Join-Path $desktop 'Fastone 节点监控.lnk'))
$link.TargetPath = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
$link.Arguments = '-NoProfile -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "' + $launcher + '" -SshHost ' + $SshHost
$link.WorkingDirectory = $appDir
$link.WindowStyle = 7
$link.IconLocation = (Join-Path $env:WINDIR 'System32\shell32.dll') + ',14'
$link.Save()

# The browser can only start the configured personal monitor. Never forward URI arguments.
$protocol = 'HKCU:\Software\Classes\bach-dv-fastone'
$protocolCommand = Join-Path $protocol 'shell\open\command'
[void](New-Item -Path $protocolCommand -Force)
Set-Item -LiteralPath $protocol -Value 'URL:Bach DV Fastone'
New-ItemProperty -LiteralPath $protocol -Name 'URL Protocol' -Value '' -PropertyType String -Force | Out-Null
Set-Item -LiteralPath $protocolCommand -Value ('"' + $link.TargetPath + '" ' + $link.Arguments)

$cases = $shell.CreateShortcut((Join-Path $desktop 'Fastone Case 记录.lnk'))
$cases.TargetPath = $link.TargetPath
$cases.Arguments = $link.Arguments + ' -CaseHistory'
$cases.WorkingDirectory = $appDir
$cases.WindowStyle = $link.WindowStyle
$cases.IconLocation = $link.IconLocation
$cases.Save()
$caseProtocol = 'HKCU:\Software\Classes\bach-dv-cases'
$caseCommand = Join-Path $caseProtocol 'shell\open\command'
[void](New-Item -Path $caseCommand -Force)
Set-Item -LiteralPath $caseProtocol -Value 'URL:Fastone Case History'
New-ItemProperty -LiteralPath $caseProtocol -Name 'URL Protocol' -Value '' -PropertyType String -Force | Out-Null
Set-Item -LiteralPath $caseCommand -Value ('"' + $cases.TargetPath + '" ' + $cases.Arguments)

$inline = Join-Path $appDir 'Connect-Inline.ps1'
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Connect-Inline.ps1') -Destination $inline -Force
[IO.File]::WriteAllText((Join-Path $appDir 'ssh-destination.txt'),$SshHost)
$inlineProtocol = 'HKCU:\Software\Classes\bach-dv-inline'
$inlineCommand = Join-Path $inlineProtocol 'shell\open\command'
[void](New-Item -Path $inlineCommand -Force)
Set-Item -LiteralPath $inlineProtocol -Value 'URL:Bach DV Inline Monitor'
New-ItemProperty -LiteralPath $inlineProtocol -Name 'URL Protocol' -Value '' -PropertyType String -Force | Out-Null
Set-Item -LiteralPath $inlineCommand -Value ('"' + $link.TargetPath + '" -NoProfile -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "' + $inline + '" "%1"')
