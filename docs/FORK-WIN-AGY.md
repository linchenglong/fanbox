# FanBox Windows 版（纯 Antigravity `agy` 驾驶舱）需求定义与技术方案（V2 · GPT 复核修订版）

> 状态：需求与路线已锁定，**Windows 真机探路已全部实测落锤**（2026-12-12），可随时开分支开工。  
> 目标用户：个人自用（Windows 11 Build 26200 真机，原生直跑 `agy.exe 1.5.29`，同仓源码运行，安全策略按个人自用务实从简）。  
> 架构铁律：**同仓跨平台适配 +「纯 `agy` 极简模式」开关**，不另起分叉新仓；保持持续吃上游更新能力与 Mac 版零回归。

---

## 一、需求定义（已锁定）

### 1.1 产品定位与核心原则

1. **只服务 `agy`**：纯 `agy` 模式下仅保留 Google Antigravity CLI（`agy`）相关能力；Claude Code / Devin / Codex / 微信 ClawBot / 终端录像 / FanBox 自带 cron 调度器全部在界面与后端运行时双层关闭，既不显示也不后台偷跑。
2. **同仓继承 Mac 全部打磨成果**：右侧文件预览（Markdown/Prompt XML/Monaco/Office 三件套）、WebGL 12 槽位 LRU、20k 缓冲搜索、复制净化、防吞行、Tab 分组与重启恢复等现成能力全部复用，只补 Windows 平台适配与界面净化。
3. **运行形态已确认：原生 Windows 直跑 `agy` CLI**（不走 WSL2，不再为 WSL2 维护多余兼容层）。

### 1.2 功能需求清单（FR）

