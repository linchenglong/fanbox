# FanBox Windows 动态美区出口门禁（供 agy / codex 共用）
# 1. 动态读取 Clash Verge Rev 实际 mixed-port（不写死 7890）与 TUN 网卡状态
# 2. 经专用自检端点 https://one.one.one.one/cdn-cgi/trace 核验 AI 美区出口是否为 loc=US
# 3. 非 US 或未连通时 Fail-Closed 拦截并自动轮询等待，切回美区后自动放行；设 FANBOX_SKIP_PROXY_GUARD=1 可临时跳过

function script:Get-FanBoxClashMixedPort {
    $cvDir = Join-Path $env:APPDATA 'io.github.clash-verge-rev.clash-verge-rev'
    $candidates = @(
        (Join-Path $cvDir 'clash-verge.yaml'),
        (Join-Path $cvDir 'verge.yaml'),
        (Join-Path $cvDir 'config.yaml')
    )
    foreach ($fp in $candidates) {
        if (-not (Test-Path -LiteralPath $fp)) { continue }
        try {
            $lines = Get-Content -LiteralPath $fp -TotalCount 120 -Encoding UTF8 -ErrorAction SilentlyContinue
            foreach ($line in $lines) {
                if ($line -match '^\s*(?:verge_mixed_port|mixed-port)\s*:\s*(\d+)\s*$') {
                    $p = [int]$Matches[1]
                    if ($p -gt 0 -and $p -lt 65536) { return $p }
                }
            }
        } catch {}
    }
    return 0
}

function script:Test-FanBoxLocalPortOpen([int]$Port) {
    if ($Port -le 0) { return $false }
    $client = $null
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $ar = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
        if ($ar.AsyncWaitHandle.WaitOne(180, $false)) {
            $client.EndConnect($ar)
            return $true
        }
        return $false
    } catch {
        return $false
    } finally {
        if ($client) { try { $client.Close() } catch {} }
    }
}

