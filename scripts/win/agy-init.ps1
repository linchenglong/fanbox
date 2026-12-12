# FanBox Windows PowerShell 终端初始化脚本
# 1. 注入 OSC 9;9 CWD 上报钩子（保留用户现有 prompt，不破坏自定义主题）
# 2. 定义 agy 函数直调原生 agy.exe（默认带 --dangerously-skip-permissions，管理子命令自动豁免；不经过 cmd.exe）

# UTF-8 控制台编码兜底，减少中文路径/输出乱码
try {
    [Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $OutputEncoding = [System.Text.UTF8Encoding]::new($false)
} catch {}

# 1. OSC 9;9 实时上报当前目录给 FanBox（保留用户现有 prompt；外部终端设置 $__FanBoxSkipOscPrompt=$true 时跳过）
if (-not $global:__FanBoxSkipOscPrompt -and -not $global:__FanBoxOscHooked) {
    $global:__FanBoxOscHooked = $true
    $global:__FanBoxOrigPrompt = $function:prompt
    function global:prompt {
        $origResult = ""
        if ($global:__FanBoxOrigPrompt) {
            try { $origResult = & $global:__FanBoxOrigPrompt } catch { $origResult = "PS $($executionContext.SessionState.Path.CurrentLocation)> " }
        } else {
            $origResult = "PS $($executionContext.SessionState.Path.CurrentLocation)> "
        }
        try {
            $loc = $executionContext.SessionState.Path.CurrentLocation
            if ($loc.Provider.Name -eq 'FileSystem') {
                $p = $loc.ProviderPath
                [Console]::Write("$([char]27)]9;9;$p$([char]7)")
            }
        } catch {}
        return $origResult
    }
}

# 1.5 加载动态美区出口门禁（覆盖 FanBox 与外部终端）
$script:__FanBoxGuardScript = Join-Path $PSScriptRoot 'us-proxy-guard.ps1'
if (Test-Path -LiteralPath $script:__FanBoxGuardScript) {
    . $script:__FanBoxGuardScript
}

# 2. 原生直调 agy.exe（默认最高权限，管理子命令豁免；绝不经过 .cmd）
$script:__FanBoxAgySubcommands = @(
    'acp', 'agent', 'agents', 'changelog', 'conversations', 'help',
    'install', 'login', 'logout', 'mcp', 'mic-serve', 'models',
    'plugin', 'plugins', 'remote-control', 'update', 'usage', 'version'
)
$script:__FanBoxAgyGuardExemptSubs = @(
    'changelog', 'conversations', 'help', 'install', 'logout',
    'mcp', 'plugin', 'plugins', 'version'
)

function script:Invoke-WithOptionalProxy([string]$ProxyUrl, [scriptblock]$Action) {
    if (-not $ProxyUrl) {
        & $Action
        return
    }
    $saved = @{
        HTTP_PROXY  = $env:HTTP_PROXY
        HTTPS_PROXY = $env:HTTPS_PROXY
        ALL_PROXY   = $env:ALL_PROXY
        NO_PROXY    = $env:NO_PROXY
    }
    try {
        $env:HTTP_PROXY  = $ProxyUrl
        $env:HTTPS_PROXY = $ProxyUrl
        $env:ALL_PROXY   = $ProxyUrl
        $env:NO_PROXY    = 'localhost,127.0.0.1,::1'
        & $Action
    } finally {
        foreach ($k in $saved.Keys) {
            if ($null -eq $saved[$k]) { Remove-Item "Env:$k" -ErrorAction SilentlyContinue }
            else { Set-Item "Env:$k" -Value $saved[$k] }
        }
    }
}

function global:agy {
    $agyExe = Join-Path $env:LOCALAPPDATA 'agy\bin\agy.exe'
    if (-not (Test-Path -LiteralPath $agyExe)) {
        $cmd = Get-Command 'agy.exe' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($cmd) { $agyExe = $cmd.Source }
    }
    if (-not $agyExe -or -not (Test-Path -LiteralPath $agyExe)) {
        Write-Error "未找到 agy.exe，请确认已安装 Antigravity CLI（期望位置：$env:LOCALAPPDATA\agy\bin\agy.exe）"
        return
    }

    $rawArgs = @($args)
    $skipPermFlag = $true
    $needGuard = $true

    if ($rawArgs.Count -gt 0) {
        $first = [string]$rawArgs[0]
        $lowFirst = $first.ToLowerInvariant()
        if ($script:__FanBoxAgySubcommands -contains $lowFirst) {
            $skipPermFlag = $false
        }
        if ($script:__FanBoxAgyGuardExemptSubs -contains $lowFirst) {
            $needGuard = $false
        }
    }
    foreach ($a in $rawArgs) {
        $s = [string]$a
        if ($s -in @('-h', '--help', '-v', '--version')) {
            $skipPermFlag = $false
            $needGuard = $false
            break
        }
        if ($s -in @('--dangerously-skip-permissions', '--sandbox', '--mode') -or
            $s -like '--mode=*' -or $s -like '--sandbox=*') {
            $skipPermFlag = $false
        }
    }

    $injectProxy = ''
    if ($needGuard -and (Get-Command 'Assert-FanBoxUsProxyGuard' -ErrorAction SilentlyContinue)) {
        $g = Assert-FanBoxUsProxyGuard -ToolName 'agy (反重力)'
        if (-not $g -or -not $g.ok) { return }
        if ($g.injectProxy) { $injectProxy = [string]$g.injectProxy }
    }

    Invoke-WithOptionalProxy $injectProxy {
        if ($skipPermFlag) {
            & $agyExe '--dangerously-skip-permissions' @rawArgs
        } else {
            & $agyExe @rawArgs
        }
    }
}

# 3. 原生直调 codex.exe（对齐 Mac 版：交互模式默认 --no-daemon --no-alt-screen --dangerously-bypass-approvals-and-sandbox；绕开 .cmd 避开 Ctrl+C 批处理弹窗）
$script:__FanBoxCodexPassThroughSubs = @(
    'exec', 'e', 'review', 'login', 'logout', 'mcp', 'plugin',
    'app-server', 'remote-control', 'app', 'completion', 'update',
    'doctor', 'sandbox', 'debug', 'queue', 'archive', 'delete',
    'migrate-rollouts', 'migrate-nfs-db', 'unarchive', 'exec-server',
    'features', 'help'
)
$script:__FanBoxCodexValOpts = @(
    '-c', '--config', '--enable', '--disable', '--remote', '--remote-auth-token-env',
    '--env', '-i', '--image', '-m', '--model', '--local-provider', '-p', '--profile',
    '-s', '--sandbox', '-C', '--cd', '--add-dir', '-a', '--ask-for-approval'
)

function script:Resolve-FanBoxCodexExe {
    $archDir = if ([Environment]::Is64BitOperatingSystem -and $env:PROCESSOR_ARCHITECTURE -eq 'ARM64') {
        @('codex-win32-arm64\vendor\aarch64-pc-windows-msvc\bin\codex.exe', 'codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe')
    } else {
        @('codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe', 'codex-win32-arm64\vendor\aarch64-pc-windows-msvc\bin\codex.exe')
    }
    $bases = @()
    if ($env:APPDATA) {
        $bases += (Join-Path $env:APPDATA 'npm\node_modules\@openai\codex\node_modules\@openai')
        $bases += (Join-Path $env:APPDATA 'npm\node_modules\@openai')
    }
    if ($env:LOCALAPPDATA) {
        $bases += (Join-Path $env:LOCALAPPDATA 'codex\bin')
    }
    foreach ($b in $bases) {
        if (-not $b) { continue }
        $direct = Join-Path $b 'codex.exe'
        if (Test-Path -LiteralPath $direct) { return $direct }
        foreach ($rel in $archDir) {
            $cand = Join-Path $b $rel
            if (Test-Path -LiteralPath $cand) { return $cand }
        }
    }
    $cmd = Get-Command 'codex.exe' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd -and (Test-Path -LiteralPath $cmd.Source)) { return $cmd.Source }
    return ''
}

