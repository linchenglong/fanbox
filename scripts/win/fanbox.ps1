<#
.SYNOPSIS
  FanBox Windows（纯 Antigravity agy 驾驶舱）启停与快捷方式管理脚本。
.EXAMPLE
  .\scripts\win\fanbox.ps1            # 启动 FanBox（默认带 CDP 9223、双端口核验、首次自动建通知快捷方式）
  .\scripts\win\fanbox.ps1 start      # 同上
  .\scripts\win\fanbox.ps1 stop       # 走带 Token 校验的优雅退出接口（刷盘未保存编辑并清理全部 PTY）
  .\scripts\win\fanbox.ps1 stop -Force # 跳过确认弹窗直接刷盘退出
  .\scripts\win\fanbox.ps1 status     # 查看运行状态与双端口健康度
  .\scripts\win\fanbox.ps1 log        # 查看日志（可加 -Follow 实时追踪）
  .\scripts\win\fanbox.ps1 shortcut   # 创建/刷新带 AppUserModelId 的开始菜单快捷方式（保障 Windows 通知可用）
#>
[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet('start', 'stop', 'status', 'log', 'shortcut')]
    [string]$Action = 'start',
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
$LogFile = Join-Path $FanBoxDir 'fanbox.log'
$ErrLogFile = Join-Path $FanBoxDir 'fanbox.err.log'
$Aumid = 'com.fanbox.agy'
$ShortcutPath = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\FanBox.lnk'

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

function Ensure-StartMenuShortcut {
    param([switch]$Quiet)
    if (-not (Test-Path -LiteralPath $ElectronExe)) { return }
    $iconIco = Join-Path $RepoRoot 'build\icon.ico'
    $iconLoc = if (Test-Path -LiteralPath $iconIco) { $iconIco } else { $ElectronExe }
    $argsStr = if ($NoCdp) { '.' } else { '. --remote-debugging-port=9223' }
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
        [FanBoxShortcutHelper]::Create($ShortcutPath, $ElectronExe, $argsStr, $RepoRoot, $iconLoc, $Aumid)
        if (-not $Quiet) { Write-Host "[OK] Start Menu shortcut created with AppUserModelId=$Aumid -> $ShortcutPath" }
    } catch {
        # 降级：仅创建普通快捷方式不阻断启动
        try {
            $ws = New-Object -ComObject WScript.Shell
            $sc = $ws.CreateShortcut($ShortcutPath)
            $sc.TargetPath = $ElectronExe
            $sc.Arguments = $argsStr
            $sc.WorkingDirectory = $RepoRoot
            $sc.Description = 'FanBox - Antigravity (agy) Cockpit'
            $sc.Save()
            if (-not $Quiet) { Write-Host "[WARN] Fallback shortcut created (without AUMID): $($_.Exception.Message)" }
        } catch {}
    }
}

switch ($Action) {
    'shortcut' {
        Ensure-StartMenuShortcut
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
        $rt = Read-RuntimeInfo
        if (-not $rt -or -not $rt.pid -or -not $rt.shutdownToken) {
            Write-Host "FanBox runtime info not found ($RuntimeFile). App may not be running."
            break
        }
        $proc = Get-Process -Id ([int]$rt.pid) -ErrorAction SilentlyContinue
        if (-not $proc) {
            Write-Host "FanBox process (PID=$($rt.pid)) is not running. Cleaning stale runtime.json."
            Remove-Item -LiteralPath $RuntimeFile -Force -ErrorAction SilentlyContinue
            break
        }
        $targetPort = if ($rt.port) { [int]$rt.port } else { $Port }
        $uri = "http://127.0.0.1:$targetPort/api/app/shutdown"
        $headers = @{ 'X-FanBox-Shutdown-Token' = [string]$rt.shutdownToken }
        $body = (@{ force = [bool]$Force } | ConvertTo-Json -Compress)
        try {
            Invoke-RestMethod -Method Post -Uri $uri -Headers $headers -ContentType 'application/json' -Body $body -TimeoutSec 5 | Out-Null
            Write-Host "Graceful shutdown requested for FanBox (PID=$($rt.pid))..."
        } catch {
            Write-Host "[WARN] Shutdown API call failed: $($_.Exception.Message)"
        }
        $deadline = (Get-Date).AddSeconds(8)
        while ((Get-Date) -lt $deadline) {
            if (-not (Get-Process -Id ([int]$rt.pid) -ErrorAction SilentlyContinue)) {
                Write-Host "[OK] FanBox exited cleanly."
                exit 0
            }
            Start-Sleep -Milliseconds 250
        }
        if ($Force) {
            Write-Host "[WARN] Timed out waiting for graceful exit; forcing stop of PID=$($rt.pid)..."
            Stop-Process -Id ([int]$rt.pid) -Force -ErrorAction SilentlyContinue
        } else {
            Write-Host "[INFO] FanBox is still running (may be awaiting your confirmation dialog in window). Pass -Force to force quit."
        }
        break
    }
    'start' {
        if (-not (Test-Path -LiteralPath $ElectronExe)) {
            Write-Error "Electron binary missing at $ElectronExe. Please run npm ci and extract Electron."
            exit 1
        }
        New-Item -ItemType Directory -Path $FanBoxDir -Force | Out-Null
        Clear-PollutedEnv

        # 首次启动自动补齐带 AppUserModelId 的开始菜单快捷方式
        if (-not (Test-Path -LiteralPath $ShortcutPath)) {
            Ensure-StartMenuShortcut -Quiet
        }

        # 检查是否已有实例在运行：直接触发单实例锁聚焦已有窗口，不报错不抢端口
        $rt = Read-RuntimeInfo
        if ($rt -and $rt.pid -and (Get-Process -Id ([int]$rt.pid) -ErrorAction SilentlyContinue) -and (Test-PortReady $Port '/api/health')) {
            Write-Host "FanBox is already running (PID=$($rt.pid)). Focusing existing window..."
            Start-Process -FilePath $ElectronExe -ArgumentList @('.') -WorkingDirectory $RepoRoot -WindowStyle Hidden
            exit 0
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

        # 核验 4567 与 4568 双端口就绪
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
        break
    }
}
