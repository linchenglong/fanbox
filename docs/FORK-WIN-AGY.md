# FanBox Windows 版（`agy + codex` 双引擎驾驶舱）技术方案与落地说明

> 状态：**已落地并合入主干 `master`**（`cockpit-p1-v1.13.0`，`34a75a9`，2026-12-12；初版规划按纯 `agy` 起步，合入前已在 `9208491` 扩展支持 Windows `codex` 双引擎、美区出口门禁、记事本级输入编辑与 WebGL 视觉修复）。  
> 目标用户：个人自用（Windows 11 Build 26200 真机，原生直跑 `agy.exe` 与 `codex.exe`，同仓源码运行，安全策略按个人自用务实从简）。  
> 架构铁律：**同仓跨平台适配 + Windows 极简模式开关（`agyOnly`）**，不另起分叉新仓；保持持续吃上游更新能力与 Mac 四引擎版零回归。

---

## 一、需求定义与实际落地范围

### 1.1 产品定位与核心原则

1. **Windows 聚焦 `agy + codex` 双引擎**：`agyOnly` 模式（`win32` 默认开启）仅保留 Antigravity CLI（`agy`）与 OpenAI Codex CLI（`codex`）双引擎；Claude Code / Devin / 微信 ClawBot / 终端录像 / FanBox 自带 `cron.json` 调度器在界面与后端运行时双层关闭，既不显示也不后台偷跑。
2. **同仓继承 Mac 全部打磨成果**：右侧文件预览（Markdown/Prompt XML/Monaco/Office 三件套）、WebGL 12 槽位 LRU、20k 缓冲搜索、复制净化、防吞行、记事本级输入编辑、Tab 分组与重启恢复等能力全部复用，并补齐 Windows 平台适配与视觉修复。
3. **运行形态：原生 Windows 直跑 `agy.exe` / `codex.exe`**（不走 WSL2，不维护 WSL2 兼容层）。

### 1.2 功能需求清单（FR）

