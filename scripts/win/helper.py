#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
FanBox Windows 常驻轻量 Helper（零第三方依赖，仅用 Python 3 标准库 + ctypes）。
通过 stdin/stdout NDJSON 协议提供 4 项原子能力：
  1. sqlite    : 只读 SQLite 查询返回 JSON 行数组（免装 sqlite3.exe，绕开命令行长度/编码限制）
  2. agy_locks : CreateFileW 1ms 筛选活锁 + rstrtmgr.dll 免提权精准取持锁 (pid, startTime)
  3. win_procs : CreateToolhelp32Snapshot + GetProcessTimes + ProcessCommandLineInformation 进程树快照
  4. clip_files: Win32 OpenClipboard + CF_HDROP (15) + DragQueryFileW 读取资源管理器单/多文件列表
"""
import ctypes
import ctypes.wintypes as w
import glob
import json
import os
import sqlite3
import sys
import time
import urllib.parse

# 强制 UTF-8 标准流，避免 Windows 中文环境 CP936 炸码
try:
    sys.stdin.reconfigure(encoding="utf-8", errors="replace")
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

# ---------- Win32 ctypes 定义 ----------
k32 = ctypes.WinDLL("kernel32", use_last_error=True)
ntdll = ctypes.WinDLL("ntdll")
user32 = ctypes.WinDLL("user32", use_last_error=True)
shell32 = ctypes.WinDLL("shell32", use_last_error=True)
try:
    rstrtmgr = ctypes.WinDLL("rstrtmgr")
except Exception:
    rstrtmgr = None

GENERIC_READ = 0x80000000
GENERIC_WRITE = 0x40000000
OPEN_EXISTING = 3
FILE_ATTRIBUTE_NORMAL = 0x80
INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value
ERROR_SHARING_VIOLATION = 32
ERROR_LOCK_VIOLATION = 33
TH32CS_SNAPPROCESS = 0x00000002
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
CF_HDROP = 15

k32.CreateFileW.argtypes = [
    w.LPCWSTR, w.DWORD, w.DWORD, ctypes.c_void_p, w.DWORD, w.DWORD, w.HANDLE
]
k32.CreateFileW.restype = w.HANDLE
k32.CloseHandle.argtypes = [w.HANDLE]
k32.CloseHandle.restype = w.BOOL
k32.OpenProcess.argtypes = [w.DWORD, w.BOOL, w.DWORD]
k32.OpenProcess.restype = w.HANDLE
k32.CreateToolhelp32Snapshot.argtypes = [w.DWORD, w.DWORD]
k32.CreateToolhelp32Snapshot.restype = w.HANDLE
k32.QueryFullProcessImageNameW.argtypes = [
    w.HANDLE, w.DWORD, w.LPWSTR, ctypes.POINTER(w.DWORD)
]
k32.QueryFullProcessImageNameW.restype = w.BOOL

user32.OpenClipboard.argtypes = [w.HWND]
user32.OpenClipboard.restype = w.BOOL
user32.CloseClipboard.argtypes = []
user32.CloseClipboard.restype = w.BOOL
user32.GetClipboardData.argtypes = [w.UINT]
user32.GetClipboardData.restype = w.HANDLE

shell32.DragQueryFileW.argtypes = [w.HANDLE, w.UINT, w.LPWSTR, w.UINT]
shell32.DragQueryFileW.restype = w.UINT


class FILETIME(ctypes.Structure):
    _fields_ = [("dwLowDateTime", w.DWORD), ("dwHighDateTime", w.DWORD)]


class PROCESSENTRY32W(ctypes.Structure):
    _fields_ = [
        ("dwSize", w.DWORD),
        ("cntUsage", w.DWORD),
        ("th32ProcessID", w.DWORD),
        ("th32DefaultHeapID", ctypes.c_void_p),
        ("th32ModuleID", w.DWORD),
        ("cntThreads", w.DWORD),
        ("th32ParentProcessID", w.DWORD),
        ("pcPriClassBase", ctypes.c_long),
        ("dwFlags", w.DWORD),
        ("szExeFile", w.WCHAR * 260),
    ]


class UNICODE_STRING(ctypes.Structure):
    _fields_ = [
        ("Length", w.USHORT),
        ("MaximumLength", w.USHORT),
        ("Buffer", w.LPWSTR),
    ]


class RM_UNIQUE_PROCESS(ctypes.Structure):
    _fields_ = [("dwProcessId", w.DWORD), ("ProcessStartTime", FILETIME)]


class RM_PROCESS_INFO(ctypes.Structure):
    _fields_ = [
        ("Process", RM_UNIQUE_PROCESS),
        ("strAppName", w.WCHAR * 256),
        ("strServiceShortName", w.WCHAR * 64),
        ("ApplicationType", w.DWORD),
        ("AppStatus", w.ULONG),
        ("TSSessionId", w.DWORD),
        ("bRestartable", w.BOOL),
    ]


k32.Process32FirstW.argtypes = [w.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
k32.Process32FirstW.restype = w.BOOL
k32.Process32NextW.argtypes = [w.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
k32.Process32NextW.restype = w.BOOL
k32.GetProcessTimes.argtypes = [
    w.HANDLE,
    ctypes.POINTER(FILETIME),
    ctypes.POINTER(FILETIME),
    ctypes.POINTER(FILETIME),
    ctypes.POINTER(FILETIME),
]
k32.GetProcessTimes.restype = w.BOOL

# ---------- 辅助函数 ----------
_lock_owner_cache = {}  # convId -> { pid, startTime, appName }


def filetime_to_int(ft):
    return (int(ft.dwHighDateTime) << 32) | int(ft.dwLowDateTime)


def get_proc_start_time_and_exe(pid):
    if not pid or pid <= 0:
        return 0, ""
    h = k32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
    if not h:
        return 0, ""
    try:
        ct, et, kt, ut = FILETIME(), FILETIME(), FILETIME(), FILETIME()
        st = 0
        if k32.GetProcessTimes(
            h, ctypes.byref(ct), ctypes.byref(et), ctypes.byref(kt), ctypes.byref(ut)
        ):
            st = filetime_to_int(ct)
        buf = ctypes.create_unicode_buffer(520)
        sz = w.DWORD(len(buf))
        exe = ""
        if k32.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(sz)):
            exe = os.path.basename(buf.value)
        return st, exe
    finally:
        k32.CloseHandle(h)


def get_proc_cmdline(pid):
    if not pid or pid <= 0:
        return ""
    h = k32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
    if not h:
        return ""
    try:
        need = w.ULONG(0)
        # ProcessCommandLineInformation = 60
        ntdll.NtQueryInformationProcess(h, 60, None, 0, ctypes.byref(need))
        if need.value <= 0 or need.value > 65536:
            return ""
        buf = ctypes.create_string_buffer(need.value)
        rc = ntdll.NtQueryInformationProcess(h, 60, buf, need.value, ctypes.byref(need))
        if rc != 0:
            return ""
        us = UNICODE_STRING.from_buffer_copy(buf)
        if not us.Buffer or us.Length <= 0:
            return ""
        return us.Buffer[: us.Length // 2]
    except Exception:
        return ""
    finally:
        k32.CloseHandle(h)


def is_file_exclusively_locked(fp):
    """尝试以 dwShareMode=0 独占打开；返回 True 表示被其它进程占用（活锁）。只探不改，成功立即关闭。"""
    ctypes.set_last_error(0)
    h = k32.CreateFileW(
        fp,
        GENERIC_READ | GENERIC_WRITE,
        0,
        None,
        OPEN_EXISTING,
        FILE_ATTRIBUTE_NORMAL,
        None,
    )
    if h == INVALID_HANDLE_VALUE or not h:
        err = ctypes.get_last_error()
        return err in (ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION)
    k32.CloseHandle(h)
    return False


def query_lock_owner_rm(fp, prefer_substr="agy"):
    """通过 Restart Manager API 查询持锁进程（免管理员权限），返回 (pid, startTime, appName)。"""
    if rstrtmgr is None:
        return 0, 0, ""
    session = ctypes.c_uint32(0)
    key = ctypes.create_unicode_buffer(64)
    if rstrtmgr.RmStartSession(ctypes.byref(session), 0, key) != 0:
        return 0, 0, ""
    try:
        arr = (w.LPCWSTR * 1)(fp)
        if rstrtmgr.RmRegisterResources(session, 1, arr, 0, None, 0, None) != 0:
            return 0, 0, ""
        needed = w.UINT(0)
        count = w.UINT(0)
        reason = w.DWORD(0)
        rc = rstrtmgr.RmGetList(
            session, ctypes.byref(needed), ctypes.byref(count), None, ctypes.byref(reason)
        )
        if rc == 234 and needed.value > 0:  # ERROR_MORE_DATA
            buf = (RM_PROCESS_INFO * needed.value)()
            count.value = needed.value
            rc2 = rstrtmgr.RmGetList(
                session, ctypes.byref(needed), ctypes.byref(count), buf, ctypes.byref(reason)
            )
            if rc2 == 0 and count.value > 0:
                # 优先挑名字含目标引擎名的进程（agy / codex）
                want = (prefer_substr or "agy").lower()
                best = buf[0]
                for i in range(count.value):
                    if want in (buf[i].strAppName or "").lower():
                        best = buf[i]
                        break
                pid = int(best.Process.dwProcessId)
                st = filetime_to_int(best.Process.ProcessStartTime)
                return pid, st, str(best.strAppName or "")
        return 0, 0, ""
    finally:
        rstrtmgr.RmEndSession(session)


# ---------- 4 项原子操作 ----------
def op_sqlite(req):
    db_path = str(req.get("db") or "")
    sql = str(req.get("sql") or "")
    if not db_path or not sql:
        return []
    norm = os.path.abspath(db_path).replace("\\", "/")
    if not norm.startswith("/"):
        norm = "/" + norm
    uri = "file:" + urllib.parse.quote(norm, safe="/:") + "?mode=ro"
    conn = sqlite3.connect(uri, uri=True, timeout=1.5)
    try:
        conn.row_factory = sqlite3.Row
        cur = conn.execute(sql)
        rows = []
        for r in cur.fetchall():
            d = {}
            for k in r.keys():
                v = r[k]
                if isinstance(v, (bytes, bytearray)):
                    v = v.hex()
                d[k] = v
            rows.append(d)
        return rows
    finally:
        conn.close()


def op_agy_locks(req):
    presence_dir = str(req.get("dir") or "")
    force_rm = bool(req.get("forceRm"))
    expect_exe = str(req.get("exe") or "agy.exe").lower()
    prefer_sub = expect_exe[:-4] if expect_exe.endswith(".exe") else expect_exe
    cache_prefix = presence_dir.lower() + "::"
    if not presence_dir or not os.path.isdir(presence_dir):
        for k in list(_lock_owner_cache.keys()):
            if k.startswith(cache_prefix):
                _lock_owner_cache.pop(k, None)
        return {}
    result = {}
    alive_keys = set()
    try:
        entries = os.listdir(presence_dir)
    except Exception:
        return {}
    for name in entries:
        if not name.endswith(".lock"):
            continue
        conv_id = name[:-5]
        if len(conv_id) < 8:
            continue
        fp = os.path.join(presence_dir, name)
        if not is_file_exclusively_locked(fp):
            continue
        ckey = cache_prefix + conv_id
        alive_keys.add(ckey)
        cached = _lock_owner_cache.get(ckey)
        if cached and not force_rm and cached.get("pid"):
            st, exe = get_proc_start_time_and_exe(cached["pid"])
            if st and st == cached.get("startTime") and exe.lower() == expect_exe:
                result[conv_id] = {
                    "pid": cached["pid"],
                    "startTime": str(st),
                    "appName": cached.get("appName") or exe,
                    "locked": True,
                }
                continue
        pid, st, app = query_lock_owner_rm(fp, prefer_sub)
        if pid and not st:
            st, _ = get_proc_start_time_and_exe(pid)
        info = {
            "pid": pid,
            "startTime": str(st) if st else "",
            "appName": app,
            "locked": True,
        }
        if pid:
            _lock_owner_cache[ckey] = {"pid": pid, "startTime": st, "appName": app}
        result[conv_id] = info
    # 清理当前目录已失效锁的缓存
    for k in list(_lock_owner_cache.keys()):
        if k.startswith(cache_prefix) and k not in alive_keys:
            _lock_owner_cache.pop(k, None)
    return result


def op_win_procs(_req):
    snap = k32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    if snap == INVALID_HANDLE_VALUE or not snap:
        raise RuntimeError("CreateToolhelp32Snapshot failed")
    parents = {}
    agys = []
    codexs = []
    try:
        pe = PROCESSENTRY32W()
        pe.dwSize = ctypes.sizeof(pe)
        if k32.Process32FirstW(snap, ctypes.byref(pe)):
            while True:
                pid = int(pe.th32ProcessID)
                ppid = int(pe.th32ParentProcessID)
                exe = str(pe.szExeFile or "")
                low = exe.lower()
                parents[str(pid)] = ppid
                if low == "agy.exe" or low == "codex.exe":
                    st, _ = get_proc_start_time_and_exe(pid)
                    rec = {
                        "pid": pid,
                        "ppid": ppid,
                        "startTime": str(st) if st else "",
                        "cmdline": get_proc_cmdline(pid),
                    }
                    if low == "agy.exe":
                        agys.append(rec)
                    else:
                        codexs.append(rec)
                if not k32.Process32NextW(snap, ctypes.byref(pe)):
                    break
    finally:
        k32.CloseHandle(snap)
    return {"parents": parents, "agys": agys, "codexs": codexs, "ts": int(time.time() * 1000)}


def op_clip_files(_req):
    opened = False
    for _ in range(4):
        if user32.OpenClipboard(None):
            opened = True
            break
        time.sleep(0.01)
    if not opened:
        return []
    try:
        hdrop = user32.GetClipboardData(CF_HDROP)
        if not hdrop:
            return []
        count = shell32.DragQueryFileW(hdrop, 0xFFFFFFFF, None, 0)
        if not count or count > 200:
            return []
        files = []
        for i in range(count):
            nlen = shell32.DragQueryFileW(hdrop, i, None, 0)
            if nlen <= 0 or nlen > 32767:
                continue
            buf = ctypes.create_unicode_buffer(nlen + 1)
            shell32.DragQueryFileW(hdrop, i, buf, nlen + 1)
            if buf.value:
                files.append(buf.value)
        return files
    finally:
        user32.CloseClipboard()


OPS = {
    "ping": lambda _r: {"pong": True, "pid": os.getpid()},
    "sqlite": op_sqlite,
    "agy_locks": op_agy_locks,
    "win_procs": op_win_procs,
    "clip_files": op_clip_files,
}


def main():
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            op = req.get("op")
            fn = OPS.get(op)
            if fn is None:
                resp = {"id": req_id, "ok": False, "error": f"unknown op: {op}"}
            else:
                data = fn(req)
                resp = {"id": req_id, "ok": True, "data": data}
        except Exception as e:
            resp = {"id": req_id, "ok": False, "error": str(e)}
        sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
