<#
.SYNOPSIS
  FanBox Windows（纯 Antigravity agy 驾驶舱）启停与全局命令管理脚本。
.EXAMPLE
  fanbox              # 在任意终端直接启动 FanBox（默认带 CDP 9223、双端口核验、自动建通知快捷方式）
  fanbox stop         # 优雅关闭（自动刷盘未保存编辑与 Tab 快照，并回收全部 PTY）
  fanbox restart      # 一键优雅重启（stop → 等退出 → start）
  fanbox status       # 查看运行状态与双端口健康度
  fanbox log          # 查看日志（可加 -Follow 实时追踪）
  fanbox shortcut     # 创建/刷新带 AppUserModelId 的开始菜单快捷方式
  fanbox install-cmd  # 安装全局 `fanbox` 快捷命令到 %USERPROFILE%\.local\bin
#>
[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet('start', 'stop', 'restart', 'status', 'log', 'shortcut', 'install-cmd')]
    [string]$Action = 'start',
    [switch]$Confirm,
    [switch]$Force,
    [switch]$NoCdp,
    [switch]$Follow,
    [int]$Port = 4567
)

$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$ElectronExe = Join-Path $RepoRoot 'node_modules\electron\dist\electron.exe'
$FanBoxDir = Join-Path $env:USERPROFILE '.fanbox'
$RuntimeFile = Join-Path $FanBoxDir 'runtime.json'
$LauncherFile = Join-Path $FanBoxDir 'launcher.json'
$LogFile = Join-Path $FanBoxDir 'fanbox.log'
$ErrLogFile = Join-Path $FanBoxDir 'fanbox.err.log'
$Aumid = 'com.fanbox.agy'
$ShortcutPath = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\FanBox.lnk'
$DesktopShortcutPath = Join-Path ([Environment]::GetFolderPath('Desktop')) 'FanBox.lnk'
$LocalBinDir = Join-Path $env:USERPROFILE '.local\bin'

function Clear-PollutedEnv {
    $bad = @(
        'CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT',
        'CLAUDE_CODE_EXECPATH', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ATTENDED',
        'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_PID',
        'ELECTRON_RUN_AS_NODE'
    )
    foreach ($k in $bad) {
        if (Test-Path "Env:$k") { Remove-Item "Env:$k" -ErrorAction SilentlyContinue }
    }
}

function Read-RuntimeInfo {
    if (-not (Test-Path -LiteralPath $RuntimeFile)) { return $null }
    try { return (Get-Content -LiteralPath $RuntimeFile -Raw -Encoding UTF8 | ConvertFrom-Json) }
    catch { return $null }
}

function Test-PortReady([int]$p, [string]$path = '/') {
    try {
        $req = [System.Net.HttpWebRequest]::Create("http://127.0.0.1:$p$path")
        $req.Timeout = 800
        $req.Method = 'GET'
        try {
            $resp = $req.GetResponse()
            $resp.Close()
            return $true
        } catch [System.Net.WebException] {
            if ($_.Exception.Response) {
                $_.Exception.Response.Close()
                return $true # 403/404 说明 HTTP 服务已在监听
            }
            return $false
        }
    } catch { return $false }
}