| 编号 | 模块 | 落地明细 |
|---|---|---|
| **FR-01** | **左侧边栏** | ① 保留全局文件搜索入口（`Ctrl+K` / 终端内 `Ctrl+Shift+P`）；<br>② 保留精简版「快速入口 / 收藏」（支持 `config.json` `customRoots` 置顶与快捷目录新建即启动，剥离 `\\?\` 扩展前缀防同名项目分裂）；<br>③ **Agent 项目**在 `agyOnly` 下扫描展示 `agy + codex` 双引擎会话（单项目上限 50 条、近 30 天最多 50 个项目，活会话白名单保送，过滤子代理与无头 `exec`）；<br>④ 项目行 hover `＋` 支持新建 `agy` / `codex` 会话；<br>⑤ 会话点击：已在 FanBox 打开 → 切到对应 Tab；未开 → 新 Tab 自动续接（记忆非默认 `--model`）；<br>⑥ 会话 `⋯`/右键支持**重命名**、**置顶**（📌 置顶组排最前）；<br>⑦ 保留侧栏折叠（`Ctrl+B`）、宽窄拖拽、左下角 4 套皮肤快捷切换；<br>⑧ 隐藏并停用：Skills 透视、FanBox 自带定时任务（`cron.json`）、Agent 用量、离开电脑（电源开关）。 |
| **FR-02** | **顶栏与右上角按钮** | ① Tab 标题 = 会话名（自定义名 > 首条摘要），带 `agy` / `codex` 引擎图标与四态状态灯；<br>② 支持 Tab 拖拽排序、右键移入/新建/管理 **Tab 分组**（收拢为分组 Tab + 聚合状态灯 + 单击下拉浮层）；<br>③ 终端栏（`.term-head`）右上角保留 **4 个按钮**：`⚙ 设置`、`🔍 搜索`、`🔔 喇叭（提示音与系统通知免打扰开关）`、`＋ 新终端`（微信/录像/跟随/分栏/铺满/关闭终端隐藏）；<br>④ 窗口最上缘 `#topbar` 适配 Windows 原生右上角控制按钮（最小化/最大化/关闭），不浪费 `.term-head` 的 Tab 空间，拖动与点击区零冲突。 |
| **FR-03** | **四态状态灯** | 保留四态颜色语义与呼吸动效：<br>- **蓝（`running`）**：正在执行/生成；<br>- **橙（`waiting`）**：等待审批确认（`step_status = 9` 等）；<br>- **紫（`background`）**：后台任务/定时任务运行中（`not_fully_idle`）；<br>- **绿（`done`）**：打开且空闲完成；<br>- **灰（未打开）**：会话未运行，文字置灰。<br>监听 `agy` DB/WAL/锁变更 + `maxWait` 聚合推送经 `GET /api/session-events`（SSE）将变灯延迟缩短至 **~1 秒级**，并作为已绑定会话 Tab 的**唯一**提示音/系统通知触发源（消除双响，静音同步屏蔽系统通知）。 |
| **FR-04** | **终端文字渲染与可调性** | ① `agy` 保持舒适阅读排版（`lineHeight: 1.42` + 垫图 28% 柔暗内阴影）；`codex` 在 `applyAgentStyle` 中切回 `1.2` 行高并经 `patchWebglBg` 收敛三行灰砖用户消息条、修复 WebGL 透明垫图下 `dim`/`italic` 纯黑补丁；<br>② 设置面板支持字体下拉实时切换（Windows 默认 `Cascadia Mono` / `Consolas`）、字号（9–32 + `Ctrl+=/-/0` 缩放）、字重（默认 500）、滚轮速度（1–15x）、WebGL 硬件加速开关、复制净化开关、防吞行守卫开关；<br>③ 保留 WebGL 零泄漏回收、`MAX_WEBGL=12` LRU 按需挂载与上下文丢失自动自愈；<br>④ 保留 20,000 行大缓冲，并按 Windows ConPTY 透传 `windowsPty` 选项防止窗口缩放丢回滚行。 |
| **FR-05** | **终端输入与复制手感** | ① **统一记事本级输入编辑**：覆盖 `agy`/`codex` 多行框与 PowerShell 裸 shell，`Ctrl+A`/`X`/`Z`/`Y`/`Shift+Z`、`Shift+方向键/Home/End` 扩选、划词删除、直接打字/IME/粘贴替换、右键剪切，且输入区划选不覆写系统剪贴板；<br>② **复制自动清理**（四路全覆盖：划词自动复制 / `Ctrl+C` 有选区 / 右键复制 / 菜单复制）：去行尾填充空格、剥离 `agy` 2/4 格外壳顶格、还原屏宽硬折行；右键保留「复制原文」逃生口；<br>③ **`agy` 内联多行输入防吞行守卫**（加独立开关，自动排除 `codex`）；<br>④ **光标与中文输入法防跳动保护**（屏蔽非标准制表位 + 同步输出锁 IME 锚点）；<br>⑤ **输入框 `↑/↓` 边界移动 & 鼠标点击落光标**、`Shift+Enter` / `Ctrl+Enter` 换行（严格避开 IME 组合输入态）；<br>⑥ **粘贴截图 / 资源管理器复制文件（`CF_HDROP`） / 拖入文件或文件夹**自动落盘或插入路径（锁定触发瞬间的目标 Tab，防切 Tab 粘错窗口）；<br>⑦ 终端右键菜单（剪切 / 复制 / 复制原文 / 复制路径 / 复制链接 / 粘贴）；点击 `http(s)://` 链接唤起 Windows 默认浏览器。 |
| **FR-06** | **皮肤自定义** | 4 套内置配色（档案 / 终端 Volt / 索引 / 蓝莓 Adeberry）随时切换 + 设置面板随时选本地图片作背景垫图 + 蒙版透明度滑杆（0–95%）+ 一键清除。 |
| **FR-07** | **右侧文件预览区** | 完整保留驾驶舱按 Tab 隔离的右侧预览：<br>① 默认**悬浮抽屉**（零终端宽度重排、零重绘，修复冷启抽屉残留），顶栏支持**单次固定并排**（关闭即复位悬浮），跨骑分隔条拖宽记忆；<br>② 支持终端内点击 Windows 绝对路径（`C:\...` / `D:\...` / UNC `\\server\share\...`）、相对路径（通过 PowerShell OSC 7/9;9 追踪真实 `cwd` 防预览错文件）、裸文件名、`file:///C:/...`、OSC 8 超链接（含 `0x9C` 中文截断兜底修复）及 `:line` / `#Lline` 跳行；<br>③ 完整预览能力：Markdown（DOMPurify 禁 `<style>`/`<link>` + Prompt 自定义 XML 标签卡片 + Milkdown/源码切换 + 自动保存）、HTML 隔离预览（严格校验 Origin 端口隔离 4568→4567 写越权）、Monaco 代码编辑、图片灯箱、PDF、CSV/TSV、**Office 三件套**（`.xlsx` 多 Sheet / `.docx` 富文本含图 / `.pptx` LibreOffice PDF 或卡片流）；<br>④ 预览区划选文字一键「甩回终端」；顶栏「打开 / 编辑器打开」成功后自动收起右侧预览，「在资源管理器显示」保留预览。 |
| **FR-08** | **防双开（尽力而为，绝不猜绑）** | ① FanBox 内部已打开/正在拉起的会话：主进程原子占位，**100% 精准防重与跳转**（包括连点双击并发），修复已关闭会话点击自锁；<br>② 外部终端打开的 `agy`/`codex` 会话：靠常驻 Helper 锁探活 + `rstrtmgr.dll` PID 识别为 `external` 并拦截提示；探测失败标记 `unknown`（绝不盲目当成关闭）。 |
| **FR-09** | **Tab 内搜索** | 保留单 Tab（`Ctrl+F`）与跨全部已开 Tab（`Ctrl+Shift+F`）的 20,000 行缓冲分帧搜索、大小写切换、`Ctrl+G`/`F3`/回车顺序跳转、CJK 精准双层高亮与静默选区保护（不污染剪贴板）。 |
| **FR-10** | **重启恢复与定时任务** | ① 重启后原位恢复最多 50 个 Tab（`agyOnly` 仅恢复 `agy`/`codex` 与裸 shell，不破坏其他引擎历史配置），后台 Tab 延迟挂 WebGL；仅确认会话未在外部打开时绑定续接；<br>② 保留 `agy` 运行中定时任务（Cron / Timer）的运行期快照与重启顶部悬浮一键错峰重挂条（静默过滤已过期任务、按进程代次绑定、前置查询失败不盲发、确认落库后再清队列）。 |
| **FR-11** | **Windows 桌面保护、图标与通知** | ① **关窗防误杀 + 安全落盘**：点击 Windows 右上角 `✕` 时，若仍有活终端会话在跑，弹窗确认「取消 / 退出」；确认退出后先 flush 未保存编辑与最新快照，再统一释放全部 PTY；<br>② **单实例锁与多尺寸图标**：重复启动聚焦已有窗口，绝不双开抢 `4567`/`4568` 端口；仓库内提供 `build/icon.ico` 多尺寸应用图标与开始菜单/桌面快捷方式；<br>③ **Windows 原生通知**：配置 `AppUserModelId`（`com.fanbox.agy`），由主进程对权威状态迁移统一发一次通知，点通知拉前台并切到对应 `sid` 的活 Tab。 |
| **FR-12** | **Windows 启动器、直调封装与美区出口门禁** | ① `scripts/win/agy-init.ps1`：放弃 `.cmd` 批处理透传，以 PowerShell 函数原生直调 `agy.exe`（`--dangerously-skip-permissions`）与 `codex.exe`（`--no-daemon --no-alt-screen --dangerously-bypass-approvals-and-sandbox`），管理子命令自动豁免；<br>② `scripts/win/us-proxy-guard.ps1`：动态探测 Clash Verge Rev `mixed-port` 与 TUN 状态，经 `cdn-cgi/trace` 核验 `loc=US` 的 Fail-Closed 门禁，非美区拦截并每 2s 自动复测（`FANBOX_SKIP_PROXY_GUARD=1` 可临时跳过）；<br>③ `scripts/win/fanbox.ps1`：提供 `start`/`stop`/`restart`/`status`/`log`/`shortcut`/`install-cmd` 全局 `fanbox` 命令，含双端口核验与优雅退出。 |