| 编号 | 模块 | 需求明细（Must Have） |
|---|---|---|
| **FR-01** | **左侧边栏** | ① 保留全局文件搜索入口（`Ctrl+K` / 终端内 `Ctrl+Shift+P`）；<br>② 保留精简版「快速入口 / 收藏」（为新建未对话目录及 `+` 新终端提供落点）；<br>③ **Agent 项目**仅扫描展示 `agy` 对话过的项目（全局按最近活跃取近 500 条会话 + 活会话白名单保送，单项目展示上限 50 条、近 30 天最多 50 个项目，过滤 `agent_name != ''` 子代理）；<br>④ 项目行 hover `＋` 一键直接在该目录开新 `agy` 会话（跳过多引擎选择菜单）；<br>⑤ 会话点击：已在 FanBox 打开 → 切到对应 Tab；未开 → 新 Tab 自动续接（记忆非默认 `--model`）；<br>⑥ 会话 `⋯`/右键支持**重命名**、**置顶**（📌 置顶组排最前）；<br>⑦ 保留侧栏折叠（`Ctrl+B`）、宽窄拖拽、左下角 4 套皮肤快捷切换；<br>⑧ 隐藏并停用：Skills 透视、FanBox 自带定时任务（`cron.json`）、Agent 用量、离开电脑（电源开关）。 |
| **FR-02** | **顶栏与右上角按钮** | ① Tab 标题 = 会话名（自定义名 > 首条摘要），带 `agy` 引擎图标与四态状态灯；<br>② 支持 Tab 拖拽排序、右键移入/新建/管理 **Tab 分组**（收拢为分组 Tab + 聚合状态灯 + 单击下拉浮层）；<br>③ 终端栏（`.term-head`）右上角仅保留 **4 个按钮**：`⚙ 设置`、`🔍 搜索`、`🔔 喇叭（提示音开关）`、`＋ 新终端`（微信/录像/跟随/分栏/铺满/关闭终端全部隐藏）；<br>④ 窗口最上缘 `#topbar` 适配 Windows 原生右上角控制按钮（最小化/最大化/关闭），不浪费 `.term-head` 的 Tab 空间，拖动与点击区零冲突。 |
| **FR-03** | **四态状态灯（纯 `agy`）** | 保留四态颜色语义与呼吸动效：<br>- **蓝（`running`）**：正在执行/生成；<br>- **橙（`waiting`）**：等待审批确认（`step_status = 9`）；<br>- **紫（`background`）**：后台任务/定时任务运行中（`not_fully_idle`）；<br>- **绿（`done`）**：打开且空闲完成；<br>- **灰（未打开）**：会话未运行，文字置灰。<br>目标升级：监听 `agy` DB/WAL 变更 + `maxWait` 聚合推送，状态变灯延迟从 15s 轮询缩短至 **~1 秒级**，并作为已绑定 `agy` Tab 的**唯一**提示音/系统通知触发源（消除双响）。 |
| **FR-04** | **终端文字渲染与可调性** | ① 保留 `agy` 专版舒适阅读排版（`lineHeight: 1.42` + 垫图 28% 柔暗内阴影）；<br>② 设置面板随时可改：字体家族（Windows 默认 `Cascadia Mono` / `Consolas`）、字号（9–32 + `Ctrl+=/-/0` 缩放）、字重（默认 500）、滚轮速度（1–15x）、WebGL 硬件加速开关（核显异常一键切 DOM 兜底）、复制净化开关、防吞行守卫开关；<br>③ 保留 WebGL 零泄漏回收、`MAX_WEBGL=12` LRU 按需挂载与上下文丢失自动自愈；<br>④ 保留 20,000 行大缓冲，并按 Windows ConPTY 透传 `windowsPty` 选项防止窗口缩放丢回滚行。 |
| **FR-05** | **终端输入与复制手感** | ① **复制自动清理**（四路全覆盖：划词自动复制 / `Ctrl+C` 有选区 / 右键复制 / 菜单复制）：去行尾填充空格、剥离 `agy` 2/4 格外壳顶格、还原屏宽硬折行；右键保留「复制原文」逃生口；<br>② **`agy` 内联多行输入防吞行守卫**（加独立开关，经真机 ConPTY 采样验证后默认启用）；<br>③ **光标与中文输入法防跳动保护**（屏蔽非标准制表位 + 同步输出锁 IME 锚点）；<br>④ **输入框 `↑/↓` 边界移动 & 鼠标点击落光标**；<br>⑤ **`Shift+Enter` / `Ctrl+Enter` 换行**不误提交（严格避开 IME 组合输入态）；<br>⑥ **粘贴截图 / 资源管理器复制文件 / 拖入文件或文件夹**自动落盘或插入路径（锁定触发瞬间的目标 Tab，防切 Tab 粘错窗口）；<br>⑦ 终端右键菜单（复制 / 复制原文 / 复制路径 / 复制链接 / 粘贴）；点击 `http(s)://` 链接唤起 Windows 默认浏览器。 |
| **FR-06** | **皮肤自定义** | 4 套内置配色（档案 / 终端 Volt / 索引 / 蓝莓 Adeberry）随时切换 + 设置面板随时选本地图片作背景垫图 + 蒙版透明度滑杆（0–95%）+ 一键清除。 |
| **FR-07** | **右侧文件预览区** | 完整保留驾驶舱按 Tab 隔离的右侧预览：<br>① 默认**悬浮抽屉**（零终端宽度重排、零重绘），顶栏支持**单次固定并排**（关闭即复位悬浮），跨骑分隔条拖宽记忆；<br>② 支持终端内点击 Windows 绝对路径（`C:\...` / `D:\...` / UNC `\\server\share\...`）、相对路径（通过 PowerShell OSC 7/9;9 追踪真实 `cwd` 防预览错文件）、裸文件名、`file:///C:/...`、OSC 8 超链接（含 `0x9C` 中文截断兜底修复）及 `:line` / `#Lline` 跳行；<br>③ 完整预览能力：Markdown（DOMPurify 禁 `<style>`/`<link>` + Prompt 自定义 XML 标签卡片 + Milkdown/源码切换 + 自动保存）、HTML 隔离预览（严格隔离 4568→4567 写越权）、Monaco 代码编辑、图片灯箱、PDF、CSV/TSV、**Office 三件套**（`.xlsx` 多 Sheet / `.docx` 富文本含图 / `.pptx` LibreOffice PDF 或卡片流）；<br>④ 预览区划选文字一键「甩回终端」；顶栏「打开 / 编辑器打开」成功后自动收起右侧预览，「在资源管理器显示」保留预览。 |
| **FR-08** | **防双开（尽力而为，绝不猜绑）** | ① FanBox 内部已打开/正在拉起的会话：主进程原子占位，**100% 精准防重与跳转**（包括连点双击并发）；<br>② 外部终端打开的 `agy` 会话：靠命令行/锁探活识别为 `external` 并拦截提示；探测失败标记 `unknown`（绝不盲目当成关闭）。 |
| **FR-09** | **Tab 内搜索** | 保留单 Tab（`Ctrl+F`）与跨全部已开 Tab（`Ctrl+Shift+F`）的 20,000 行缓冲分帧搜索、大小写切换、`Ctrl+G`/`F3`/回车顺序跳转、CJK 精准双层高亮与静默选区保护（不污染剪贴板）。 |
| **FR-10** | **重启恢复与定时任务** | ① 重启后原位恢复最多 50 个 Tab（仅恢复 `agy` 与裸 shell，不破坏其他引擎历史配置），后台 Tab 延迟挂 WebGL；仅确认会话未在外部打开时绑定续接；<br>② 保留 `agy` 运行中定时任务（Cron / Timer）的运行期快照与重启顶部悬浮一键错峰重挂条（静默过滤已过期任务、按进程代次绑定、前置查询失败不盲发、确认落库后再清队列）。 |
| **FR-11** | **Windows 桌面保护与通知** | ① **关窗防误杀 + 安全落盘**：点击 Windows 右上角 `✕` 时，若仍有活终端会话在跑，弹窗确认「取消 / 退出」；确认退出后先 flush 未保存编辑与最新快照，再统一释放全部 PTY；<br>② **单实例锁**：重复启动 FanBox 直接聚焦已有窗口，绝不双开抢 `4567`/`4568` 端口；<br>③ **Windows 原生通知**：配置 `AppUserModelId` 与开始菜单快捷方式，由主进程对权威状态迁移统一发一次通知，点通知拉前台并切到对应 `sid` 的活 Tab。 |
| **FR-12** | **Windows `agy` 启动配套** | 放弃 `.cmd` 批处理透传（防 `cmd.exe` 二次吃参数与 `Ctrl+C` 弹 `Y/N` 提示），改为 **主进程直传环境/argv 或 PowerShell 函数直调 `agy.exe`**，负责美区代理（内网 `NO_PROXY` 直连）与 `--dangerously-skip-permissions`；另提供带优雅退出与实例校验的 Windows 启动脚本 `fanbox.ps1`。 |