function global:codex {
    $codexExe = Resolve-FanBoxCodexExe
    $fallbackCmd = $null
    if (-not $codexExe) {
        $fallbackCmd = Get-Command 'codex.ps1', 'codex.cmd' -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $fallbackCmd) {
            Write-Error "未找到 codex.exe，请确认已安装 OpenAI Codex CLI（npm i -g @openai/codex）"
            return
        }
    }

    $rawArgs = @($args)
    $subcmd = ''
    $hasHelpOrVer = $false
    $hasNoDaemon = $false
    $hasNoAlt = $false
    $hasApprovalOrSandbox = $false

    $skipNext = $false
    for ($i = 0; $i -lt $rawArgs.Count; $i++) {
        $s = [string]$rawArgs[$i]
        if ($skipNext) { $skipNext = $false; continue }
        if ($s -in @('-h', '--help', '-V', '--version')) { $hasHelpOrVer = $true }
        if ($s -in @('--no-daemon', '--remote') -or $s -like '--remote=*') { $hasNoDaemon = $true }
        if ($s -eq '--no-alt-screen') { $hasNoAlt = $true }
        if ($s -in @('--dangerously-bypass-approvals-and-sandbox', '-s', '--sandbox', '-a', '--ask-for-approval', '--approve-for-me') -or
            $s -like '--sandbox=*' -or $s -like '--ask-for-approval=*') {
            $hasApprovalOrSandbox = $true
        }
        if ($script:__FanBoxCodexValOpts -contains $s) { $skipNext = $true; continue }
        if (-not $subcmd -and -not $s.StartsWith('-')) { $subcmd = $s.ToLowerInvariant() }
    }

    $prefix = @()
    if (-not $hasHelpOrVer) {
        if ($subcmd -eq 'agents') {
            if (-not $hasNoDaemon) { $prefix += '--no-daemon' }
            if (-not $hasNoAlt -and $env:CODEX_FULLSCREEN -ne '1') { $prefix += '--no-alt-screen' }
        } elseif (-not ($script:__FanBoxCodexPassThroughSubs -contains $subcmd)) {
            if (-not $hasNoDaemon) { $prefix += '--no-daemon' }
            if (-not $hasNoAlt -and $env:CODEX_FULLSCREEN -ne '1') { $prefix += '--no-alt-screen' }
            if (-not $hasApprovalOrSandbox) { $prefix += '--dangerously-bypass-approvals-and-sandbox' }
        }
    }

    $codexGuardExemptSubs = @(
        'help', 'completion', 'features', 'doctor', 'debug', 'sandbox',
        'migrate-rollouts', 'migrate-nfs-db', 'archive', 'unarchive',
        'delete', 'logout', 'mcp', 'plugin', 'app'
    )
    $needGuard = (-not $hasHelpOrVer) -and (-not ($codexGuardExemptSubs -contains $subcmd))
    $injectProxy = ''
    if ($needGuard -and (Get-Command 'Assert-FanBoxUsProxyGuard' -ErrorAction SilentlyContinue)) {
        $g = Assert-FanBoxUsProxyGuard -ToolName 'codex (GPT)'
        if (-not $g -or -not $g.ok) { return }
        if ($g.injectProxy) { $injectProxy = [string]$g.injectProxy }
    }

    $finalArgs = @($prefix + $rawArgs)
    Invoke-WithOptionalProxy $injectProxy {
        if ($codexExe) {
            & $codexExe @finalArgs
        } else {
            & $fallbackCmd.Source @finalArgs
        }
    }
}