### 1.3 明确不做清单（Out of Scope）

- 不适配 Claude Code / Devin 侧栏与进程探活（代码保留在非 `agyOnly` 分支，Mac 四引擎版零回归）。
- 不做 `.exe` NSIS 商业签名安装包与自动更新器（个人自用直接源码运行）。
- 不做 Windows 微信 ClawBot、合盖不休眠、截图直通车监听、终端录像默认录制与 MP4/GIF 导出。
- 不做需要管理员提权或内核驱动的句柄扫描（如 Sysinternals `handle.exe`）。

---

## 二、技术方案详细设计（经源码对抗审查修订）

### 2.1 模式控制：Windows 极简驾驶舱（`agyOnly`）前后端双层隔离

- **启动解析顺序**：在 `electron/main.js` 单实例锁通过后、启动后端与调度器**之前**，先同步读取 `~/.fanbox/config.json` 确定 `agyOnlyMode`（默认值：`process.platform === 'win32' ? true : false`）；`electron/preload.js` 经同步 IPC `env:init` 获取平台、`windowsBuild` 与 `agyOnly`（兼容 Electron 33 preload 沙箱，不直接 `require('os')`）。
- **后端行为（`agyOnly === true`）**：
  - **禁止启动非目标后台副作用**：跳过 `server.js` 的 `cron.json` 结算写盘与 20s 定时执行器；关闭 `electron/main.js` 默认 `.cast` 终端录制（保留 `FANBOX_RECORD=1` 按需开启）。
  - `agentProjects()` / `agentSessions()` 跳过 Claude / Devin 扫描与探活，仅扫 `agy + codex` 双引擎链路。
- **前端行为（`.agy-only`）**：
  - CSS 隐藏左侧 `#skills-entry`、`#cron-entry`、`#usage-sec`、`#power-sec`，隐藏 `.term-head` 里的 `#term-wechat`、`#file-follow`、`#term-max`、`#term-dock`、`#term-replay`、`#term-close`；仅露 `#agent-config`、`#term-search-btn`、`#term-mute`、`#term-newtab`。
  - `#agent-config` 设置弹窗展示：WebGL 开关、字体下拉/字号/字重、皮肤垫图与蒙版、滚轮速度、复制清理开关、防吞行守卫开关、回合存档清理。
  - **快照无损兼容**：`restore()` 在 `agyOnly` 下仅消费 `agy` / `codex` / 裸 shell 记录（缺 `agent` 字段不回退 `'claude'`），同时不覆盖清除用户配置里的其他引擎历史设置。

---

### 2.2 SQLite 读取 & 独占锁探活：常驻 Python Helper 零编译方案（真机实测升级）

- **真机实测利好**：目标机已预装 **Python 3.12**（内置 `sqlite3` 与 `ctypes`），且实测证实活着的 `agy.exe` 对 `presence\<uuid>.lock` 持有 **Windows 排他文件锁**（`FileShare.None` 打开抛共享冲突异常，`locked=True`）。
- **最优实现（零新增 npm 依赖、免装 `sqlite3.exe`、延迟从 ~50ms 降到 `<2ms`）**：
  - 在 Windows 上由 `server.js` 懒启动 **1 个常驻轻量 Python Helper 子进程**（内联脚本经 stdin/stdout NDJSON 通信，`windowsHide: true`，闲置/崩溃自动重启、退出时 `will-quit` 回收）：
    1. **SQLite 只读查询**：直接用 Python 标准库 `sqlite3.connect('file:' + path + '?mode=ro', uri=True, timeout=1.5)` 执行 SQL 返回 JSON，彻底绕开 Windows 32KB 命令行上限、中文编码坑与反复 `CreateProcess` 开销；遇到 `SQLITE_BUSY`/错误保留上次内存缓存不误清空；
    2. **1ms 级批量锁文件探活**：在同一个常驻 Helper 内用 `ctypes.windll.kernel32.CreateFileW(path, GENERIC_READ|GENERIC_WRITE, 0, None, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, None)` 批量扫描 `presence\*.lock`（只探不改、立即 `CloseHandle`），**1ms 精准拿到全机所有活着的 `agy` 会话 ID 集合（含裸敲 `agy` 与外部终端开的 `agy`）**！
  - **兜底兼容**：若某台 Windows 机无 Python 但装了 `sqlite3.exe`（≥3.33.0），自动回退走 `sqlite3.exe -readonly -json`（stdin 传 SQL，并发上限 4）；macOS 保持原生 `/usr/bin/sqlite3` 零改动。

---

### 2.3 探活、代次状态机、防重闭环与 ~1 秒级推送

#### (1) 主进程权威进程代次表（解决「猜绑错乱」与「同 Tab 换代不摘标」）

