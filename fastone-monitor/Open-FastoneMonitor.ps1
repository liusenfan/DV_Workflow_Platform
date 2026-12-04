param([string]$SshHost = 'fastone',[string]$InlineSession,[int]$InlinePort,[string]$InlineDigest,[switch]$CaseHistory)
$ErrorActionPreference = 'Stop'
$ssh = Join-Path $env:WINDIR 'System32\OpenSSH\ssh.exe'
$inline = $PSBoundParameters.ContainsKey('InlineSession')
if ($inline -and ($InlineSession -cnotmatch '\A[a-f0-9]{32}\z' -or $InlineDigest -cnotmatch '\A[a-f0-9]{64}\z' -or $InlinePort -lt 20000 -or $InlinePort -gt 39999)) { throw 'Invalid inline session' }
$session = if ($inline) { $InlineSession } else { [Guid]::NewGuid().ToString('N') }
$work = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) ('FastoneMonitor\session-' + $session)
$ready = Join-Path $work 'ready'
$process = $null
try {
    if ($SshHost -notmatch '^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9][a-zA-Z0-9.-]*$') { throw 'SSH 主机或账号格式无效。' }
    [void][IO.Directory]::CreateDirectory($work)
    if ($inline) {
        $port = $InlinePort
    } else {
        $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
        $listener.Start()
        $port = $listener.LocalEndpoint.Port
        $listener.Stop()
    }
    $bytes=New-Object byte[] 32
    $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    $oneTimeKey=[BitConverter]::ToString($bytes).Replace('-','').ToLowerInvariant()
    $handshake = if ($inline) { $oneTimeKey + ' ' + $InlineDigest } else { $oneTimeKey }
    [IO.File]::WriteAllText($ready,$handshake+[Environment]::NewLine,[Text.Encoding]::ASCII)
    $base="http://127.0.0.1:$port"
    $forward = "127.0.0.1:${port}:/tmp/fastone-view-$session/web.sock"
    $remote = 'if test "$(id -u)" = 2045; then ~/.local/share/fastone-monitor/start.sh; fi; test ! -L /var/tmp/fastone-monitor-2045 && test "$(stat -c %u:%a /var/tmp/fastone-monitor-2045)" = 2045:755 && exec nice -n 10 python3 -EsB /var/tmp/fastone-monitor-2045/session.py ' + $session
    $options = @('-T','-o','ExitOnForwardFailure=yes','-o','ConnectTimeout=10','-o','ServerAliveInterval=30','-o','ServerAliveCountMax=3','-L',$forward)
    # Pass the remote shell text as one Windows argv value, preserving its inner quotes.
    $commandArg = '"' + $remote.Replace('"','\"') + '"'
    foreach ($interactive in @($false,$true)) {
        $argsList = $options + $(if ($interactive) { @('-o','StrictHostKeyChecking=ask') } else { @('-o','BatchMode=yes','-o','StrictHostKeyChecking=yes') }) + @($SshHost,$commandArg)
        $style = if ($interactive) { 'Normal' } else { 'Hidden' }
        $process = Start-Process -FilePath $ssh -ArgumentList $argsList -WindowStyle $style -RedirectStandardInput $ready -PassThru
        $deadline = [DateTime]::UtcNow.AddSeconds($(if ($interactive) { 120 } else { 20 }))
        $reply = $null
        while ([DateTime]::UtcNow -lt $deadline -and -not $process.HasExited) {
            try {
                $reply=Invoke-RestMethod -Method Post -Uri ($base+'/api/ready') -Headers @{Origin=$base;Authorization='Bearer '+$oneTimeKey} -TimeoutSec 2 -ErrorAction Stop
                if ($reply.user) { break }
            } catch { $reply=$null }
            Start-Sleep -Milliseconds 250
        }
        if ($reply -and $reply.user) { break }
        if (-not $process.HasExited) { $process.Kill() }
    }
    if (-not $reply -or -not $reply.user) { throw '无法建立个人监控会话。请检查 fastone SSH 登录、网络，以及登录节点上的共享采样服务。' }
    if (-not $inline) {
        $url = "http://127.0.0.1:$port/#ssh=" + $oneTimeKey
        if ($CaseHistory) { $url += '&page=data' }
        Start-Process $url
    }
} catch {
    if ($process -and -not $process.HasExited) { $process.Kill() }
    Add-Type -AssemblyName System.Windows.Forms
    [void][System.Windows.Forms.MessageBox]::Show($_.Exception.Message, 'Fastone 节点监控', 'OK', 'Warning')
} finally {
    if (Test-Path -LiteralPath $ready) { Remove-Item -LiteralPath $ready -ErrorAction SilentlyContinue }
    if (Test-Path -LiteralPath $work) { try { [IO.Directory]::Delete($work) } catch {} }
}