### 1.3 明确不做清单（Out of Scope）

- 不适配 Claude Code / Devin / Codex 侧栏与进程探活（代码保留在非 `agyOnly` 分支，Mac 版零回归）。
- 不做 `.exe` NSIS 商业签名安装包与自动更新器（个人自用直接源码运行）。
- 不做 Windows 微信 ClawBot、合盖不休眠、截图直通车监听、终端录像默认录制与 MP4/GIF 导出。
- 不做需要管理员提权或内核驱动的句柄扫描（如 Sysinternals `handle.exe`）。

---

## 二、技术方案详细设计（经源码对抗审查修订）

### 2.1 模式控制：「纯 `agy` 极简驾驶舱」前后端双层隔离

- **启动解析顺序**：在 `electron/main.js` 单实例锁通过后、启动后端与调度器**之前**，先同步读取 `~/.fanbox/config.json` 确定 `agyOnlyMode`（默认值：`process.platform === 'win32' ? true : false`）。
- **后端行为（`agyOnly === true`）**：
  - **禁止启动非 `agy` 后台副作用**：跳过 [server.js:4001-4014](file:///Users/linchenglong/work/Claude/Program/FanBox/server.js#L4001-L4014) 的 `cron.json` 结算写盘与 20s 定时执行器；关闭 [electron/main.js:629](file:///Users/linchenglong/work/Claude/Program/FanBox/electron/main.js#L629) 默认 `.cast` 终端录制（节省磁盘 I/O，保留 `FANBOX_RECORD=1` 按需开启）。
  - `agentProjects()` / `agentSessions()` 跳过 Claude / Devin 扫描与探活，只执行 `agy` 链路。
- **前端行为（`.agy-only`）**：
  - CSS 隐藏左侧 `#skills-entry`、`#cron-entry`、`#usage-sec`、`#power-sec`，隐藏 `.term-head` 里的 `#term-wechat`、`#file-follow`、`#term-max`、`#term-dock`、`#term-replay`、`#term-close`；仅露 `#agent-config`、`#term-search-btn`、`#term-mute`、`#term-newtab`。
  - 项目行 `＋` 点击直接调用 `launchNewSession(pj.path, 'agy')`。
  - `#agent-config` 设置弹窗只展示：WebGL 开关、字体/字号/字重、皮肤垫图与蒙版、滚轮速度、复制清理开关、防吞行守卫开关、回合存档清理。
  - **快照无损兼容**：`restore()`（[public/app.js:4220](file:///Users/linchenglong/work/Claude/Program/FanBox/public/app.js#L4220)）在 `agyOnly` 下仅消费 `agent === 'agy'` 或裸 shell 记录（缺 `agent` 字段不默认回退 `'claude'`），同时不覆盖清除用户配置里的其他引擎历史设置。

---

### 2.2 SQLite 读取 & 独占锁探活：常驻 Python Helper 零编译方案（真机实测升级）

- **真机实测利好**：目标机已预装 **Python 3.12**（内置 `sqlite3` 与 `ctypes`），且实测证实活着的 `agy.exe` 对 `presence\<uuid>.lock` 持有 **Windows 排他文件锁**（`FileShare.None` 打开抛共享冲突异常，`locked=True`）。
- **最优实现（零新增 npm 依赖、免装 `sqlite3.exe`、延迟从 ~50ms 降到 `<2ms`）**：
  - 在 Windows 上由 `server.js` 懒启动 **1 个常驻轻量 Python Helper 子进程**（内联脚本经 stdin/stdout NDJSON 通信，`windowsHide: true`，闲置/崩溃自动重启、退出时 `will-quit` 回收）：
    1. **SQLite 只读查询**：直接用 Python 标准库 `sqlite3.connect('file:' + path + '?mode=ro', uri=True, timeout=1.5)` 执行 SQL 返回 JSON，彻底绕开 Windows 32KB 命令行上限、中文编码坑与反复 `CreateProcess` 开销；遇到 `SQLITE_BUSY`/错误保留上次内存缓存不误清空；
    2. **1ms 级批量锁文件探活**：在同一个常驻 Helper 内用 `ctypes.windll.kernel32.CreateFileW(path, GENERIC_READ|GENERIC_WRITE, 0, None, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, None)` 批量扫描 `presence\*.lock`（只探不改、立即 `CloseHandle`），**1ms 精准拿到全机所有活着的 `agy` 会话 ID 集合（含裸敲 `agy` 与外部终端开的 `agy`）**！
  - **兜底兼容**：若某台 Windows 机无 Python 但装了 `sqlite3.exe`（≥3.33.0），自动回退走 `sqlite3.exe -readonly -json`（stdin 传 SQL，并发上限 4）；macOS 保持原生 `/usr/bin/sqlite3` 零改动。

---

### 2.3 纯 `agy` 探活、代次状态机、防重闭环与 ~1 秒级推送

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
- **防连点双开**：点击侧栏打开会话走主进程 `claimOpen(sid)` 原子占位（在首个 `await` 前加锁），同 `sid` 的并发点击直接复用或等待，彻底堵死 [public/app.js:2543](file:///Users/linchenglong/work/Claude/Program/FanBox/public/app.js#L2543) 双击双开竞态。
- **重启恢复（[public/app.js:4227](file:///Users/linchenglong/work/Claude/Program/FanBox/public/app.js#L4227)）**：先查探活四态，再决定是否建 Tab 与绑定 `sid`：
  - `closed` → 建 Tab、原子占位、绑定 `sid` 并拉起续接；
  - `external` / `unknown` → **绝不给空 shell 贴该 `sid`**，保留在待处理列表提示用户手动接管，防止空 Tab 被侧栏误跳转。
- **定时任务重挂（[public/app.js:6460](file:///Users/linchenglong/work/Claude/Program/FanBox/public/app.js#L6460)）**：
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
   - [server.js:3890-3894](file:///Users/linchenglong/work/Claude/Program/FanBox/server.js#L3890-L3894) `originAllowed(req)` 顺手补上端口校验（约 2 行代码：拒绝来自 `PREVIEW_PORT` 4568 的跨域 POST，防偶尔打开外部下载 HTML 误触本机接口；不额外引入应用 token/IPC 鉴权体系）；
   - [server.js:4425-4430](file:///Users/linchenglong/work/Claude/Program/FanBox/server.js#L4425-L4430) `previewPathAllowed(file)` 在 `win32` 下按个人自用放开多盘访问（允许 `C:\`/`D:\`/`E:\` 等本机磁盘及 `AGY_BRAIN_DIR` artifacts，仅用 `realpath` 做基础过滤、排除 `C:\Windows` 与 `.ssh`/`.env` 等敏感目录/文件，不做复杂动态授权表）。
2. **统一三套路径编解码，消灭盘符根与 UNC 坑**：
   - 前端（[public/app.js:383-385](file:///Users/linchenglong/work/Claude/Program/FanBox/public/app.js#L383-L385)、[L897-L902](file:///Users/linchenglong/work/Claude/Program/FanBox/public/app.js#L897-L902)、[L9190-L9198](file:///Users/linchenglong/work/Claude/Program/FanBox/public/app.js#L9190-L9198)）：
     - 修复 `dirOf('C:\\a.md')` → 返回 `'C:\\'`（而非驱动器相对路径 `'C:'`）；
     - 保留 UNC 路径 `\\server\share\...` 的共享根（面包屑与 `oscLinkHandler` 保留 authority 主机名）；
     - 统一 `toFsUrlPath(abs)` 与 `isAbsPath(p)`（同时认 `/`、`C:\`、`\\server\share`），打通 `fsUrl()`、MD 本地图片兜底与终端背景垫图（垫图直接走 4567 `/api/raw?path=` 绕开 4568 路径限制）；
   - 后端（[server.js:196, 880, 3300, 4123, 4436](file:///Users/linchenglong/work/Claude/Program/FanBox/server.js#L4123)）：
     - 新增 `normFsPath(p)` 统一盘符大写（`C:\...`）、保留根斜杠、去多余尾斜杠；`isValidProjectCwd` 排除 `normFsPath(os.tmpdir())` 与 `HOME`；
     - `/fs/` 解码统一包在 `try/catch` 中（防畸形 `%` 崩 4568 服务），并在 `win32` 剥去 `/C:/...` 的前导 `/`；
     - 终端点击路径正则补充 Windows 盘符与 UNC 路径，行号 `:line` 提取跳过盘符冒号 `C:`，OSC 8 `locateTruncatedPath` 统一兼容 `/` 与 `\`；模糊命中多个同名文件时弹出候选列表而非静默盲开。
3. **PowerShell 实时 `cwd` 追踪（解决 `cd` 后点相对路径预览错文件）**：
   - Windows 无 `lsof`，[electron/main.js:991](file:///Users/linchenglong/work/Claude/Program/FanBox/electron/main.js#L991) 的 `termCwdByPid` 在 `win32` 不可用；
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
   - 主进程经 `fanboxEnv` 透传 `windowsBuild`（解析 `os.release()` 第三段），渲染层 `new Terminal(...)`（[public/app.js:4752](file:///Users/linchenglong/work/Claude/Program/FanBox/public/app.js#L4752)）在 `win32` 显式传入 `windowsPty: { backend: 'conpty', buildNumber }`，保证窗口缩放与切并排时回滚缓冲行为正确。
   - 为 `bindAgyInlineScrollbackGuard` 补齐独立设置开关（当前源码在 [public/app.js:4931](file:///Users/linchenglong/work/Claude/Program/FanBox/public/app.js#L4931) 直接绑定无开关）；Windows 上先经真机抓包验证 ConPTY 对 DEC 2026 的透传行为后再决定默认开/关。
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
| **系统打开 / 编辑器 / 回收站** | [server.js:450, 2663-2709](file:///Users/linchenglong/work/Claude/Program/FanBox/server.js#L2663-L2709) 用 `exec` 拼接 `start "" "${target}"` 与 `spawn('code')`：含 `%`/`&` 路径有注入风险，`code.cmd` 裸 spawn 报 `ENOENT` | 主进程优先走 Electron 原生 `shell.openPath(target)`、`shell.showItemInFolder(target)`、`shell.trashItem(target)`（零 shell 拼接、天然支持中文/空格/`%`/UNC）；编辑器打开在 `win32` 探测 `code.cmd`/`Code.exe` 并用参数数组安全启动。 |
| **剪贴板读/写文件** | [electron/main.js:661-689](file:///Users/linchenglong/work/Claude/Program/FanBox/electron/main.js#L661-L689) 仅支持 macOS；`pasteInto` 异步不锁目标 Tab 且区分不够细 | `win32` 优先解析剪贴板原生 `CF_HDROP`（按 `DROPFILES` 结构头读 UTF-16LE 文件列表，支持单/多文件），回退 `FileNameW`；写文件走 `execFile('powershell.exe', [..., '-File', ...])` 参数传递；前端锁定 `targetTabId`，并区分裸 shell（PowerShell 单引号）与 `agy` 输入框（字面路径引用）。 |
| **Office 三件套预览** | [server.js:1904, 1923, 1948](file:///Users/linchenglong/work/Claude/Program/FanBox/server.js#L1904) 只扫 Mac 路径、`-env:UserInstallation=file://${profDir}` 在 Win 非法、`python3 -I` 忽略用户级 `xlrd` | 补扫 `C:\Program Files\LibreOffice\program\soffice.exe` 等路径，profile URI 改用 Node 内置 `pathToFileURL(profDir).href`（安全处理中文/空格/`#`）；`.xls` 预检可用 Python 并去掉阻断用户包的 `-I`（缺失明确提示用 Excel/WPS 打开）；`.doc` 明确降级提示桌面打开。 |
| **缩略图与 HEIC** | [server.js:2755, 2943](file:///Users/linchenglong/work/Claude/Program/FanBox/server.js#L2943) 除 `/api/thumb` 外，`serveRaw()` 遇到 `.heic/.heif` 也会调 `sips`！ | `win32` 下 `/api/thumb` 图片直走 `serveRaw` 兜底；`serveRaw` 对 HEIC 在非 `darwin` 下不调 `sips`，直接返回明确不可内嵌预览状态并展示「用本机应用打开」入口。 |
| **全局搜索与回合快照** | 全局搜仅从 `HOME` 扫起（漏 `D:\` 盘项目）；快照依赖 `git` 与 `du` | 全局搜根集合扩为 `HOME` ∪ 所有 `agy` 项目根（覆盖多盘，明确文本大小上限与无 PDF OCR 降级）；`du` 换纯 Node 递归累计；验收单覆盖 Git for Windows 缺失、盘符根/UNC 根及 CRLF 回滚场景。 |
| **默认字体** | 默认 `'PT Mono'` Windows 缺失 | 未自定义时按平台默认：`win32` 用 `'Cascadia Mono'`，回退 `'Consolas', var(--font-term)`。 |

---

### 2.8 仓库外 Windows 启动配套（无 `.cmd` 坑）

1. **`agy` 代理与权限配置**：通过 PowerShell Profile 函数（`~/.config/fanbox/agy-init.ps1`，在 `pty:spawn` 注入或用户 `$PROFILE` 加载）设置 `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` 并用 `& $agyExe --dangerously-skip-permissions @args` 直接调用原生 `agy.exe`（管理子命令豁免），彻底跳过 `cmd.exe`。
2. **`fanbox.ps1` 启动器**：清理污染变量、检查单实例与 4567/4568 端口就绪、首次自动补齐带 `AppUserModelId` 的开始菜单快捷方式（保障通知可用）、`stop` 走本机认证的优雅退出接口（校验实例身份并触发编辑落盘）。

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

## 四、按文件施工地图（供 Windows 侧 `agy` 直接照单开工）

> **⚠️ 必读红线**：
> 1. 所有二开新增代码块用 `// ==== 二开: win-agy ====` 围起，改上游代码最小 diff，保证 Mac 版 100% 零回归。
> 2. `public/app.js` 含 7 个上游遗留 NUL 字节，检索用 `grep -a` / Node 读，编辑时勿整体重编码破坏文件。
> 3. 上游 `README.md` / `CHANGELOG.md` 不动；`node-pty@1.1.0` 已自带 `win32-x64` N-API 预编译包，Windows 端 `npm install` 后**不要**强跑 `npm run rebuild`（免装 VS Build Tools）。

### 实施顺序（建议分 4 个独立 commit，每步自测再进下一步）

1. **Step 1 · 后端跨平台底座（`server.js`）**
   - `agyOnlyMode`（启动先读 config，`win32` 默认 `true`；跳过 `cron.json` L4001-4014 结算/定时器；`/api/roots` 与 `/api/agent-sessions` 透出 `agyOnly`；仅扫 `agy`）
   - 常驻 Python 3.12 Helper（只读 SQLite JSON + 1ms `CreateFileW(..., dwShareMode=0)` 批量扫 `presence\*.lock`，`windowsHide: true`，崩溃自愈；兼容 `sqlite3.exe` 兜底；Mac 保持 `/usr/bin/sqlite3`）
   - Windows 进程树单飞快照（`Win32_Process` 取 `ProcessId/ParentProcessId/CreationDate/CommandLine`）+ 探活四态（`local`/`external`/`closed`/`unknown`）+ `fs.watch`（带 `on('error')` + `debounce 300ms / maxWait 1000ms`）+ 单连接 SSE `GET /api/session-events`
   - 路径与预览：`normFsPath`、`decodeFsRoutePath`（修 `/fs/` L4123 & L4436 剥 `/C:/` + `try/catch`）、`originAllowed`（L3890 补端口校验）、`previewPathAllowed`（L4425 `win32` 放开本机多盘与 `AGY_BRAIN_DIR`、仅挡 `C:\Windows` 与 `.ssh`/`.env`）、`locateTruncatedPath`/`locatePath`（L2062-2348 兼容 `\` 与盘符）
   - 系统工具：`findAgentBin`（L514 `win32` 走 `where.exe` + `%LOCALAPPDATA%\agy\bin\agy.exe`）、`officePreview`（L1904 补 Windows `soffice.exe` + `pathToFileURL`，`.xls` 去 `-I` 预检 `xlrd`）、`serveThumb`（L2881 跳 `sips`/`qlmanage`）、`serveRaw`（L2943 非 `darwin` 遇 HEIC 不调 `sips`）、`diskUsage`（L1422）与 `snapUsage`（L2533）纯 Node 替代 `du -sk`、`openInOS`/`openDefault`/`trashPath`（L446, L2663-2709 优先调主进程 Electron `shell` 原生接口，消灭 `cmd /c start` 拼接）

2. **Step 2 · Electron 主进程与预加载桥（`electron/main.js`、`electron/preload.js`）**
   - 单实例锁置最顶（`if (!app.requestSingleInstanceLock()) { app.quit(); return; }` 必须在 `require('../server.js')` 之前）；`second-instance` 唤醒窗口；核验 4567/4568 双端口就绪
   - `app.setAppUserModelId('com.fanbox.agy')` + 主进程原生 `Notification`（点击按 `sid` 聚焦并切到活 Tab）
   - `win32` 窗口：`titleBarStyle: 'hidden'` + `titleBarOverlay`（随主题调 `setTitleBarOverlay`，去 `vibrancy`/`hiddenInset`）
   - 统一优雅退出：`win.on('close')` + `before-quit` + 受控优雅退出接口共用防误杀弹窗 → IPC 通知渲染层 `autosaveFlush + persistTabs + syncSessionSchedules`（2s 超时兜底）→ `will-quit` 显式杀全部 PTY 并回收 Python Helper
   - `pty:spawn`（L589）：优先 `pwsh.exe` 回退 `powershell.exe`；自动把 `%LOCALAPPDATA%\agy\bin` 注入 `PATH`；设 `PYTHONUTF8=1`（`win32` 不强注 `LANG=zh_CN.UTF-8`）；注入 PowerShell prompt OSC 9;9 钩子实时上报 `cwd`；`BARE_SHELL_RE` 补 `pwsh/powershell/cmd`；`agyOnly` 默认关闭 `.cast` 录制；清污染变量 + `TERM_PROGRAM=fanbox`
   - 剪贴板（L661-689）：`win32` 解析 `CF_HDROP`（`DROPFILES` 头 + UTF-16LE）回退 `FileNameW`；写文件改 `execFile('powershell.exe', ...)`
   - 主进程 `tabSessionRegistry`（`tabId ↔ ptyPid/sid/agyPid/agyCreatedAt/openingSid`）+ 原子占位 IPC + `preload.js` 透传 `windowsBuild` / `agyOnly` / 通知与退出刷盘桥

3. **Step 3 · 前端驾驶舱与 Windows 交互适配（`public/app.js`、`public/style.css`）**
   - `.agy-only` 界面减法（侧栏仅留搜索/快速入口/收藏/`agy`项目/皮肤；`.term-head` 仅留设置/搜索/喇叭/`+`；项目 `＋` 直开 `agy`；`restore()` 仅消费 `agy`/裸 shell）
   - `html.win32` 样式：去折叠态 `#topbar` 左 80px 红绿灯留白；仅给贴顶 `#topbar` 右侧按 `titleBarOverlay` 宽度留位（**不占 `.term-head` Tab 空间**）
   - 路径与 URL：`dirOf('C:\\a.md') -> 'C:\\'`、`isAbsPath`、`toFsUrlPath`、UNC 保留、背景垫图走 `/api/raw?path=`、MD 图片错误兜底兼容 `C:\...`、终端链接正则与 `openTermPath` 支持盘符与 UNC、`file:///C:/...` 去前导 `/`
   - PowerShell 引号转义：`shQuote`（L458）与 `buildSessionResumeCmd`（L2337）在 `win32` 用 PowerShell 单引号 `'` → `''`
   - 终端内核：`new Terminal`（L4752）在 `win32` 传 `windowsPty: { backend: 'conpty', buildNumber }`；默认字体 `Cascadia Mono`；监听 OSC 9;9 / OSC 7 实时更新 `sess.cwd`；给 `bindAgyInlineScrollbackGuard` 加独立开关（实测 ConPTY DEC 2026 后定默认态）
   - 快捷键与粘贴：全拦截前置 `!e.isComposing && e.keyCode !== 229`；`Ctrl+C/V`（`pasteInto` 锁目标 `tabId`）、`Shift+Enter`/`Ctrl+Enter` 换行、`Ctrl+F`/`Ctrl+Shift+F`/`Ctrl+G`/`F3`、`Ctrl+K` 不抢终端 + `Ctrl+Shift+P` 全局搜、`Ctrl+B`、`Ctrl+=/-/0`
   - 状态灯与通知：`EventSource('/api/session-events')` 1s 增量变灯；`agy` Tab 关闭旧 `ensureStatusTick` 静默猜铃（主进程唯一通知源）；定时任务重挂确认落库再清队列；响应主进程优雅退出刷盘 IPC

4. **Step 4 · Windows 启动与 `agy` 代理脚本（`scripts/win/`）**
   - `scripts/win/agy-init.ps1`：PowerShell 函数直调 `& "$env:LOCALAPPDATA\agy\bin\agy.exe" --dangerously-skip-permissions @args`（管理子命令豁免；配美区代理 Fail-Closed + 内网 `NO_PROXY`，**绝不用 `.cmd`**）
   - `scripts/win/fanbox.ps1`：启动（清污染变量 + 首次写带 `AppUserModelId` 的开始菜单快捷方式 + 带 CDP 9223）/ `stop`（走优雅退出接口）/ `log`

---

## 五、Windows 真机全量验收 Checklist

- [ ] **启动与基础边界**：双击无闪黑窗；4567/4568 双端口就绪；重复启动聚焦原窗不报错；挂代理 localhost 不 502；4568 HTML 预览页不触发 4567 写接口。
- [ ] **关窗与落盘**：有活终端点 `✕` 弹窗防误杀；预览编辑器修改后 300ms 内直接确认退出，重启后修改不丢失且无残留孤儿 `agy.exe` 进程；`fanbox.ps1 stop` 走优雅退出不误杀其他进程。
- [ ] **侧栏与会话**：纯 `agy` 界面干净无冗余入口且后台不跑 `cron.json` / 默认不录 `.cast`；含 `D:\` 盘与中文项目不分裂、无子代理污染；快速入口/收藏/多盘全局搜可用；点 `＋` 直接开新 `agy`；连点同一会话不双开；同 Tab 退出旧会话立刻新开会话能正确核销旧 SID 不错绑；右键重命名/置顶实时同步。
- [ ] **状态灯与通知**：4 色灯全验证 + ~1 秒级实时变灯（流式长输出不饿死）；退出 `agy` 及时变灰不闪拆 WebGL；后台完成/等审批仅响铃一次 + 稳定弹出 Windows 原生通知气泡，点通知精准拉前台并切回该 `sid` Tab；外部终端会话被识别为 `external` 并拦截双开。
- [ ] **终端渲染、ConPTY 与快捷键**：`windowsPty` 生效（缩窗/切并排不丢历史）；1.42 行高 + 字体/字号/字重/滚速/WebGL/防吞行/复制净化开关实时生效；4 套皮肤 + 垫图蒙版正常；微软拼音/微信输入法打字与组合态按 `Shift+Enter` 不跳框不误发；无选区 `Ctrl+C` 能直接中断 `agy.exe`（不弹 `Y/N` 批处理提示）；有选区 `Ctrl+C`/划词/右键复制净化无尾部空格与折行；粘贴截图/资源管理器复制文件（`CF_HDROP`）/拖入含空格括号中文路径正确且异步切 Tab 不粘错窗口；`Ctrl+F`/`Ctrl+Shift+F` 搜索高亮不覆写剪贴板。
- [ ] **右侧预览与路径**：`cd` 切目录后点相对路径命中新目录（OSC 9;9/OSC 7 生效）；点击 `C:\...` / `D:\...` / UNC / `file:///C:/...` / 中文 `0x9C` 断链均悬浮展开零重绘；盘符根 `C:\a.md` 操作正常；Markdown+XML/Monaco/HTML（含 `D:\` 盘）/Office 三件套（含中文用户目录 LibreOffice PDF）/图片/HEIC 提示/PDF 正常；划选文字甩回终端；本机打开/VS Code 打开自动收起预览。
- [ ] **多 Tab 持久化**：Tab 拖拽排序 + 分组收拢 + 重启恢复（≥16 Tab 验证 WebGL LRU + 外部存活会话不留错绑空壳）+ `agy` 定时任务一键重挂（确认落库才清队列、前置查失败不盲发）。