- 在 [electron/main.js](file:///Users/linchenglong/work/Claude/Program/FanBox/electron/main.js) 建立 `tabSessionRegistry`（经同进程 `global.__fanboxPty` 共享给 `server.js`），每张 Tab 维护精确代次记录：
  ```js
  // tabId -> {
  //   ptyPid, startCwd, liveCwd,
  //   sid,              // 已确权会话 ID 或 null
  //   claimSource,      // 'explicit' | 'cmdline' | 'lock' | 'unique-new' | null
  //   agyPid,           // 绑定时的 agy.exe PID
  //   agyCreatedAt,     // Win32_Process.CreationDate（防 PID 复用）
  //   openingSid,       // 正在拉起中的原子占位 SID（防连点双开）
  // }
  ```
- **Windows 进程树单飞快照器（5s TTL + 单飞去重 + 过期丢弃）**：
  - 任何时刻全局最多跑 **1 个** 进程查询（`sessionHost()` 不再绕过单飞并发轰炸）；一次查询拿到所有 `agy.exe` 的 `(ProcessId, ParentProcessId, CreationDate, CommandLine)` 及其父进程链。
  - **进程换代精确核销**：若 Tab 原绑定的 `(agyPid, agyCreatedAt)` 已消失，即使同 Tab 子树出现了新的 `(newPid, newCreatedAt)`，也**立刻核销旧 `sid`**；若新进程带 `--conversation <newSid>`，直接在原 Tab 原地接力换绑（不经过 `sessionAgent = null`，零 WebGL 拆装）。
- **裸启动（点击 `＋` 或手动敲 `agy`）认领硬规则（宁缺勿错）**：
  - 优先路径（经真机探路确认后采用）：若 `agy.exe` 支持显式回执或可确权 PID↔SID 映射，走确定性绑定；
  - 降级路径（无进程级 SID 证据时）：仅在同时满足 **① 该 Tab PTY 子树存在新代次未绑定 `agy.exe`；② 同项目目录全机仅此 1 个未绑定裸 `agy` Tab；③ 该目录新活跃会话唯一且时间吻合** 时才执行认领；**存在任何多 Tab / 外部同目录歧义时保持 `sid = null`（未识别），严禁猜绑！**

#### (2) 双击、重启恢复与定时任务重挂的共享防重闭环

- **探活四态**：`/api/session-host` 统一返回 `state: 'local' | 'external' | 'closed' | 'unknown'`（超时/查询异常一律返 `'unknown'`，绝不伪装成 `'closed'`）。
- **防连点双开**：点击侧栏打开会话走主进程 `claimOpen(sid)` 原子占位（在首个 `await` 前加锁），同 `sid` 的并发点击直接复用或等待，彻底堵死 `openSession` 双击双开竞态。
- **重启恢复（`term.restore`）**：先查探活四态，再决定是否建 Tab 与绑定 `sid`：
  - `closed` → 建 Tab、原子占位、绑定 `sid` 并拉起续接；
  - `external` / `unknown` → **绝不给空 shell 贴该 `sid`**，保留在待处理列表提示用户手动接管，防止空 Tab 被侧栏误跳转。
- **定时任务重挂（`syncSessionSchedules`）**：
  - 发送前复查 `/api/session-schedules` 若失败 → **中止该条重挂并保留在顶部确认条**（不盲发）；
  - 校验目标 Tab 的 `(agyPid, agyCreatedAt)` 未换代才下发；
  - 下发指令后**不立即从待重挂队列删除**，等待 3–8s 内 SQLite 出现新 `step_type=132, status=2` 记录确认已挂上后再移出队列，超时未确认则保留可重试标记。

#### (3) ~1 秒级实时变灯（`fs.watch` + `maxWait` 聚合 + 单连接 SSE）

- **防饿死聚合**：监听 `AGY_HOME` 与 `AGY_CONV_DIR` 的 `.db`/`.db-wal` 变动，采用 **debounce 300ms + maxWait 1000ms** 策略——流式持续写入期间每 1 秒必推送一次，绝不会被无限重置饿死。
- **Watcher 健壮性**：所有 `fs.watch` 实例必须绑定 `watcher.on('error', ...)` 防止目录重建/删除导致未捕获异常崩进程，并带退避自动重挂。
- **单连接 SSE + 按 SID 增量刷新**：
  - 新增 `GET /api/session-events`，单窗口共用 **1 条** SSE 长连接（`res.on('close')` 立即注销订阅，避免占满 HTTP/1.1 6 连接池）；
  - 首连/重连发全量快照信号；常规推送仅携带脏 `convIds`，后端/前端按 `convIds` 局部更新状态灯与活跃时间，不每次重刷全量 50 项目；原 15s 轮询降频为 30s 兜底心跳。

---

### 2.4 Windows 路径、URL、预览安全边界与 `cwd` 追踪

1. **预览源边界（按个人自用务实从简，只做 2 处低成本加固，不搞复杂鉴权体系）**：
   - `server.js` `originAllowed(req)` 补上端口校验（拒绝来自 `PREVIEW_PORT` 4568 的跨域 POST，防偶尔打开外部下载 HTML 误触本机接口；不额外引入复杂鉴权体系）；
   - `server.js` `previewPathAllowed(file)` 在 `win32` 下按个人自用放开多盘访问（允许 `C:\`/`D:\`/`E:\` 等本机磁盘及 `AGY_BRAIN_DIR` artifacts，用 `realpath` 过滤 `C:\Windows` 与 `.ssh`/`.env` 等敏感目录/文件）。
2. **统一三套路径编解码，消灭盘符根与 UNC 坑**：
   - 前端（`public/app.js`）：
     - 修复 `dirOf('C:\\a.md')` → 返回 `'C:\\'`（而非驱动器相对路径 `'C:'`），并经 `stripWinExtPrefix` 剥离 `\\?\` / `\\.\` 扩展路径前缀；
     - 保留 UNC 路径 `\\server\share\...` 的共享根（面包屑与 `oscLinkHandler` 保留 authority 主机名）；
     - 统一 `toFsUrlPath(abs)` 与 `isAbsPath(p)`（同时认 `/`、`C:\`、`\\server\share`），打通 `fsUrl()`、MD 本地图片兜底与终端背景垫图（垫图直接走 4567 `/api/raw?path=` 绕开 4568 路径限制）；
   - 后端（`server.js`）：
     - 新增 `normFsPath(p)` 统一盘符大写（`C:\...`）、保留根斜杠、去多余尾斜杠；`isValidProjectCwd` 排除 `normFsPath(os.tmpdir())` 与 `HOME`；
     - `/fs/` 解码统一走 `decodeFsRoutePath` 并包在 `try/catch` 中（防畸形 `%` 崩 4568 服务），并在 `win32` 剥去 `/C:/...` 的前导 `/`；
     - 终端点击路径正则补充 Windows 盘符与 UNC 路径，行号 `:line` 提取跳过盘符冒号 `C:`，OSC 8 `locateTruncatedPath` 统一兼容 `/` 与 `\`；模糊命中多个同名文件时弹出候选列表而非静默盲开。
3. **PowerShell 实时 `cwd` 追踪（解决 `cd` 后点相对路径预览错文件）**：
   - Windows 无 `lsof`，`electron/main.js` 的 `termCwdByPid` 在 `win32` 不可用；
   - 改为在 FanBox 启动 PowerShell 时注入轻量 prompt 钩子输出 **OSC 9;9（Windows Terminal 标准 CWD 序列）或 OSC 7**，前端 xterm 注册 `parser.registerOscHandler(9, ...)` / `registerOscHandler(7, ...)` 实时更新 `sess.cwd`（零子进程开销、毫秒级同步，`cd` 后点相对路径 100% 指向真实当前目录）。

---

### 2.5 窗口顶栏、统一安全退出、单实例与 Windows 通知

1. **单实例锁顺序修复**：
   - [electron/main.js](file:///Users/linchenglong/work/Claude/Program/FanBox/electron/main.js) 文件最顶部先执行 `if (!app.requestSingleInstanceLock()) { app.quit(); return; }`，**锁通过后才 `require('../server.js')`**；主实例在 `second-instance` 回调中唤醒聚焦窗口，启动时核验 `4567` 与 `4568` 双端口就绪。
2. **顶栏与 Windows 控制区布局纠错**：
   - 核实 DOM 结构：`#topbar` 位于窗口最上缘，`.term-head` 在其下方。
   - `win32` 下 `BrowserWindow` 启用 `titleBarStyle: 'hidden'` + `titleBarOverlay`（随主题动态调用 `win.setTitleBarOverlay` 更新图标色，去掉 Mac 专属 `vibrancy` 与 `hiddenInset`）；
   - CSS 在 `html.win32` 下：**去掉** `#app.sidebar-collapsed #topbar { padding-left: 80px; }`，改为给 **`#topbar` 右侧**按 `titleBarOverlay` 实际宽度（`env(titlebar-area-width)` / `140px` 兜底）留出避让区并显式划分 `drag` / `no-drag`，**不占用 `.term-head` 的 Tab 栏宽度**！
3. **统一优雅退出流（防误杀 + 防丢最后 800ms 编辑 + 必清 PTY）**：
   - 统一入口覆盖：点右上角 `✕`（`win.on('close')`）、菜单退出（`before-quit`）、以及 `fanbox.ps1 stop`（调用本机带 token 校验的优雅退出接口，不靠粗暴按端口 `taskkill`）。
   - 退出顺序状态机：
     1. 若 `terminals.size > 0` 且未确认 → 弹窗确认「取消 / 退出」（默认焦点「取消」，取消则中止）；
     2. 确认退出后进入 `isShuttingDown` 锁，通知渲染层执行 `autosaveFlush()`（落盘最后 800ms 未保存 Markdown/代码编辑）+ `persistTabs()` + `syncSessionSchedules()`，等待回执（上限 2s 超时兜底）；
     3. 收到回执或超时后，在 **`will-quit`（而非仅 `window-all-closed`）** 显式 `kill()` 全部 PTY 进程树并关闭全部 watcher，再退出进程。
4. **Windows 系统通知与唯一响铃源**：
   - 启动时调用 `app.setAppUserModelId('com.fanbox.agy')`，配套启动脚本首次运行自动在 `%APPDATA%\Microsoft\Windows\Start Menu\Programs\` 建带同 AUMID 的快捷方式（确保裸跑 `electron .` 也能稳定弹出 Windows 通知中心气泡）；
   - 通知由主进程 Electron `new Notification()` 发出，点击按 `sid` 精准找回活 Tab 并 `win.show(); win.focus()`；
   - **去重响铃**：对已绑定 `agy` 的 Tab，以 SQLite 权威状态迁移（`running → done` / `* → waiting`）作为唯一触发源，禁用该 Tab 上旧的 `ensureStatusTick()` 文本静默猜测响铃，杜绝同一任务双响。

---

### 2.6 Shell、免 `cmd.exe` 启动、ConPTY 配置与快捷键优先级

1. **Shell 与免 `cmd.exe` 直调 `agy.exe`（消灭二次转义与 `Y/N` 中断弹窗）**：
   - `pty:spawn` 优先探测 `pwsh.exe`（PowerShell 7），回退 `powershell.exe`（5.1）；`BARE_SHELL_RE` 补齐 `pwsh(\.exe)?|powershell(\.exe)?|cmd(\.exe)?`；`win32` 不强注入 `LANG=zh_CN.UTF-8`，设 `PYTHONUTF8=1`。
   - **核心修正**：**绝不使用 `agy.cmd` 批处理封装！**（`.cmd` 会导致参数经 `cmd.exe` 二次解析丢失括号/`%`/`&`，且按 `Ctrl+C` 会触发 `终止批处理操作吗(Y/N)?` 卡死终端）。
     - 方案：通过 FanBox 配置的代理环境变量（或 PowerShell 函数直调 `& $agyExe @args`）直接启动原生 `agy.exe`，参数仅经过 PowerShell 一层（`'` → `''`），`Ctrl+C` 直达 `agy.exe` 本身。
     - 托管的「点击侧栏新开/续接」甚至可由主进程/Shell 直传参数，避免复杂模型名拼接踩壳层坑。
2. **ConPTY 与 xterm 6 显式配置**：
   - 主进程经 `env:init` → `fanboxEnv` 透传 `windowsBuild`（解析 `os.release()` 第三段），渲染层 `new Terminal(...)` 在 `win32` 显式传入 `windowsPty: { backend: 'conpty', buildNumber }`，保证窗口缩放与切并排时回滚缓冲行为正确。
   - 为 `bindAgyInlineScrollbackGuard` 补齐独立设置开关，并排除 `codex`。
3. **按键优先级与 Windows 快捷键矩阵**：
   - **全局前置门禁**：所有自定义按键拦截（含 `Shift+Enter`、`Ctrl+Enter`、`↑/↓` 边界）统一先判 `!e.isComposing && e.keyCode !== 229`，严禁抢占中文输入法组合态。
   - **优先级链**：`IME 组合态 > 右侧预览/Monaco 编辑器 > 终端 xterm > 全局窗口快捷键`。
   - **冲突消解**：
     - `Ctrl+C`：终端有选区 → 走复制净化；无选区 → 原样透传 `SIGINT` 中断 `agy`；另支持 `Ctrl+Shift+C` 与划词自动复制。
     - `Ctrl+V` / `Ctrl+Shift+V`：走 `pasteInto(xterm, targetTabId)`（触发瞬间锁定 `targetTabId` 防异步切 Tab 粘错窗口）。
     - `Shift+Enter` / `Ctrl+Enter`：发 `\x1b\r` 换行（真机实测确认 `agy.exe` 换行序列）。
     - `Ctrl+F` / `Ctrl+Shift+F` / `Ctrl+G` / `F3`：终端单 Tab / 跨全部 Tab 检索（焦在预览区放行给编辑器）。
     - `Ctrl+K`：仅在焦点不在终端时唤起全局文件搜（防止抢占终端内删至行尾），并新增 `Ctrl+Shift+P` 在任意焦点唤起全局文件搜；`Ctrl+B` 折叠侧栏。

---

### 2.7 剪贴板、系统操作、Office、缩略图与全局搜补齐

| 模块 | 现存漏洞 | 修正实现 |
|---|---|---|
| **系统打开 / 编辑器 / 回收站** | `server.js` 原先用 `exec` 拼接 `start "" "${target}"` 与 `spawn('code')`：含 `%`/`&` 路径有注入风险，`code.cmd` 裸 spawn 报 `ENOENT` | 主进程优先走 Electron 原生 `shell.openPath(target)`、`shell.showItemInFolder(target)`、`shell.trashItem(target)`（零 shell 拼接、天然支持中文/空格/`%`/UNC）；编辑器打开在 `win32` 探测 `code.cmd`/`Code.exe` 并用参数数组安全启动。 |
| **剪贴板读/写文件** | `electron/main.js` `clip:read` 原仅支持 macOS；`pasteInto` 异步不锁目标 Tab 且区分不够细 | `win32` 经 `scripts/win/helper.py` 原生读取剪贴板 `CF_HDROP (15)` 文件列表（支持单/多文件），回退 `FileNameW`；写文件走 `execFile('powershell.exe', ...)` 参数传递；前端锁定 `targetTabId`，并区分裸 shell（PowerShell 单引号）与 `agy`/`codex` 输入框（字面路径引用）。 |
| **Office 三件套预览** | `server.js` `officePreview` 原只扫 Mac 路径、`-env:UserInstallation=file://${profDir}` 在 Win 非法、`python3 -I` 忽略用户级 `xlrd` | 补扫 `C:\Program Files\LibreOffice\program\soffice.exe` 等路径，profile URI 改用 Node 内置 `pathToFileURL(profDir).href`（安全处理中文/空格/`#`）；`.xls` 预检可用 Python 并去掉阻断用户包的 `-I`（缺失明确提示用 Excel/WPS 打开）；`.doc` 明确降级提示桌面打开。 |
| **缩略图与 HEIC** | `server.js` 除 `/api/thumb` 外，`serveRaw()` 遇到 `.heic/.heif` 也会调 `sips` | `win32` 下 `/api/thumb` 图片直走 `serveRaw` 兜底；`serveRaw` 对 HEIC 在非 `darwin` 下不调 `sips`，直接返回明确不可内嵌预览状态并展示「用本机应用打开」入口。 |
| **全局搜索与回合快照** | 全局搜仅从 `HOME` 扫起（漏 `D:\` 盘项目）；快照依赖 `git` 与 `du` | 全局搜根集合扩为 `HOME` ∪ 所有 `agy` 项目根（覆盖多盘，明确文本大小上限与无 PDF OCR 降级）；`du` 换纯 Node `dirSizeNode` 递归累计。 |
| **默认字体** | 默认 `'PT Mono'` Windows 缺失 | 未自定义时按平台默认：`win32` 用 `'Cascadia Mono'`，回退 `'Consolas', var(--font-term)`，并支持设置面板字体下拉实时切换。 |

---

### 2.8 仓库内 Windows 启动配套（`scripts/win/`，无 `.cmd` 坑）

1. **`scripts/win/agy-init.ps1` + `scripts/win/us-proxy-guard.ps1`**：在 `pty:spawn` 自动注入，定义 `agy` / `codex` PowerShell 函数直调原生 `agy.exe` / `codex.exe`（管理子命令豁免，彻底跳过 `.cmd`），并在启动前经 `Assert-FanBoxUsProxyGuard` 动态检测 Clash Verge Rev `mixed-port` 与 TUN 网卡、调用 `cdn-cgi/trace` 核验 `loc=US` 的 Fail-Closed 门禁。
2. **`scripts/win/fanbox.ps1`**：支持 `start` / `stop` / `restart` / `status` / `log` / `shortcut` / `install-cmd`（安装全局 `fanbox` 命令到 `%USERPROFILE%\.local\bin`），负责清污染变量、核验 4567/4568 双端口、维护带 `AppUserModelId` 与 `build/icon.ico` 的快捷方式，以及经 `/api/app/shutdown` 走认证优雅退出。

---

- **Windows `agy.exe` 自动发现与注入**：实测 `agy.exe` 安装在 `%LOCALAPPDATA%\agy\bin\agy.exe` 且默认不在 PowerShell `PATH` 中。`pty:spawn` 在 `win32` 下自动检测 `%LOCALAPPDATA%\agy\bin` 并将其前插进 PTY `PATH`（无需用户手动配系统环境变量）。
- **Windows 真机实测确认**：
  - `node-pty@1.1.0` 已内置 `prebuilds/win32-x64/conpty.node`（实测为跨 ABI 的 `napi_register_module_v1`），**无需安装 Visual Studio C++ Build Tools，无需跑 `electron-rebuild`**；
  - `Shift+Enter` 在 Windows 11 ConPTY 下对 `agy.exe 1.5.29` 实测可直接换行。

## 三、真机探路实测记录（2026-12-12 已完成）

| 项 | 实测结果 | 工程影响 |
|---|---|---|
| **操作系统** | Windows 11 Build `26200`（最新 ConPTY） | 原生支持现代 VT / DEC 2026 与 UTF-8；`Shift+Enter` 实测可换行 |
| **`agy` CLI** | 原生 `C:\Users\<USER>\AppData\Local\agy\bin\agy.exe`（v`1.5.29`，无 WSL）；默认未进 `PATH` | `pty:spawn` 自动把 `%LOCALAPPDATA%\agy\bin` 注入 `PATH`，PowerShell 内可直接敲 `agy` |
| **数据目录 & URI** | `C:\Users\<USER>\.gemini\antigravity-cli`（结构与 Mac 一致）；`workspace_uris = ["file:///C:/Users/<USER>"]` | `url.fileURLToPath` 原生解析；需注意若在家目录裸跑 `agy` 会被 `cwd === HOME` 过滤（项目子目录正常展示） |
| **排他锁实测** | `presence\0de8618a-...lock` 活会话呈 **`locked=True`**（`FileShare.None` 独占校验命中） | 常驻 Python Helper 1ms 扫锁即可精准拿到全机活 `agy` 会话集合（含裸启动与外部终端），彻底替代 `lsof` |
| **本地工具链** | 已装：Node `v26.14.0`、Python `3.12`；未装：`git`、`pwsh`、`sqlite3`、VS Build Tools | `node-pty` 有 N-API prebuild **免装 VS Build Tools**；常驻 Python Helper **免装 `sqlite3.exe`**；Windows 机仅需装 **Git for Windows**（必装）与 **PowerShell 7 `pwsh`**（强烈建议） |

---

## 四、已落地文件清单与模块分布（`cockpit-p1-v1.13.0` / `34a75a9`）

> **⚠️ 维护红线**：
> 1. 所有二开新增代码块保持 `// ==== 二开: win-agy ====` 等标记，改上游代码最小 diff，保证 Mac 版 100% 零回归。
> 2. `public/app.js` 含 7 个上游遗留 NUL 字节，检索用 `grep -a` / Python 二进制读取，编辑时勿破坏 NUL 字节。
> 3. 上游 `README.md` / `CHANGELOG.md` 不动；`node-pty@1.1.0` 已自带 `win32-x64` N-API 预编译包，Windows 端 `npm install` 后**不要**强跑 `npm run rebuild`（免装 VS Build Tools）。

### 模块分布

1. **后端跨平台底座（`server.js`）**
   - `resolveAgyOnlyMode`（`win32` 默认 `true`，跳过 `cron.json` 调度器；`/api/roots` 与 `/api/agent-sessions` 透出 `agyOnly`；仅扫 `agy + codex`）
   - 常驻 Python Helper 调用桥（`ensureWinHelper` / `winHelperCall` / `killWinHelper`）与 `scripts/win/helper.py`（只读 SQLite JSON + 1ms `CreateFileW` & `rstrtmgr.dll` 持锁探活 + 进程树快照 + `CF_HDROP` 剪贴板）
   - `getWinProcSnapshot`、探活四态（`local`/`external`/`closed`/`unknown`）、`startAgyWatchers`（`debounce` + `maxWait` 聚合）、单连接 SSE `/api/session-events`、`/api/session-status-batch`、`/api/health`、带 token `/api/app/shutdown`
   - 路径与预览：`normFsPath`、`decodeFsRoutePath`（剥 `/C:/`）、Origin 端口校验防 4568→4567 写越权、`previewPathAllowed`（放开多盘与 `AGY_BRAIN_DIR`、挡系统目录与敏感路径）、`customRoots` 置顶、`locateTruncatedPath`/`locatePath`、系统工具（`findAgentBin`、`officePreview`、`serveThumb`/`serveRaw`、`dirSizeNode`、`openInOS`/`trashPath`）

2. **Electron 主进程与预加载桥（`electron/main.js`、`electron/preload.js`、`build/icon.ico`）**
   - 单实例锁置于 `require('../server.js')` 之前；`second-instance` 唤醒窗口；4567/4568 双端口核验；多尺寸 Windows 图标 `build/icon.ico`
   - `electron/preload.js` 适配 Electron 33 沙箱（同步 IPC `env:init`），暴露 `fanboxPty` 占位/绑定桥、`fanboxNotify` 原生通知桥、`fanboxWin` Overlay/退出刷盘桥
   - `app.setAppUserModelId('com.fanbox.agy')` + `notify:show` 主进程原生通知；`titleBarStyle: 'hidden'` + `titleBarOverlay` 动态跟随主题
   - 统一优雅退出流（`requestGracefulQuit` / `requestRendererFlush` 2s 刷盘 / `killAllPtysAndResources`）；`pty:spawn` 自动注入 `%LOCALAPPDATA%\agy\bin`、OSC 9;9 钩子、`PYTHONUTF8=1`、清污染变量与 `TERM_PROGRAM=fanbox`；剪贴板经 Helper 读 `CF_HDROP`
   - 主进程权威 `tabSessionRegistry`（`session:claim-open` / `release-open` / `bind-tab` / `unbind-tab` / `update-cwd` / `registry-snapshot`）

3. **前端驾驶舱与跨平台交互（`public/app.js`、`public/style.css`、`public/i18n-dict.js`）**
   - `.agy-only` 界面减法与 `html.win32` 顶栏留位；`stripWinExtPrefix` 剥离 `\\?\` 扩展前缀；快捷目录新建即启动；修复已关闭会话点击自锁与冷启预览抽屉残留；静音同步屏蔽系统通知（`public/i18n-dict.js`）
   - 终端渲染与视觉：`windowsPty` ConPTY 透传、字体下拉实时切换、`patchWebglBg`（修复透明垫图 dim 黑块 + 收敛 Codex 三行灰砖用户消息条）、`applyAgentStyle`（`agy` 1.42 / `codex` 1.2 行高）
   - 统一记事本级输入编辑（`locateEditableInput` / `getInputSelection` / `cutInputSelection` / `deleteInputSelection` / `applyInputSnapshot` / `undoInput` / `redoInput` / `extendKeyboardSelection` / `dispatchMenuEdit`），覆盖四引擎与 PowerShell 裸 shell
   - `EventSource('/api/session-events')` ~1s 增量变灯 + 主进程唯一通知出口 + 优雅退出刷盘响应

4. **Windows 启动器、直调封装与美区门禁（`scripts/win/`）**
   - `scripts/win/helper.py`：零依赖 Python 3 常驻 Helper（SQLite / 1ms 活锁 / 进程树 / `CF_HDROP`）
   - `scripts/win/agy-init.ps1`：PowerShell OSC 9;9 上报 + 原生直调 `agy.exe` / `codex.exe`（默认最高权限、`--no-daemon --no-alt-screen`，管理子命令自动豁免）
   - `scripts/win/us-proxy-guard.ps1`：动态探测 Clash Verge Rev `mixed-port` 与 TUN 状态，`cdn-cgi/trace` 核验 `loc=US` 的 Fail-Closed 美区出口门禁
   - `scripts/win/fanbox.ps1`：支持 `start` / `stop` / `restart` / `status` / `log` / `shortcut` / `install-cmd` 全局 `fanbox` 命令

---

## 五、Windows 真机回归核对项（跨端发版/改动后复验清单）

> 说明：以下为 Windows 端完整回归核对清单（代码已于 `cockpit-p1-v1.13.0` 合入主干；涉及跨端改动后在 Windows 真机按此项逐一复验）。

- **启动与基础边界**：双击或 `fanbox` 启动无闪黑窗；4567/4568 双端口就绪；重复启动聚焦原窗不报错；`fanbox restart` 正常重启；4568 HTML 预览页不触发 4567 写接口；`us-proxy-guard.ps1` 非美区拦截、切回美区自动放行。
- **关窗与落盘**：有活终端点 `✕` 弹窗防误杀；预览编辑器修改后 300ms 内确认退出，重启后修改不丢失且无残留孤儿 `agy.exe`/`codex.exe` 进程；`fanbox stop` 走优雅退出不误杀其他进程。
- **侧栏与双引擎会话**：`agyOnly` 界面干净无冗余入口且后台不跑 `cron.json` / 默认不录 `.cast`；含 `D:\` 盘、`\\?\` 前缀与中文项目不分裂、无子代理与 `exec` 污染；快速入口/收藏/`customRoots`/多盘全局搜可用；`agy`/`codex` 会话连点不双开、已关闭会话可正常重开；同 Tab 换绑正确核销旧 SID；右键重命名/置顶实时同步。
- **状态灯与通知**：4 色灯全验证 + ~1 秒级实时变灯；退出会话及时变灰不闪拆 WebGL；后台完成/等审批仅响铃一次 + 稳定弹出 Windows 原生通知气泡，点通知精准拉前台并切回该 `sid` Tab；静音开关同步屏蔽系统通知；外部终端会话被识别为 `external` 并拦截双开。
- **终端渲染、ConPTY 与记事本级输入**：`windowsPty` 生效（缩窗/切并排不丢历史）；透明垫图无 dim 黑块、Codex 三行灰砖收敛与字体下拉生效；微软拼音/微信输入法打字与组合态按 `Shift+Enter` 不跳框不误发；输入区 `Ctrl+A`/`X`/`Z`/`Y`/`Shift+Z`、`Shift+方向键/Home/End`、划词删改与粘贴替换（且不覆写剪贴板）；无选区 `Ctrl+C` 直断 `agy.exe`/`codex.exe`（不弹 `Y/N`）；有选区 `Ctrl+C`/划词/右键复制净化无尾部空格与折行；粘贴截图/`CF_HDROP` 多文件/拖拽路径锁定目标 Tab；`Ctrl+F`/`Ctrl+Shift+F` 搜索高亮不覆写剪贴板。
- **右侧预览与路径**：冷启无预览抽屉残留；`cd` 切目录后点相对路径命中新目录（OSC 9;9/OSC 7 生效）；点击 `C:\...` / `D:\...` / UNC / `file:///C:/...` / 中文 `0x9C` 断链均悬浮展开零重绘；盘符根 `C:\a.md`、Markdown+XML/Monaco/HTML/Office 三件套/图片/PDF 正常；划选文字甩回终端；本机打开/VS Code 打开自动收起预览。
- **多 Tab 持久化**：Tab 拖拽排序 + 分组收拢 + 重启恢复（≥16 Tab 验证 WebGL LRU + 外部存活会话不留错绑空壳）+ `agy` 定时任务一键重挂（确认落库才清队列、前置查失败不盲发）。