function Ensure-Shortcuts {
    param([switch]$Quiet, [switch]$IncludeDesktop)
    if (-not (Test-Path -LiteralPath $ElectronExe)) { return }
    $iconIco = Join-Path $RepoRoot 'build\icon.ico'
    $iconLoc = if (Test-Path -LiteralPath $iconIco) { $iconIco } else { $ElectronExe }
    $argsStr = if ($NoCdp) { '.' } else { '. --remote-debugging-port=9223' }
    $targets = @($ShortcutPath)
    if ($IncludeDesktop) { $targets += $DesktopShortcutPath }
    $csharp = @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class FanBoxShortcutHelper {
    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    private class ShellLink {}

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("000214F9-0000-0000-C000-000000000046")]
    private interface IShellLinkW {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszFile, int cchMaxPath, IntPtr pfd, uint fFlags);
        void GetIDList(out IntPtr ppidl);
        void SetIDList(IntPtr pidl);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszName, int cchMaxName);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string pszName);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszDir, int cchMaxPath);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string pszDir);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszArgs, int cchMaxPath);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string pszArgs);
        void GetHotkey(out short pwHotkey);
        void SetHotkey(short wHotkey);
        void GetShowCmd(out int piShowCmd);
        void SetShowCmd(int iShowCmd);
        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszIconPath, int cchIconPath, out int piIcon);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string pszIconPath, int iIcon);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string pszPathRel, uint dwReserved);
        void Resolve(IntPtr hwnd, uint fFlags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string pszFile);
    }

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("0000010b-0000-0000-C000-000000000046")]
    private interface IPersistFile {
        void GetClassID(out Guid pClassID);
        void IsDirty();
        void Load([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, uint dwMode);
        void Save([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, [MarshalAs(UnmanagedType.Bool)] bool fRemember);
        void SaveCompleted([MarshalAs(UnmanagedType.LPWStr)] string pszFileName);
        void GetCurFile([MarshalAs(UnmanagedType.LPWStr)] out string ppszFileName);
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    private struct PropertyKey {
        public Guid fmtid;
        public uint pid;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct PropVariant {
        [FieldOffset(0)] public ushort vt;
        [FieldOffset(8)] public IntPtr ptr;
    }

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
    private interface IPropertyStore {
        void GetCount(out uint cProps);
        void GetAt(uint iProp, out PropertyKey pkey);
        void GetValue(ref PropertyKey key, out PropVariant pv);
        void SetValue(ref PropertyKey key, ref PropVariant pv);
        void Commit();
    }

    [DllImport("ole32.dll")]
    private static extern int PropVariantClear(ref PropVariant pvar);

    public static void Create(string lnkPath, string targetExe, string arguments, string workDir, string iconPath, string aumid) {
        var link = (IShellLinkW)new ShellLink();
        link.SetPath(targetExe);
        link.SetArguments(arguments);
        link.SetWorkingDirectory(workDir);
        link.SetDescription("FanBox - Antigravity (agy) Cockpit");
        if (!string.IsNullOrEmpty(iconPath)) link.SetIconLocation(iconPath, 0);

        var store = (IPropertyStore)link;
        var key = new PropertyKey { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 5 };
        var pv = new PropVariant { vt = 31, ptr = Marshal.StringToCoTaskMemUni(aumid) };
        try {
            store.SetValue(ref key, ref pv);
            store.Commit();
        } finally {
            PropVariantClear(ref pv);
        }

        var file = (IPersistFile)link;
        file.Save(lnkPath, true);
    }
}
"@
    try {
        if (-not ('FanBoxShortcutHelper' -as [type])) {
            Add-Type -TypeDefinition $csharp -Language CSharp -ErrorAction Stop
        }
        foreach ($lnk in $targets) {
            [FanBoxShortcutHelper]::Create($lnk, $ElectronExe, $argsStr, $RepoRoot, $iconLoc, $Aumid)
            if (-not $Quiet) { Write-Host "[OK] Shortcut created (AUMID=$Aumid) -> $lnk" }
        }
    } catch {
        try {
            $ws = New-Object -ComObject WScript.Shell
            foreach ($lnk in $targets) {
                $sc = $ws.CreateShortcut($lnk)
                $sc.TargetPath = $ElectronExe
                $sc.Arguments = $argsStr
                $sc.WorkingDirectory = $RepoRoot
                if (Test-Path -LiteralPath $iconLoc) { $sc.IconLocation = "$iconLoc,0" }
                $sc.Description = 'FanBox - Antigravity (agy) Cockpit'
                $sc.Save()
                if (-not $Quiet) { Write-Host "[WARN] Fallback shortcut created -> $lnk" }
            }
        } catch {}
    }
}

function Install-GlobalCommand {
    New-Item -ItemType Directory -Path $FanBoxDir -Force | Out-Null
    New-Item -ItemType Directory -Path $LocalBinDir -Force | Out-Null

    # 以 UTF-8 JSON 记录仓库真实路径，让纯 ASCII 的 .cmd / sh 入口彻底免疫 cmd.exe 中文代码页乱码
    $metaJson = (@{ repoRoot = $RepoRoot } | ConvertTo-Json -Compress)
    [System.IO.File]::WriteAllText($LauncherFile, $metaJson, [System.Text.UTF8Encoding]::new($false))

    $cmdContent = @"
@echo off
setlocal
where pwsh.exe >nul 2>&1
if %ERRORLEVEL% EQU 0 (
  pwsh.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -Command "`$r=(Get-Content -LiteralPath (Join-Path `$env:USERPROFILE '.fanbox\launcher.json') -Raw -Encoding UTF8 | ConvertFrom-Json).repoRoot; & (Join-Path `$r 'scripts\win\fanbox.ps1') %*"
) else (
  powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -Command "`$r=(Get-Content -LiteralPath (Join-Path `$env:USERPROFILE '.fanbox\launcher.json') -Raw -Encoding UTF8 | ConvertFrom-Json).repoRoot; & (Join-Path `$r 'scripts\win\fanbox.ps1') %*"
)
exit /b %ERRORLEVEL%
"@
    $cmdPath = Join-Path $LocalBinDir 'fanbox.cmd'
    [System.IO.File]::WriteAllText($cmdPath, $cmdContent.Replace("`r`n", "`n").Replace("`n", "`r`n"), [System.Text.Encoding]::ASCII)

    $shContent = @'
#!/usr/bin/env sh
exec cmd.exe /c fanbox.cmd "$@"
'@
    $shPath = Join-Path $LocalBinDir 'fanbox'
    [System.IO.File]::WriteAllText($shPath, $shContent.Replace("`r`n", "`n"), [System.Text.UTF8Encoding]::new($false))

    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $parts = @($userPath -split ';' | Where-Object { $_ })
    $hasDir = $parts | Where-Object { $_.TrimEnd('\').ToLowerInvariant() -eq $LocalBinDir.TrimEnd('\').ToLowerInvariant() }
    if (-not $hasDir) {
        $newPath = ($parts + $LocalBinDir) -join ';'
        [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
        Write-Host "[OK] Added $LocalBinDir to User PATH (restart open shells if needed)."
    }
    Write-Host "[OK] Installed global command: $cmdPath"
    Write-Host "     Usage: fanbox | fanbox stop | fanbox restart | fanbox status | fanbox log"
}

function Stop-FanBox {
    param([switch]$AskConfirm, [switch]$HardFallback)
    $rt = Read-RuntimeInfo
    if (-not $rt -or -not $rt.pid -or -not $rt.shutdownToken) {
        Write-Host "FanBox is not running."
        return $true
    }
    $pidInt = [int]$rt.pid
    $proc = Get-Process -Id $pidInt -ErrorAction SilentlyContinue
    if (-not $proc) {
        Write-Host "FanBox process (PID=$pidInt) already stopped. Cleaning stale runtime.json."
        Remove-Item -LiteralPath $RuntimeFile -Force -ErrorAction SilentlyContinue
        return $true
    }
    $targetPort = if ($rt.port) { [int]$rt.port } else { $Port }
    $uri = "http://127.0.0.1:$targetPort/api/app/shutdown"
    $headers = @{ 'X-FanBox-Shutdown-Token' = [string]$rt.shutdownToken }
    # 命令行主动执行 fanbox stop / restart 默认跳过确认弹窗（仍完整执行 2s 刷盘落盘与清理 PTY）
    $skipDialog = -not [bool]$AskConfirm
    $body = (@{ force = $skipDialog } | ConvertTo-Json -Compress)
    try {
        Invoke-RestMethod -Method Post -Uri $uri -Headers $headers -ContentType 'application/json' -Body $body -TimeoutSec 5 | Out-Null
        Write-Host "Graceful shutdown requested for FanBox (PID=$pidInt)..."
    } catch {
        Write-Host "[WARN] Shutdown API call failed: $($_.Exception.Message)"
    }
    $deadline = (Get-Date).AddSeconds(8)
    while ((Get-Date) -lt $deadline) {
        $stillAlive = [bool](Get-Process -Id $pidInt -ErrorAction SilentlyContinue)
        $portBusy = Test-PortReady $targetPort '/api/health'
        if (-not $stillAlive -and -not $portBusy) {
            Write-Host "[OK] FanBox exited cleanly."
            return $true
        }
        Start-Sleep -Milliseconds 250
    }
    if ($HardFallback -or $skipDialog) {
        if (Get-Process -Id $pidInt -ErrorAction SilentlyContinue) {
            Write-Host "[WARN] Timed out waiting for graceful exit; stopping PID=$pidInt..."
            Stop-Process -Id $pidInt -Force -ErrorAction SilentlyContinue
            Start-Sleep -Milliseconds 400
        }
        Remove-Item -LiteralPath $RuntimeFile -Force -ErrorAction SilentlyContinue
        return $true
    }
    Write-Host "[INFO] FanBox is still running (may be awaiting your confirmation dialog in window)."
    return $false
}

function Start-FanBox {
    if (-not (Test-Path -LiteralPath $ElectronExe)) {
        Write-Error "Electron binary missing at $ElectronExe. Please run npm ci and extract Electron."
        exit 1
    }
    New-Item -ItemType Directory -Path $FanBoxDir -Force | Out-Null
    Clear-PollutedEnv

    if (-not (Test-Path -LiteralPath $ShortcutPath)) {
        Ensure-Shortcuts -Quiet
    }

    $rt = Read-RuntimeInfo
    if ($rt -and $rt.pid -and (Get-Process -Id ([int]$rt.pid) -ErrorAction SilentlyContinue) -and (Test-PortReady $Port '/api/health')) {
        Write-Host "FanBox is already running (PID=$($rt.pid)). Focusing existing window..."
        Start-Process -FilePath $ElectronExe -ArgumentList @('.') -WorkingDirectory $RepoRoot -WindowStyle Hidden
        return
    }

    $env:FANBOX_PORT = [string]$Port
    $env:FANBOX_AGY_ONLY = '1'
    $argList = @('.')
    if (-not $NoCdp) { $argList += '--remote-debugging-port=9223' }

    Start-Process -FilePath $ElectronExe `
        -ArgumentList $argList `
        -WorkingDirectory $RepoRoot `
        -WindowStyle Hidden `
        -RedirectStandardOutput $LogFile `
        -RedirectStandardError $ErrLogFile | Out-Null

    $ok1 = $false; $ok2 = $false
    $deadline = (Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $deadline) {
        if (-not $ok1) { $ok1 = Test-PortReady $Port '/api/health' }
        if (-not $ok2) { $ok2 = Test-PortReady ($Port + 1) '/fs/' }
        if ($ok1 -and $ok2) { break }
        Start-Sleep -Milliseconds 250
    }
    if ($ok1 -and $ok2) {
        $rt2 = Read-RuntimeInfo
        Write-Host "[OK] FanBox started (PID=$(if ($rt2) { $rt2.pid } else { '?' })) - main:$Port preview:$($Port+1)$(if (-not $NoCdp) { ' cdp:9223' })"
    } else {
        Write-Warning "FanBox launched but ports not all ready yet (main:$Port=$ok1, preview:$($Port+1)=$ok2). Check $ErrLogFile"
    }
}

switch ($Action) {
    'install-cmd' {
        Install-GlobalCommand
        break
    }
    'shortcut' {
        Ensure-Shortcuts -IncludeDesktop
        break
    }
    'status' {
        $rt = Read-RuntimeInfo
        $p1 = Test-PortReady $Port '/api/health'
        $p2 = Test-PortReady ($Port + 1) '/fs/'
        $alive = $false
        if ($rt -and $rt.pid) {
            $alive = [bool](Get-Process -Id ([int]$rt.pid) -ErrorAction SilentlyContinue)
        }
        Write-Host "FanBox Status:"
        Write-Host "  PID Alive    : $alive $(if ($rt -and $rt.pid) { "(PID=$($rt.pid))" })"
        Write-Host "  Main ($Port) : $p1"
        Write-Host "  Prev ($($Port+1)) : $p2"
        Write-Host "  Shortcut     : $(Test-Path -LiteralPath $ShortcutPath) ($ShortcutPath)"
        Write-Host "  Global Cmd   : $(Test-Path -LiteralPath (Join-Path $LocalBinDir 'fanbox.cmd'))"
        break
    }
    'log' {
        if (-not (Test-Path -LiteralPath $LogFile)) {
            Write-Host "No log file yet: $LogFile"
            break
        }
        if ($Follow) {
            Get-Content -LiteralPath $LogFile -Tail 60 -Wait
        } else {
            Get-Content -LiteralPath $LogFile -Tail 80
        }
        break
    }
    'stop' {
        Stop-FanBox -AskConfirm:$Confirm -HardFallback:$Force | Out-Null
        break
    }
    'restart' {
        Write-Host "Restarting FanBox..."
        Stop-FanBox -AskConfirm:$false -HardFallback:$true | Out-Null
        Start-FanBox
        break
    }
    'start' {
        Start-FanBox
        break
    }
}
