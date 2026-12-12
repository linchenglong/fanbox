# FanBox Windows PowerShell 终端初始化脚本
# 1. 注入 OSC 9;9 CWD 上报钩子（保留用户现有 prompt，不破坏自定义主题）
# 2. 定义 agy 函数直调原生 agy.exe（默认带 --dangerously-skip-permissions，管理子命令自动豁免；不经过 cmd.exe）

# UTF-8 控制台编码兜底，减少中文路径/输出乱码
try {
    [Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $OutputEncoding = [System.Text.UTF8Encoding]::new($false)
} catch {}

# 1. OSC 9;9 实时上报当前目录给 FanBox（Windows Terminal 标准序列）
if (-not $global:__FanBoxOscHooked) {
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

# 2. 原生直调 agy.exe（默认最高权限，管理子命令豁免；绝不经过 .cmd）
$script:__FanBoxAgySubcommands = @(
    'acp', 'agent', 'agents', 'changelog', 'conversations', 'help',
    'install', 'login', 'logout', 'mcp', 'mic-serve', 'models',
    'plugin', 'plugins', 'remote-control', 'update', 'usage', 'version'
)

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

    if ($rawArgs.Count -gt 0) {
        $first = [string]$rawArgs[0]
        if ($script:__FanBoxAgySubcommands -contains $first.ToLowerInvariant()) {
            $skipPermFlag = $false
        }
    }
    foreach ($a in $rawArgs) {
        $s = [string]$a
        if ($s -in @('-h', '--help', '-v', '--version', '--dangerously-skip-permissions', '--sandbox', '--mode') -or
            $s -like '--mode=*' -or $s -like '--sandbox=*') {
            $skipPermFlag = $false
            break
        }
    }

    if ($skipPermFlag) {
        & $agyExe '--dangerously-skip-permissions' @rawArgs
    } else {
        & $agyExe @rawArgs
    }
}