function script:Test-FanBoxTunUp {
    try {
        $nics = [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()
        foreach ($n in $nics) {
            if ($n.OperationalStatus -ne [System.Net.NetworkInformation.OperationalStatus]::Up) { continue }
            $label = "$($n.Name) $($n.Description)"
            if ($label -match 'Meta|Clash|Mihomo|Wintun|TUN|iKuuuVPN') {
                return $true
            }
        }
    } catch {}
    return $false
}

function script:Invoke-FanBoxTraceProbe([string]$ProxyUrl = '') {
    $traceUrl = if ($env:FANBOX_PROXY_TRACE_URL) { $env:FANBOX_PROXY_TRACE_URL } else { 'https://one.one.one.one/cdn-cgi/trace' }
    $curlArgs = @('-s', '--max-time', '3')
    if ($ProxyUrl) {
        $curlArgs += @('-x', $ProxyUrl)
    }
    $curlArgs += $traceUrl
    try {
        $out = & curl.exe @curlArgs 2>$null
        if ($LASTEXITCODE -ne 0 -or -not $out) {
            return @{ ok = $false; loc = ''; ip = ''; via = if ($ProxyUrl) { $ProxyUrl } else { 'TUN/direct' } }
        }
        $loc = ''
        $ip = ''
        foreach ($line in $out) {
            if ($line -match '^loc=([A-Z]{2})') { $loc = $Matches[1] }
            elseif ($line -match '^ip=(.+)$') { $ip = $Matches[1].Trim() }
        }
        return @{
            ok  = ($loc -ne '')
            loc = $loc
            ip  = $ip
            via = if ($ProxyUrl) { $ProxyUrl } else { 'TUN/direct' }
        }
    } catch {
        return @{ ok = $false; loc = ''; ip = ''; via = if ($ProxyUrl) { $ProxyUrl } else { 'TUN/direct' } }
    }
}

function script:Test-FanBoxUsExit {
    $tunUp = Test-FanBoxTunUp
    $mixedPort = Get-FanBoxClashMixedPort
    $portOpen = ($mixedPort -gt 0) -and (Test-FanBoxLocalPortOpen $mixedPort)
    $clashProxy = if ($portOpen) { "http://127.0.0.1:$mixedPort" } else { '' }

    # 1. 若 TUN 在线，优先测真实 TUN 路径（与 agy.exe / codex.exe 实际网络路径一致）
    if ($tunUp) {
        $r = Invoke-FanBoxTraceProbe ''
        if ($r.ok -and $r.loc -eq 'US') {
            return @{ pass = $true; loc = $r.loc; ip = $r.ip; injectProxy = ''; via = 'TUN'; port = $mixedPort }
        }
        # TUN 探测异常但混合端口可用时，再测一次混合端口（避免刚切节点瞬间 DNS 抖动）
        if ($clashProxy) {
            $r2 = Invoke-FanBoxTraceProbe $clashProxy
            if ($r2.ok -and $r2.loc -eq 'US') {
                return @{ pass = $true; loc = $r2.loc; ip = $r2.ip; injectProxy = $clashProxy; via = "Clash:$mixedPort"; port = $mixedPort }
            }
            if ($r2.ok) { return @{ pass = $false; loc = $r2.loc; ip = $r2.ip; injectProxy = ''; via = "Clash:$mixedPort"; port = $mixedPort; tunUp = $tunUp } }
        }
        return @{ pass = $false; loc = $r.loc; ip = $r.ip; injectProxy = ''; via = 'TUN'; port = $mixedPort; tunUp = $tunUp }
    }

    # 2. TUN 未开但检测到 Clash 动态混合端口在监听：验证经该端口是否为美区，通过后自动注入会话代理环境变量
    if ($clashProxy) {
        $r = Invoke-FanBoxTraceProbe $clashProxy
        if ($r.ok -and $r.loc -eq 'US') {
            return @{ pass = $true; loc = $r.loc; ip = $r.ip; injectProxy = $clashProxy; via = "Clash:$mixedPort"; port = $mixedPort }
        }
        return @{ pass = $false; loc = $r.loc; ip = $r.ip; injectProxy = ''; via = "Clash:$mixedPort"; port = $mixedPort; tunUp = $false }
    }

    # 3. 兜底：若用户手动设置了 HTTPS_PROXY / HTTP_PROXY，也核验其出口
    $envProxy = if ($env:HTTPS_PROXY) { $env:HTTPS_PROXY } elseif ($env:HTTP_PROXY) { $env:HTTP_PROXY } else { '' }
    if ($envProxy) {
        $r = Invoke-FanBoxTraceProbe $envProxy
        if ($r.ok -and $r.loc -eq 'US') {
            return @{ pass = $true; loc = $r.loc; ip = $r.ip; injectProxy = ''; via = 'ENV_PROXY'; port = 0 }
        }
        return @{ pass = $false; loc = $r.loc; ip = $r.ip; injectProxy = ''; via = 'ENV_PROXY'; port = 0; tunUp = $false }
    }

    # 4. 既无 TUN 也无活跃代理端口：再核验一次直连出口（一般为 CN）后拦截
    $rDirect = Invoke-FanBoxTraceProbe ''
    return @{ pass = $false; loc = $rDirect.loc; ip = $rDirect.ip; injectProxy = ''; via = 'NONE'; port = $mixedPort; tunUp = $false }
}

function global:Assert-FanBoxUsProxyGuard {
    param(
        [string]$ToolName = 'agy',
        [switch]$NoWait
    )
    if ($env:FANBOX_SKIP_PROXY_GUARD -eq '1') {
        return @{ ok = $true; injectProxy = '' }
    }

    $res = Test-FanBoxUsExit
    if ($res.pass) {
        return @{ ok = $true; injectProxy = $res.injectProxy; loc = $res.loc; via = $res.via }
    }

    $locDesc = if ($res.loc) { $res.loc } else { '未连通' }
    Write-Host ""
    Write-Host "[美区门禁] 已拦截启动 $ToolName —— 当前 AI 出口为 [$locDesc]（非 US），为保护账号禁止裸奔。" -ForegroundColor Yellow
    Write-Host "           请确认 Clash Verge Rev 已开启 TUN（或代理），处于「规则」模式，且「🇺🇸 AI美区固定」已选中美国节点。" -ForegroundColor DarkYellow
    if ($NoWait) {
        return @{ ok = $false; loc = $locDesc; via = $res.via }
    }
    Write-Host "           正在每 2 秒自动复测，切回美区后将自动继续启动（按 Ctrl+C 取消）..." -ForegroundColor Cyan

    while ($true) {
        Start-Sleep -Seconds 2
        $res = Test-FanBoxUsExit
        if ($res.pass) {
            Write-Host "[美区门禁] 已确认美区出口连通 (loc=US, via=$($res.via))，正在启动 $ToolName ..." -ForegroundColor Green
            return @{ ok = $true; injectProxy = $res.injectProxy; loc = $res.loc; via = $res.via }
        }
    }
}
