# FanBox 二开说明（fork: linchenglong/fanbox）

> 上游：[alchaincyf/fanbox](https://github.com/alchaincyf/fanbox)（MIT）。基线 `base-ff054e5`（上游 v2.12.1，2026-07-31 fork）。
> 二开方向：从「文件管理器 + 终端」改造为 **Codex 式 session 驾驶舱**——左侧项目/会话导航，右侧全宽终端。
> 本文是二开功能的总叙事文档（Windows 跨平台专项详见 `docs/FORK-WIN-AGY.md`）；上游 README/CHANGELOG 不动（避免 merge 冲突）。

## 与上游共存的约定

- 所有二开代码块用 `==== 二开` 注释围起（`grep -an "==== 二开" server.js public/app.js public/style.css electron/main.js electron/preload.js electron/wechat/env.js` 六个文件全量认领；**必须 `-a`**——`public/app.js` 有 7 个上游遗留的 NUL 字节，不带会被当二进制跳过）
- 上游冲突面实测（2026-12-04，干跑合并上游 v2.22.0，落后 57 个提交）：`public/app.js`、`public/style.css`、`public/index.html`、`electron/main.js`、`package-lock.json` 与 `public/assets/agents/agy.svg`（add/add，上游也新增了同名图标）有冲突，`server.js`/`electron/preload.js`/`public/i18n-dict.js`/`public/typeset.js` 全部自动合并。干跑命令：`git merge-tree --write-tree --name-only master upstream/master`
- 文件区/预览等上游功能**隐藏不删**（`display:none`），代码照常运行——换取 merge 上游时的最小冲突面
- 控制台 `fbCockpit(false)` 随时切回上游原版三栏布局

## 功能清单（按 commit 顺序）

### 1. Cockpit 布局（200ac96）

- 默认布局变为：左侧栏 + 右侧全宽终端；中间文件区/预览隐藏（CSS `#app.cockpit`）
- 快速入口选中路径 = 「＋ 终端」新 tab 的落点（复用上游 `state.cwd → newTab` 链路，零新代码）
- 开关：localStorage `fb_cockpit`（默认开）；`window.fbCockpit(on)` 即时切换

### 2. 侧栏 session 列表（200ac96, be451d9, 88251b0, f713e6f）

- 「AGENT 项目」区块改为两级：项目行（右侧 session 数 + hover ＋ 开新会话）→ 会话列表（最后活跃降序，默认露 5 条可展开）；**启动/重启默认全部收起**（`sessUI.expanded` 仅记录本次会话手动点 `▸` 展开的项目）
- 数据：`GET /api/agent-sessions`——初版复用上游 `agentProjects()` + `parseClaudeSession()` 聚合 Claude 会话（v1.4.0/v1.6.0/v1.11.0 起扩为 Claude + Antigravity + Devin + Codex 四引擎同树混排，见第 13、19、38 节）
- 点击 session：已开 tab → 切换；未开 → 项目目录新开 tab 自动跑对应引擎续接命令
- 命令模板可配（`~/.fanbox/config.json`）：`sessionResumeCmd`/`sessionNewCmd`（Claude）、`agyResumeCmd`/`agyNewCmd`（Antigravity）、`devinResumeCmd`/`devinNewCmd`（Devin）、`codexResumeCmd`/`codexNewCmd`（Codex）
- ✎ 改名：`POST /api/session-name`，存 config `sessionNames`（超 300 条按插入序裁剪）
- resume fork 收养：`claude --resume` 可能把续写落到新 session id 的 jsonl；`adoptLiveSessions()` 把 FanBox tab 的标签迁到新 id（防高亮丢失）

### 3. 四态状态圆点（be451d9）

会话状态由服务端读 `~/.claude/projects/**/*.jsonl` 判定（`decideSessionStatus`），与终端宿主无关：

| 状态 | 判定 | 圆点 |
|---|---|---|
| running 进行中 | 最后一轮是 tool_use/tool_result **且** jsonl 在活跃窗口内有写入（默认 60s，config `sessionActiveWindowMs`） | 蓝 #4c8dff 呼吸 |
| waiting 等待确认 | 最后一轮停在 AskUserQuestion（其后无回答/新对话——顺序标量，非时间比较） | 橙 #ff9f43 |
| background 后台运行 | 有未回收后台句柄（Monitor/bg Bash/bg Agent），3h 窗口内；Monitor 按自身 timeout+30s 提前失效；task-notification 按 task-id FIFO 回收 | 紫 #a78bfa |
| done 执行完成 | 以上都不是 | 绿 #3fb950 |

防御细节：sidechain（`isSidechain:true`）不参与判定；解析标量挂在 `parseClaudeSession` 的缓存对象上，增量成本≈0。

### 4. open 探活——状态只属于被打开的会话（add96f6, d060b8b）

- 数据源：`~/.claude/sessions/<PID>.json` 注册表（每个交互式 claude 进程自己写，含当前 sessionId）+ `ps` 批量核对存活（5s 缓存）
- 覆盖所有宿主：FanBox 内嵌终端 / iTerm / Warp / 系统终端里跑的 claude 一视同仁
- UI 规则：**打开 = 文字高亮 + 状态圆点；未打开 = 文字置灰 + 中性灰点（无状态）**
- FanBox 自己的活 tab 并入 open 集合（新开瞬间注册表未落盘的窗口期不闪灰）

### 5. 蓝莓皮肤 Adeberry（1959848）

第四套皮肤，色板逐值移植自 Warp 官方（`warpdotdev/warp` `default_themes.rs` 的 `adeberry()`）：背景 `#1D2022`、前景 `#E4EEF5`、accent `#6C96B4`、ANSI 16 色同源。覆盖：CSS 变量、xterm ANSI、Monaco `fb-adeberry`、hljs github-dark、crepe 暗色表面、弹窗阴影。

### 6. 终端体验（9893e7f, fecf420, d060b8b, 2f0b54c）

- **字体可配置**：⚙ 设置面板「字体」行，家族 + 字号（9–32），全 tab 即时生效。默认 PT Mono 18px；用户字体打头、皮肤 Nerd Font 链殿后兜 powerline 字形
- **字重默认 500**：DPR=1 外接屏上 xterm canvas 灰度抗锯齿偏细发虚（对比 CoreText 渲染的 Warp 明显），合成加粗半档补回观感
- **滚轮速度可调**（b1c2952 + 2be8a44 两轮重做）：设置面板「滚速」滑杆 1–15 倍，`fb_term_scroll`。xterm 对像素级滚动有内部 0.3 折扣+平滑，`scrollSensitivity` 调不动（实测各档全是 2 行/格）；`attachCustomWheelEventHandler` 只覆盖 TUI 鼠标上报路径、普通滚动不经过（API 文档失实）。最终在宿主元素 capture 阶段统一积分（deltaY÷单元格高×灵敏度=行数），按场景分发：①普通 shell → `scrollLines` 直接滚（实测 1/3/10 档滚 10/30/100 行全线性）②claude code 等 TUI 开鼠标上报 → 按行数合成 SGR(1006) 滚轮上报序列发给程序（claude 每收一个上报滚固定行数，数量即速度；单事件 60 封顶防触控板甩尾洪泛；实测 cat -v 收到成串 `^[[<64;x;yM`）③less 等 alt-screen 无上报 → 放行 xterm 原生「滚轮转方向键」
- **皮肤垫图**：设置面板「皮肤」行——系统对话框选图（electron `ui:pick-image` 桥）+ 半透明黑蒙版滑杆（0–95%，默认 60%）+ 清除。有图时 xterm 画布走透明（`allowTransparency`），图/蒙版由 `#xterm-host` CSS 承担
- **侧栏文字提亮**：条目一律主文字色，仅未打开会话置灰（8bab389, 2f0b54c）

### 7. Patch 修复（ef71aea, c610306）

- **图片粘贴观感**：`pasteInto` 图片分支回显 `[image] <path>`（贴近 Warp 的 `[image N]` 标记，但 claude TUI 不认 Warp 私有协议，改用 claude 能读的路径引用——交互式 TUI 看到路径会调 Read 读图）。`@路径` 在 `-p` 模式不解析、stream-json 仅 `-p` 可用，无法直接复刻 Warp
- **⌘+Enter / Shift+Enter 换行**：`attachCustomKeyEventHandler` 拦截后发 `ESC+CR`（=Option+Enter 等价序列），claude TUI 换行不提交；裸 Enter 仍提交
- **work 项目丢失修复**：上游 `agentProjects` 老 bug——最新 jsonl 头 64KB 抓不到 `cwd` 字段就整个项目丢弃。新增 `cwdFromDirName`：从 munge 后的目录名拆 `-` 贪心匹配 + stat 验证还原真实路径（路径段含 `-` 时有歧义，stat 筛选错候选）
- **PTY 清污染环境变量**（重要）：FanBox 若跑在 claude 会话里（Agent 驱动开发），`process.env` 带 `CLAUDECODE`/`CLAUDE_CODE_SESSION_ID` 等，终端 PTY 继承后里面起的 claude 以为自己是父会话子 agent，**不往自己 session 的 jsonl 写对话** → 内容丢失、`claudex -r <id>` 找不到。`pty:spawn` 前 `delete` 四个变量。经验源自 warp自定义/CLAUDE.md

### 8. Session 交互强化（e338b66, 53f830c, c888578）

- **防双开**：点击已打开的 session 三级判定——①前端标记的 tab 直接切换 ②未标记但会话开着：`GET /api/session-host?id=` 用 `ps eww` 读 claude 进程环境里的 `FANBOX_TERM_ID`（`pty:spawn` 注入）配对本地 tab，配上就切过去并补标记（手动敲 claudex 起的会话也能切回）；配不到 = 跑在 iTerm/Warp 等外部宿主，提示不双开（`claude -r` 双开写坏 jsonl，warp自定义/BLOCKED.md 教训）③真没开才新开 tab 续接
- **tab 标题 = 会话名**：挂 claude 会话的 tab 显示会话名（自定义名>首条摘要，14 字截断），`syncSessTabTitles` 在打开/收养/改名/host 配对四节点同步；claude 退出回落目录名；上游 `refreshCwd` 的目录名覆盖对挂会话 tab 豁免
- **tab 圆点四态同色**：挂 claude 会话的 tab 圆点用侧栏同款四态色（数据同源 `sessUI`），普通 shell tab 保持上游 busy/idle/dead 三态
- **置顶**：侧栏 ✎ 改为 ⋯ 菜单（重命名/置顶），置顶存 localStorage `fb_sess_pinned`，项目内置顶组排最前带 📌
- **⌘+Enter 只发一次**：`attachCustomKeyEventHandler` 对同一按键收 keydown/keyup 两个事件，只在 keydown 发 ESC+CR（此前换两行）

### 9. v1.3 修复（f82a684, 2be8a44）

- **tab 标题被误摘回目录名**：`claudex` 包装脚本末行不带 `exec`，PTY 前台进程组长是 zsh——node-pty 的 `proc` 对跑着 claude 的 tab 返回 `'zsh'` → `isPlainShell` 误判裸 shell → 20s 轮询摘标签、标题闪回目录名。改用 `/api/session-host` 注册表探活判 claude 存亡（权威）；`isPlainShell` 对挂标签 tab 直接返回 false（否则 `launchAgent` 会把启动命令打进正在跑的 claude 里）
- **tab 拖拽排序**：HTML5 drag 重排 `sessions` 数组（PTY/xterm 实例不动），落点竖线指示 + 半透明拖影；与「拖文件进终端」的高亮按 dataTransfer 类型隔离

### 10. v1.3.1 交互打磨（5ea7611, 31436e3）

- **tab 文字颜色**：选中白（`--text`）、未选中一律灰（`--text-dim`）——上游 unread 提亮整行文字的规则被压掉，未读感交给圆点；hover 仍提亮
- **claude 输入框 ↑/↓ 边界移动**：首/末行但光标不在行首/行尾时，↑/↓ 先发 `\x01`/`\x05`（readline 行首/行尾）；已在边界才放行原生键翻历史。屏读判定：`❯` 行 + 续行两空格缩进 + 底边框。两个坑：**claude TUI 本身跑在 alternate screen**（不能按 `buf.type` 排除 vim/less，靠屏读特征区分）；**`❯` 后缀与续行缩进是 NBSP（\xa0）非普通空格**（`rowText` 统一归一化）。认不出的形态一律放行原生键，最差回退原生行为
- **反向认领 `adoptByHost`**：手动敲 claudex / 重启还原的 tab 没有 `claudeSessionId` 标记，`adoptLiveSessions` 只认 `claudeProj` 轮不到它——发消息后侧栏名字换了 tab 标题不动。挂 15s 轮询：对「开着但没 tab 认领」的会话查 `/api/session-host`（FANBOX_TERM_ID 反查 tab id）自动补标记 + 刷标题。与第 8 节点击侧栏时的手动配对同一数据源，差别是不用等用户点击

### 11. v1.3.2 侧栏项目修正（7b27d12, 8a8fe6b）

- **只收 Claude 项目**：删掉 `agentProjects` 的 Codex 扫描。Codex 项目本来就不进侧栏（`agentSessions` 找不到 claude 目录就跳过），却先占 12 个名额——实测 12 个里 5 个纯 Codex 被丢，侧栏只剩 7 个
- **项目身份 = 会话文件头的 cwd，不是目录名**：claude 的目录名把每个非字母数字字符（含每个汉字）压成 `-`，`BAA定位` 与 `BAA记忆` 同落 `...-Program-BAA--`。旧逻辑每目录只取最新会话的 cwd，后者整个项目消失、会话还混进前者名下。新增 `sessionFileCwd`（逐文件读头部 cwd，读到即按文件缓存，cwd 终身不变）；`agentProjects` 逐文件归属，`agentSessions` 只收 cwd 属于本项目的会话（cwd 读不到的保持旧行为）。175 个近 30 天会话文件冷读 75ms
- **上限**：项目 12→20，每项目会话 40→50
- 验证用「空转装置」加载 `server.js` 跑真实数据，没起第二个实例（见「验证方式」）

### 12. v1.3.2 TERM_PROGRAM 归属改写（64e1328, 39b511e）

- **症状**：Terminal.app 随机弹出空终端窗口。**根因**：FanBox 从 Terminal.app 启动（`npm start`）时 `process.env` 带 `TERM_PROGRAM=Apple_Terminal`，子进程里的 claude 因此走「Apple Terminal 响铃通知」分支——每次发通知前跑 `osascript -e 'tell application "Terminal" to name of current settings of front window'`（claude 二进制内嵌的 JS 里可见），Terminal 没在运行时这条 Apple Event 会把它拉起
- **改法**：两个子进程出口都把 `TERM_PROGRAM` 改写成 `fanbox`、删 `TERM_PROGRAM_VERSION`：`electron/main.js` 的 `pty:spawn`（终端 tab；定时任务也经此）、`electron/wechat/env.js` 的 `build()`（微信桥拉起的无头 claude/codex）。claude 识别不了宿主就不发响铃通知，与从 Dock 启动（`TERM_PROGRAM` 本就未设）一致
- **验证**：真实 PTY 对照（模拟 Apple_Terminal 启动）——改前子进程 `TERM_PROGRAM=Apple_Terminal`/版本 `455`，改后 `fanbox`/空，login shell 的启动文件不会改回；`env.js` 的 `fullEnv()` 直接实测。**只对重启后新开的终端生效**，运行中的 tab 环境已定
- **未实证**：「空终端不再弹」本身是随机现象，需长期观察

### 13. v1.4.0 Antigravity (`agy`) 双引擎驾驶舱接入（6f1eec9）

- **同树混排与项目归属**：`agentProjects` / `agentSessions` 同时聚合 Claude Code（`~/.claude/projects/**/*.jsonl`）与 Google Antigravity CLI（`~/.gemini/antigravity-cli/conversation_summaries.db` SQLite WAL 权威索引，排除 `nesting_depth>0` 子会话及单会话 `.db` 已删的孤儿摘要），同一 `cwd` 下的两家会话按 `lastT` 降序混排。同时剔除 `/tmp`、`/private/var/folders` 等系统临时目录（防评测/网关无头会话挤占 20 个项目名额）
- **WAL 感知缓存**：`sqliteDbSig` 同时校验 `.db` 与 `.db-wal` 的 `size + mtimeMs`，未写入时 0ms 命中内存缓存；冷读 `sqlite3 -json` 约 14ms
- **探活与宿主定位**：活着的 `agy` 进程持有 `~/.gemini/antigravity-cli/presence/<uuid>.lock` 打开句柄。`liveAgySessions` 先 `pgrep -x agy` 再 `lsof -nP -a -p <pids> -F pn` 定向反查 `<uuid> → pid`（无 `agy` 进程时免调 `lsof`）；`sessionHost` 共用 `ps eww` 读取 `FANBOX_TERM_ID` 配对本地 tab / 拦截外部宿主双开
- **四态对齐**：活会话结合 `summary.status`（`CASCADE_RUN_STATUS_*`）与单会话库 `steps` 末步状态（protobuf `CortexStepStatus`：`9=WAITING` → 橙色等待确认，`1/2/8/11` 或 `RUNNING/BUSY` → 蓝色呼吸进行中，`not_fully_idle` → 紫色后台运行，其余 → 绿色完成）
- **视觉区分与分流调度**：状态圆点专职表达运行四态，紧邻其右放置 13px 官方引擎图标（Claude 琥珀星芒 `claude.svg` / Antigravity 谷歌四色飞翼 `agy.svg`，闭合态降透明度退居二线，打开态全彩高亮；顶栏挂会话的 tab 同步替换为对应引擎图标）。点击未打开会话按 `agent` 自动分流执行 `sessionResumeCmd`（默认 `claudex -r {id}`）或 `agyResumeCmd`（默认 `agy --conversation {id}`）；项目行右侧 `＋` 升级为新建 Claude / Antigravity 二选一菜单；`AGENT_REGISTRY` 同步内置 `agy`
- **配套 `~/bin/agy` 最高权限包装**：对交互会话与单次任务默认注入 `--dangerously-skip-permissions`（管理类子命令 `update`/`mcp`/`models` 等及已显式传参时自动豁免）

### 14. v1.4.0 终端内点击文件 → 按 Tab 隔离的右侧文件展开区（6f1eec9）

- **架构归属（Tab = 左终端 + 右专属文件区）**：`applyCockpit(true)` 动态挂载 `#term-body` 包裹 `#xterm-host`，并将上游现成的 `#preview-resizer` + `#preview` 迁入 `#term-body` 右侧（位于 `.term-head` Tab 栏正下方；`public/index.html` 零改动，`fbCockpit(false)` 随时原样迁回 `#filemgmt`），100% 零拷贝复用上游 Markdown 富文本/排版、HTML 实时预览、Monaco 代码编辑、CSV 表格、图片灯箱、PDF 与选中文字甩回终端等全套能力
- **按 Tab 状态隔离（`cockpitPreview`）**：每个终端 Tab 独立持有 `s.cockpitFile`。在 Tab 3 点击路径在右侧展开文件 A → 切换到未开文件的 Tab 2 时自动保存改动并瞬切收起右侧、终端自适应铺满全宽 → 切回 Tab 3 自动恢复文件 A；点右上角 `✕` 或按 `Esc` 仅解绑当前 Tab 的文件，不影响其它 Tab
- **链接识别与打开增强**：在 xterm `registerLinkProvider` 基础上补充 `file://` URI 识别；`openTermPath` 支持 `file://` 解码、`:line(:col)` / `#Lline` 行号提取（Monaco 自动居中跳行），基准目录优先取点击所属 Tab 自身的实时工作目录，驾驶舱下直出单文件预览（`/api/locate` 附带 `entry` 元信息）不篡改全局面包屑目录；打开/恢复预览时不抢夺左侧终端键盘焦点；分栏拖拽分隔条为跨骑分界线的 9px 热区，宽度记忆在 `localStorage` `fb_cockpit_pvw`（默认占 46% 宽）

### 15. v1.4.0 Office 三件套原地预览（6f1eec9）

- **零 npm 依赖后端解析（`/api/office`）**：基于 Node 内置 `zlib.inflateRawSync` 实现 OOXML 内存 ZIP 读取器（60MB 内存护栏）
  - **Excel**：`.xlsx` 直解 `sharedStrings`、`styles`（Excel 日期序列号自动还原为 `YYYY-MM-DD`）、`workbook` 多 Sheet 映射，大表借 `<dimension>` 秒取总行数并截取前 500 行 × 80 列（29MB 9-Sheet 表实测数十毫秒）；老版 `.xls` 走 `python3 -I` `xlrd` 兜底。前端渲染多 Sheet 胶囊切换栏 + 吸顶冻结表头网格表
  - **Word**：`.docx` 栈式扫描 `<w:body>` 还原标题层级、粗斜下划线、超链接、嵌套表格及 `word/media/*` 内嵌图片（单图≤4MB、总图≤16MB Base64 嵌入，支持点击灯箱滚轮放大）；`.doc` 走 macOS `/usr/bin/textutil -convert html` 并剥除死黑字色适配暗色主题
  - **PPT**：优先调用本机 LibreOffice `soffice --headless`（独立临时 `UserInstallation` 防桌面实例锁冲突）转原版排版 PDF 缓存至 `~/.fanbox/thumbs/office-<sha1>.pdf`（首开 ~4s，二次缓存 1ms）；未装 LibreOffice 时降级为纯 Node 解析 `ppt/slides/*` 16:9 图文卡片流

### 16. v1.4.0 / v1.4.1 会话原模型记忆续接 + 重启自动原位恢复 Tab（6f1eec9, f8ee836）

- **双引擎最后使用模型解析（`server.js`）**：
  - **Claude Code**：`parseClaudeSession` 仅采信客户端侧 `attachment.identity.modelId` 与 `/model` 本地回执 `Set model to \`...\``（完整保留渠道前缀与 `[1m]` 1M 上下文后缀；**禁用**网关回包 `assistant.message.model` 兜底——代理网关回包会剥掉 `[1m]` 并改写为后端底层名如 `deepseek-v4-flash`）
  - **Antigravity (`agy`)**：`agyConvMeta` 读取单会话库 `gen_metadata` 末步 protobuf field 21（`0xaa 0x01`）模型显示名（如 `Claude Opus 4.6 (Thinking)`）
  - **默认模型走原旧方式裸续接**：`readDefaultAgentModels` 实时读取 `~/.claude/settings.json`（`env.ANTHROPIC_MODEL || model`）与 `~/.gemini/antigravity-cli/settings.json`（`model`）；若会话模型与当前默认模型一致（含 `deepseek-v4-flash` 网关别名），`resumeModel` 置空，前端直接走原旧方式裸跑 `claudex -r {id}` / `agy --conversation {id}`（自动继承默认 `[1m]` 配置），**仅切过非默认模型的会话才追加 `--model '<resumeModel>'`**
- **两条续接路径统一出口（`buildSessionResumeCmd`）**：侧栏点击关闭会话（`openSession`）与重启自动恢复（`term.restore`）共用同一命令构建器，单引号安全包裹 `--model` 参数（防 zsh 将 `[1m]` 或空格括号解析为通配符/语法错误）
- **快照升级（`persistTabs` / `restore`）**：`localStorage` `fb_term_tabs` 持久化每个活 Tab 的 `{ cwd, sid, agent, model, title, file }`（初版上限 16 个标签，v1.8.0 起放宽至 50 个并叠加分组兜底、后台延迟挂 WebGL 与 `agy` 定时任务快照，见第 34 节；还原期间挂 `_restoring` 锁）；重启后第 0 帧恢复标题、引擎图标与右侧关联文件，排除外部终端已开会话后原位自动续接
- **顺手加固 PTY 污染变量清理**：跟进 Claude Code v2.1.303，在 `pty:spawn` 与 `~/bin/fanbox` 补充剥离 `CLAUDE_CODE_CHILD_SESSION`、`CLAUDE_CODE_SESSION_ATTENDED`、`CLAUDE_CODE_MESSAGING_*`、`CLAUDE_PID`，根绝 `Transcript saving is off`

### 17. v1.4.0 定向摘入上游三项核心修复（6f1eec9）

未整包合并上游 UI 改版，仅按上游原文逐字移植三项纯收益修复（保持与上游代码一致，方便后续 merge 自动消解）：
- **快照硬门与空间清理（源自上游 `62115f0`）**：修复 `commit` 超时被当成「无变化」导致孤立对象堆积与未备份误回滚；启动自动清理 0 快照失效影子仓库（`snapReapAll`）；缩略图生成后 5s 合批裁剪（`pruneThumbsSoon`，按磁盘块计）；存档面板增加总占用/当前项目占用显示与一键清理（驾驶舱在右上角 `⚙` 设置面板补充「回合存档与空间清理」入口）
- **豆包等中文输入法标点修复（源自上游 `2ec28c6` #66）**：单字符标点在 `keydown` 挂起改由 `keypress`/`input` 发出（`keyup` 兜底补发），解决不走组合态的中文输入法输出 `，。` 被键位英文 `, .` 顶掉的问题
- **Markdown 本地图片渲染内存降 11 倍（源自上游 `eb35a9a`）**：新增 `thumbUrl`/`canThumb`/`displayImgWidth` 与 `#preview-body` 二段式 `thumb → /fs/` 兜底，以及 `/api/thumb` ETag 304 协商缓存（排版导出仍走原图，图注无损保留已在 v2.8.0 基线内）

### 18. v1.5.0 Antigravity (`agy`) 专版阅读优化（324bd83, 044c322）

- **问题**：`agy` TUI 块间不留空行，在 `lineHeight: 1.2` 下上下紧贴，且思考灰字易被亮色背景垫图干扰
- **专版隔离实现（`term.applyAgentStyle` + `.xterm-instance.is-agy`）**：严格仅对 `sessionAgent` 为 `agy`（及后续 `devin`）的终端实例生效，Claude Code 与裸 shell 首行幂等跳过、零触碰（且因 `lineHeight` 不同，xterm WebGL 自动分配独立 `TextureAtlas` 不与 Claude 标签共享）：
  1. **行距舒展**：`lineHeight` 从 `1.2` 提升至 `1.42`（不动 `letterSpacing`，确保 `─` 分割框线不断裂；宽度保持全宽铺满不裁边）
  2. **垫图柔暗提清**：仅在前台为 `.is-agy` 且开启了背景垫图时，给宿主叠加 28% 内阴影压暗高光背景，提高细碎思考灰字的可读性

### 19. v1.6.0 Devin CLI (`devin`) 三引擎驾驶舱接入 + 同款阅读优化（1de39ad）

- **配套 `~/bin/devin` 最高权限启动器**：探测 `~/.local/bin/devin` 与 `/Applications/Devin.app/.../bin/devin`；办公网自动挂接 `HTTP_PROXY` + 内网 `NO_PROXY`（离网直连不卡死）；校验 `~/.local/share/devin/credentials.toml` 登录态（缺失自动引导 `devin auth login`）；对非管理子命令默认注入 `--permission-mode dangerous --respect-workspace-trust false`（`agent_mode="bypass"` 全工具免审批 + 免新目录信任拦截），并在 `~/.config/devin/config.json` 同步固化 `permission_mode: "dangerous"`、`skip_workspace_trust: true`、`skip_home_directory_warning: true`；交互式会话外包一层 `tmux -L devin`（`~/.config/devin/statusline/tmux.conf`）渲染底部常驻状态栏（鼠标保护见第 21 节）
- **三引擎同树混排与 WAL 缓存**：`listDevinSessions` 读取 `~/.local/share/devin/cli/sessions.db`（`hidden = 0`，秒级时间戳转毫秒，标题取 `title > prompt_history > 首条用户输入`，共用 `sqliteDbSig` 校验 `.db + .db-wal` 零成本命中缓存），与 Claude Code、Antigravity 按 `lastT` 降序同树混排
- **探活、防双开与四态对齐**：活着的 `devin acp` 子进程持有 `~/.local/share/devin/cli/session_locks/<slug>.lock` 打开句柄；`liveDevinSessions` 用 `pgrep -x devin` + `lsof` 定向反查 `<slug> → pid`，`sessionHost` 读子进程及父进程 REPL 的 `FANBOX_TERM_ID` 完成本地 tab 配对与外部终端防双开；`decideDevinSessionStatus` 结合末条有效消息与 `tool_call_state` 未完结工具判定 `waiting`（`ask_user_question`）/ `running` / `done`
- **原模型续接与同款舒适排版（含动态行高 WebGL 花屏根治）**：读取 `~/.config/devin/config.json` 默认 `agent.model`，仅非默认模型会话追加 `--model '<model>'`（默认模型走裸 `devin -r {id}`）；内置官方矢量图标 `/assets/agents/devin.svg`、项目行 `＋` 三选一新建菜单与顶栏 `AGENT_REGISTRY` 一键启动按钮；终端实例与 Antigravity 共用 `term.applyAgentStyle`（`lineHeight: 1.42` + `.is-agy` 垫图 28% 柔暗；切换 `lineHeight` 时完整 `dispose` 并重装该标签的 `WebglAddon`——修复 xterm `_handleOptionsChanged` 漏调 `GlyphRenderer.setDimensions` 引发的顶点/贴图错位花屏，同时保留 WebGL 逐格绝对坐标绘制，避免 DOM 渲染器 `letter-spacing` 导致的打字松散与行尾裁字）

### 20. v1.6.1 三引擎输入框 ↑/↓ 边界跳转与鼠标点击落光标（667221c）

- **三引擎统一框体几何识别（`locateInputBox`）**：同时匹配 Claude Code（`❯`）、Devin CLI（`❭`）与 Antigravity（`>`）输入框首行 + 两格缩进续行 + **顶底双边框 `───` 夹持**（精准排除 `vim`/`less`/裸 shell 及无边框的 `> 1. Yes` 选项菜单，且不依赖 `claudeSessionId` 是否已落盘，新开第 0 秒即生效）
- **空框暗灰 Placeholder 剔除**：单行空框且 `cursorX <= 2` 时，通过单元格 `!isFgDefault() || isDim()` 识别 `Ask Devin...` 等灰色占位提示词（真实输入文字均为默认前景色），避免把占位符误算作有效行长
- **↑/↓ 边界先归位再翻历史（`arrowBoundary`）**：三引擎统一支持——首行不在 `col 2` 时按 `↑` 先发 `\x01`（Ctrl+A）归首，末行不在真实 `eol` 时按 `↓` 先发 `\x05`（Ctrl+E）归尾，已在边界才放行原生键翻历史
- **鼠标点击输入框指哪打哪（`bindInputClick` + `rowMoveSeq`）**：左键单击输入框（过滤拖拽选词、修饰键、上滚翻阅历史及 `.xterm-cursor-pointer` 文件路径链接）按 `.xterm-screen` 单元格网格定位：同行逐格识别 CJK 双宽字符并按半字吸附直接补发 `←`/`→`；跨行采用「先发 `↑`/`↓` 切到目标视觉行 → `onWriteParsed` 读取真实硬件落点列 → 再补水平 `←`/`→`」两段闭环，兼容硬换行与软折行零误差

### 21. v1.6.2 Devin 鼠标点击/划词保护（28c49ac）

- **根因**：`~/bin/devin` 为渲染底部常驻状态栏包了一层 `tmux -L devin`（`~/.config/devin/statusline/tmux.conf` 开启 `set -g mouse on`）。Devin CLI 自身既不开 alt-screen 也不收鼠标事件（`alt=0 / m_*=0`），但 `tmux` 会把外层 xterm 切入 `mouseTrackingMode: 'drag'`——xterm 随之禁用原生 `SelectionService`，把所有左键点击、拖拽、双击与右键都转成 SGR 鼠标序列发给 `tmux`：拖拽/微动点击/双击进入 `tmux copy-mode` 后松手即触发默认 `copy-pipe-and-cancel`，立刻退出翻页并把画面与光标弹回底部输入框；且 `xterm.hasSelection()` 恒为 `false`（`⌘C` 变 SIGINT、右键还透传触发 tmux 文本菜单）
- **改法（`isDevinMouseGuard` + `bindDevinMouseGuard`）**：在 Devin 标签（`sessionAgent === 'devin'` 或底行命中 `[devin] ` 状态栏，覆盖手动在裸 shell 敲 `devin` 的未认领窗口期）下，覆写该终端实例的 `_selectionService.shouldForceSelection` 返回 `true`：
  - **鼠标点击/划词/双击/右键**全部回流 xterm 原生路径（不向 `tmux` 发 SGR 鼠标序列，原生划词自动复制、`⌘C` 与右键菜单、路径/URL 链接点击、输入框点击落光标全数恢复，且非 Devin 程序如 `vim`/`htop` 零影响）
  - **滚轮翻历史**仍走 `wheel` 捕获器合成 SGR 滚轮上报发给 `tmux`，并顺手清掉翻屏前的旧选区防残影
  - `applyAgentStyle` 同步维护 `.is-devin` 类，`style.css` 将 `.xterm-instance.is-devin .xterm.enable-mouse-events` 的光标从死箭头恢复为文本 I 型光标

### 22. v1.6.3 / v1.6.4 终端 OSC 8 超链接接管、空白窗兜底与右键链接菜单（f8f1314, 36db849）

- **根因**：xterm 内置 `OscLinkProvider` 优先级高于 FanBox 的 `registerLinkProvider`，未配置 `linkHandler` 时遇到 Antigravity/Devin 输出的 OSC 8 超链接会走 `defaultActivate`——先弹 `confirm` 警告框，确认后调用无参 `window.open()`（Electron `setWindowOpenHandler` 收到 `about:blank` 放行开新窗，随后 `newWindow.location.href = uri` 直接在应用内打开网页而非系统默认浏览器）
- **前端接管（`term.oscLinkHandler(id)`）**：实时终端 `newTab`（`allowNonHttpProtocols: true`）与回放终端 `buildTerm`（仅放行 `http`/`https`）统一配置 `linkHandler`；`http:`/`https:` 直接 `window.open(u, '_blank', 'noopener')` 走 `shell.openExternal` 唤起系统默认浏览器，实时标签的 `file://` 经 `new URL` 清洗宿主机名及非 `#L` 片段后交给 `openTermPath` 在右侧预览，其余协议一律拦截
- **主进程兜底（`electron/main.js`）**：`setWindowOpenHandler` 正则补 `/i`，并新增 `did-create-window` 监听子窗口 `will-navigate`——若空白新窗试图跳向 `http(s)://`，立即拦截转 `shell.openExternal` 并关闭子窗口
- **右键不误开链接 + 右键复制路径/链接（v1.6.4，`36db849`）**：xterm `Linkifier._handleMouseUp` 不区分鼠标键，`oscLinkHandler` 与 `registerLinkProvider` 的 `activate` 统一加 `ev.button !== 0` 门禁（仅左键打开预览/浏览器），并通过 `hover`/`leave` 记录 `sess._hoverLink`，在终端 `contextmenu` 右键菜单中直接提供「复制路径」（自动解码 `file://` 并去行号片段）或「复制链接」

### 23. v1.6.5 WebGL 上下文零泄漏管理与丢失自愈（e3309cf）

- **根因**：`@xterm/addon-webgl` 的 `dispose()` 只把 `<canvas>` 移出 DOM，**从不调用 `gl.getExtension('WEBGL_lose_context')?.loseContext()`**。长期开关标签页、`agy`/`devin` 切 1.42 行高二次建 WebGL、`recycleWebgl()` 图集满 12 页全员重建，会持续攒满 Chromium 单页 **16 个活跃 WebGL 上下文**硬上限；触发后 Chromium 按 FIFO 强杀最老活标签的 WebGL 上下文，原 `onContextLoss` 回调只做 `wg.dispose(); s.webgl = null`，导致老窗口永久退化为 DOM 渲染器（中文标点被强塞 `letter-spacing: 12.32px` 撑宽漂移，鼠标选区按死板网格算导致文字与高亮框严重错位，而新窗口因排在队尾始终正常）
- **四层根治**：
  1. **显式归还 WebGL 槽位（`releaseGl` / `disposeWebgl`）**：所有 WebGL 销毁出口（`closeTab`、`recycleWebgl`、`setWebgl`、`applyAgentStyle`、`onContextLoss` 以及录像回放 `player.teardownTerm`）在 dispose 后统一调用 `WEBGL_lose_context.loseContext()` 立即归还 Chromium 上下文名额；`recycleWebgl` 坚持先全员销毁归还、再全员重装，峰值占用减半
  2. **建新标签一步到位给对行高**：`openSession`/`launchNewSession`/`term.restore`/`launchAgent` 透传 `agentHint` 给 `openInDir`/`newTab`，`agy`/`devin` 标签第 0 帧即以 `lineHeight: 1.42` + `.is-agy`/`.is-devin` 单次创建 WebGL，消除「1.2 建一次 + `applyAgentStyle` 拆了按 1.42 再建一次」的双倍消耗
  3. **上下文丢失自动自愈（`mountWebgl` / `recoverWebgl`）**：`onContextLoss` 不再永久置空锁死 DOM 模式——前台标签 800ms 后自动重装 WebGL 并 `fit()` 重算列宽，后台标签打标 `_webglNeedsRecover` 待 `activate()` 切回前台时瞬间自愈（60s 内连续丢失 ≥3 次熔断定时重试防 GPU 异常死循环）
  4. **防探活抖动误拆样式**：`checkSessionTabsAlive` 增加 `_busy` 防重入锁（消除 15s/20s 双定时器撞车）并要求连续 2 次探测 `!h.open` 才摘标；`server.js` `liveAgySessions`/`liveDevinSessions` 在 `pgrep`/`lsof` 超时（`err.killed`）时保留上次缓存，不误判全员下线
- **实测验证（2026-11-30）**：在运行中 Electron 实例（CDP 9223）隔离压测连续 30 轮 `WebglAddon` 创建+`disposeWebgl`（近 2× Chromium 16 上限），`30/30` 释放且 **0 条** WebGL 告警、活标签零受影响；模拟 `loseContext()` 端到端验证 3s `onContextLoss` + 800ms `recoverWebgl` 自动恢复新 WebGL 上下文且 `glLost=false`

### 24. v1.6.6 Markdown/Office 预览 HTML 消毒、关闭清理与图集计数修复（b5b8c15）

- **根因**：从外部（如学城）导出的 `.md` 文档常夹带原始 HTML 图表代码与 `<style>body { display: flex; align-items: center; }</style>`。基线版 `marked.parse()` 裸塞进主页面 `.md-body`，不仅存在 XSS 风险，文档里的全局 `body`/`*` CSS 还会直接接管整个 FanBox 窗口（把 2560px 全屏挤成居中半宽、左侧终端被压成细缝）；且关闭预览或切到无预览 tab 时仅给 `#preview` 加 `hidden` 未清空 `#preview-body`，残留 `<style>` 会持续污染整窗
- **改法**：
  1. **定向摘入上游 DOMPurify + 显式禁 `<style>`/`<link>`**：引入上游 `public/vendor/dompurify/purify.min.js`，在 `public/app.js` 收敛唯一入口 `mdHtml(md, opts)`（配置 `{ ADD_ATTR: ['target'], FORBID_TAGS: ['style', 'link'] }`——实测 DOMPurify 默认放行 `<style>`，必须显式禁掉）；`app.js` 全部 4 处与 `typeset.js` 2 处 `marked.parse` 以及 `renderOfficePreview` 的 Word HTML 渲染统一走 DOMPurify 消毒（保留表格、标题、`target="_blank"` 及 Word Base64 内嵌图）
  2. **关预览即清 DOM**：`closePreview()` 与 `cockpitPreview.sync(null)` 隐藏 `#preview` 时同步清空 `#preview-body`，杜绝残留节点污染
  3. **顺手修复 `setWebgl(true)` 图集页数计数**：手动开关 WebGL 重建新图集时同步重置 `_atlasPages = 0` 与 `_atlasSeen = new WeakSet()`，避免计数虚高提前触发 `recycleWebgl()`
- **实测验证（2026-11-30）**：拿触发故障的真实文件 `/tmp/huanan_docs/2800964006.md`（16.7KB，含 1 个裸 `<style>`）在活 Electron 实例通过 CDP 实测 `mdHtml` 渲染：`<style>`/`<link>`/`<script>` 清零（`styleCount=0`）、8 张表格与 11 级标题完整保留、`document.body` 保持 `display: block`、`#app` 保持 `2560px` 全宽

### 25. v1.7.0 / v1.7.1 Tab 分组与二级菜单贴边定位（65f64f2, 8208f5b）

- **交互模型（零侵入顶栏/主进程，默认态与原版一致）**：
  - **「默认」= 未分组平铺**：所有未归组 tab 原样平铺在 `#term-tabs`；「默认」在二级菜单永远存在且不可删除，将 tab 移回「默认」即恢复平铺
  - **右键 Tab → hover「移动到组 ▸」展开二级子菜单**（`openTabMenu`）：列出「默认」与全部自定义分组（带色点、成员数、当前勾选 `✓` 与右侧 `×` 删组按钮——删组绝不关闭终端，空组直接删并原地刷新菜单，非空组弹 `confirmDialog` 确认后全部释放回默认）以及「＋ 新建分组…」（`inputDialog` 创建后顺手把当前右键 tab 直接移入新组）；v1.7.1 修复 `.context-menu` 的 `backdrop-filter` 创建新 containing block 导致的二级子菜单双倍偏移，`.ctx-submenu` 改为 `position: absolute` 相对主菜单计算贴边坐标
  - **分组 Tab 收拢与聚合状态**（`renderTabs` / `groupAggStatus`）：移入同一自定义组的 N 个 tab 收拢成 1 个专属样式的 `.term-group-tab`（组色底纹描边 + 叠层图标 + 组名 + 数量角标 + `▾`；激活成员在组内时同步展示 `组名 · 当前子tab名`）；圆点按最高优先级聚合（`st-waiting` > `st-running` > `busy` > `st-background` > `st-done` > `idle` > `dead`）；不放关闭 `×` 防误杀整组；空组（0 成员）不占 tab 栏位，但保留在「移动到组」菜单中
  - **单击分组 Tab 弹出下拉浮层**（`#tab-group-pop` / `openGroupPop`）：锚定在分组 Tab 正下方、自动避开视口边缘，竖排展示全部成员（状态圆点 + 引擎图标 + 完整标题 + hover `↗` 移回默认 / `✕` 关闭终端），单击切换激活并自动收起，顶部带组内新建终端 / 重命名 / 更多（换色·解散）；`renderTabs()` 重绘期间浮层原地同步不闪关
  - **拖拽增强与持久化**：拖普通 tab 到分组 Tab 上松手 = 直接移入该组（`.tab-drop-into`）；拖分组 Tab 到其他位置 = 整组所有成员一起重排（`x-fanbox-tab-group` 隔离）；分组定义存 `localStorage` `fb_term_groups`，各 tab 归属 `gid` 随 `fb_term_tabs` 快照一并持久化与重启恢复；关闭组内活跃 tab 时优先切回同组相邻 tab
- **实测验证（2026-12-01）**：在活 Electron 实例（CDP 9223）原汁原味注入新增 CSS 与 `term` 分组代码端到端验证：右键菜单 hover 展开二级子菜单（`默认` 无 `×`、自定义组带 `×`，实测几何 `gapX=3px, diffY=-4px` 紧贴主菜单）、2 个 tab 收拢为 1 个 `.term-group-tab`（13→12 项）、单击弹出 `#tab-group-pop`（视口内无裁剪）、点子项切换激活并更新 `组名 · 子tab名`、空组不占栏位、`fb_term_tabs` 持久化 `gid`/`groups`、删除分组释放全部 2 个成员回默认且零终端关闭，测试后完整恢复现场

### 26. v1.7.2 过滤 agy workflow 子代理 & 活会话防截断保送（83ce03d）

- **根因**：① Antigravity `run_workflow` 派发的子代理（如批量评测）在 `conversation_summaries.db` 中 `nesting_depth = 0` 且 `parent_conversation_id = ''`，但带有非空 `agent_name`（`research` / `self` 等），逃过了原先过滤条件并瞬间占满单项目 50 条名额；② `/api/agent-sessions` 在全局 `LIMIT 500`（agy/devin）及单项目 `slice(0, 50)`（三引擎）截断时未保护运行中的活会话（`open = true`），导致排在 50 名外的活终端 tab 无法被前端 `adoptByHost` 认领，丢失会话名、引擎图标与状态灯、回退显示目录名
- **改法（`server.js`）**：
  1. **精准过滤 workflow 子代理**：`listAgySummaries` SQL 追加 `AND agent_name = ''`（全库实测主会话 100% 为空字符串，workflow 子代理 100% 非空）
  2. **三引擎活会话两级保送**：`listAgySummaries(extraIds)` / `listDevinSessions(extraIds)` 支持把掉出全局 `LIMIT 500` 的活会话 ID 按白名单校验补查回来（若所属项目不在 `agentProjects` 中一并补入）；`agentSessions()` 引入 `takeWithLive(arr, 50, isLive)`，Claude / Agy / Devin 单引擎及合并截断均保证 `open = true` 的活会话永不被切掉
- **实测验证（2026-12-01）**：用空转装置跑真实数据：`baa-skill-hub` 下 50 条 `research` 及全局 5 条 `self` 子代理全部清零（0 泄漏），原失联的 7 个 + 1 个活 `agy` 会话（8/8）全部回归且 `open = true`；内存极限压测把全局 `LIMIT 500` 压到 `LIMIT 3`、单项目 `50` 压到 `2`，全平台 17/17 活会话（agy + devin）零遗漏保送

### 27. v1.7.3 修复活会话被死会话劫持引发的 Tab 名跳变、终端周期闪烁重绘与分栏过渡重排（5c871e9）

- **根因**：
  1. **Tab 名三态轮回跳变 + 左侧终端每 30~45s 闪烁重绘（主因）**：① `adoptLiveSessions()`（`public/app.js`）未校验候选会话 `x.open === true`，也未保护当前已存活会话 `cur.open === true`——当运行中的老会话（如 `super baa迭代` `5ca7fadf`）因 `conversation_summaries.db` `last_modified_time` 滞后于单会话库 `.db` 落盘时间而满足 `cur.lastT < sessSpawnT + 15000`，且同项目存在更新的已关闭会话（如子代理或单次命令）时，每 15s 被误劫持到死会话；② 随后 20s `checkSessionTabsAlive()` 连续 2 次探测死会话 `open: false`，清空 `sessionAgent = null` 回退目录名，触发 `applyAgentStyle` 摘除 `.is-agy` 28% 暗色遮罩、将 `lineHeight` 从 `1.42` 切回 `1.2`、销毁重建 `WebglAddon` 并调用 `fit()`（`119×44 → 119×51` 发 `SIGWINCH` 迫使 `agy` 全屏重绘）；③ 下一轮 `adoptByHost()` 又按 `FANBOX_TERM_ID` 认回原活会话，再次翻转遮罩、`1.2 → 1.42` 重建 WebGL 并 `fit()`（`119×51 → 119×44` 二次全屏重绘），形成无限循环
  2. **驾驶舱右侧预览分栏过渡与跨目录监听重刷（次因）**：① 上游 `#main-body.lay-anim #preview` 带 `0.22s` `flex-basis/width` 过渡与 `edIn` 动画，驾驶舱下 `#preview` 与 `#xterm-host` 同处 `#term-body` 横向分栏，过渡期间每帧触发 `ResizeObserver -> fitActive()` 连续向 PTY 轰炸十余次 `SIGWINCH` 重排；② `fanboxFs.onChanged` 未核对变更文件是否等于当前 `state.selected`，`state.cwd` 下任意无关文件变动都会重跑只读预览的 `openPreview`；③ `liveAgySessions`/`liveDevinSessions` 的 `pgrep` 缺 `-a`（被祖先进程自身调用时漏检当前会话）且 `lsof` 未扩 `maxBuffer`（并发多子代理时易触顶 1MB 默认上限）
- **改法**：
  1. **收紧会话认领与原地接力（`public/app.js`）**：`adoptLiveSessions` 强制要求候选 `x.open === true`，且当前已挂活会话（`cur.open === true`）绝不覆盖；`adoptByHost` 与 `checkSessionTabsAlive` 支持同 tab 旧会话退出/fork 后直接原地接力新活会话，不经 `sessionAgent = null` 中间态、零 WebGL 拆装
  2. **补齐单会话库真实活跃时间与探活缓冲（`server.js`）**：`agyConvMeta` 提取单会话 `.db`（及非空 `.db-wal`）真实写入时间与摘要库 `lastT` 取 `Math.max`；`liveAgySessions`/`liveDevinSessions` 补 `pgrep -a` 与 `lsof` `16MB maxBuffer`
  3. **消除分栏过渡抖动与无关重刷（`public/style.css`、`public/app.js`）**：`#app.cockpit #preview` 显式设 `transition: none !important; animation: none;` 单帧到位；`fanboxFs.onChanged` 仅在变更文件命中 `state.selected` 时刷新预览
- **实测验证（2026-12-02）**：8 项红→绿回归测试全过（复现原代码 3 态标题跳变 + 2 次 WebGL 重建 + 2 次 `fit()` 重排 → 修复后 0 跳变 / 0 重建 / 0 重排）；空转装置跑真实数据验证 `super baa迭代` `lastT` 同步至真实 `.db` 写入时间且当前 FanBox 会话呈 `running`；经 CDP 9223 热补正在运行的实例实测 `t1` 稳锁 `super baa迭代`、`webglDisposed = 0`、`#preview` `transitionDuration = 0s`

### 28. v1.7.4 驾驶舱预览默认悬浮抽屉（零终端重绘）& Prompt XML 标签 Markdown 渲染修复（6b5381f）

- **根因**：
  1. **长会话开关右侧预览闪屏重绘 2~3 秒**：驾驶舱原采用 `#term-body` flex 并排挤压布局，开/关右侧预览会让 `#xterm-host` 宽度对半变化（如 `224 ↔ 120` 列），触发 `xterm.onResize` → `fanboxPty.resize` 发送 `SIGWINCH`。前端 xterm 重排 5000 行仅需 `4.5ms`，真正耗时 2~3 秒的是底层 `agy` CLI 收到列宽变更后清屏重绘整个长对话历史
  2. **含 XML 分区标签的 Prompt Markdown 展示错乱**：`<role>`、`<system_confidentiality>`、`<work_protocol>` 等独占一行的非标准 HTML 标签会触发 CommonMark HTML Block（吞到下一个空行），导致首段及无空行的整块列表完全停止 Markdown 解析（`**`、反引号、列表全裸奔），且反引号内标签名落入 DOMPurify 被剥离成空反引号、外层结构标签本身消失；同时触发 Milkdown Crepe 试错创建后再判有损销毁回退
- **改法**：
  1. **驾驶舱右侧预览默认悬浮抽屉 + 顶栏一键切并排（`public/style.css`、`public/app.js`）**：`#app.cockpit #term-body.pv-overlay` 下 `#preview`（`:not(.is-max):not(:has(.imgedit-tools))`）改为 `position: absolute` 右侧覆盖抽屉（`--cockpit-pvw` 控宽、左边缘拖拽条精确贴边、柔和左投影），开/关/拖拽/切 tab 均跳过 `animateLayout()` 与 `term.fitActive()`，零 `ResizeObserver`、零 `SIGWINCH`；预览顶栏新增「单次固定并排 / 浮层覆盖」图标按钮（v1.7.7 起改为仅当次打开生效、关闭即恢复默认悬浮，见第 31 节），按需切并排时才触发一次 `term.fitActive()`
  2. **Prompt 自定义 XML 标签预处理与直进阅读态（`public/app.js`、`public/style.css`）**：`mdHtml()` 接入 `preprocessXmlMd()`（跳过围栏代码块与行内反引号、保留全部标准 HTML5 标签与 URL 自动链接）：独占一行的配对自定义标签转为带标签徽章与左色条的 `.xml-block` 卡片并插入空行恢复内部完整 Markdown 解析，未配对标签渲染为 `.xml-tag-line`，行内裸自定义标签转义为 `code.xml-inline-tag` 防被 DOMPurify 吞空；`mdEditor()` 检出 `hasCustomXmlBlock` 时直接跳过 Crepe 试错直进只读阅读态
- **实测验证（2026-12-03）**：在活 Electron 实例（CDP 9223）实测：① 真实 `prompts/router-catx.md` 渲染出全部 6 个 `.xml-block`、5 条有序列表、37 条无序列表、26 处加粗，零裸星号/零空反引号，且嵌套标签/孤立标签/代码块内标签/标准 `<details>`/`<style>` 注入拦截全部通过；② 悬浮抽屉模式在 5000 行历史会话上完整走完「打开预览 → 拖拽调宽 `960→780px` → 全屏 `2560px` → 退出全屏 → 关闭预览」，全程 `#xterm-host` 宽度变化 `0px`、`ResizeObserver = 0`、`fanboxPty.resize = 0`，截图肉眼核验卡片排版与列表缩进正常

### 29. v1.7.5 终端光标逢 8 列横跳与中文输入法防跳动保护（a9f43d6）

- **根因**：
  1. **非标准幽灵制表位导致光标逢 8 列悬空 +8 格来回横跳**：若某条输出/乱码向终端吐出过 stray `ESC H`（`\x1bH`）或 C1 `HTS`（`0x88`），xterm `tabSet()` 会在当前列（如 `col=106`）永久钉入非 8 倍数制表位且不关 tab 永不清零；`agy` 底层 `bubbletea v2 / ultraviolet` 重绘完底部状态栏（约 `col=125`）后，对 8 倍数目标列（如 `56/64/72`）会发 `CBT`（`\x1b[nZ]`，向左跳 n 个制表位），途径 `106` 多占 1 步导致光标恒定偏右 +8 格悬空（`56→64`、`64→72`、`72→80`），敲下个非 8 倍数字又走绝对定位弹回，形成打字时行内反复横跳
  2. **DEC Mode 2026 同步输出期间 IME 锚点与拼音框未锁**：`agy` 每敲 1 个汉字或 `busy` 每 100ms 都重绘 44 行整屏（~9KB 拆成 10~12 个 IPC 分片，首尾包 `\x1b[?2026h ... \x1b[?2026l`）；`@xterm/xterm@6.0.0` 仅在 `RenderService` 锁了 WebGL 画布渲染，却未在 `_syncTextArea()`、`CompositionHelper.updateCompositionElements()`、`handleCursorMove()` 检查 `decPrivateModes.synchronizedOutput`，导致每帧 1ms 内把 `<textarea>` 和 `.composition-view` 按中途扫描假坐标满屏连甩 10+ 次
  3. **拼音启动首帧残影闪回旧坐标**：`CompositionHelper.compositionstart()` 给 `.composition-view` 加 `.active` 时未同步坐标，先在上次输入遗留的 `left/top` 闪现一帧，0.3ms 后 `compositionupdate` 才移到当前光标
- **改法（`public/app.js` `term.bindCursorImeGuard`）**：
  1. 初始化时清理 `normal`/`alt` 缓冲中所有非 `tabStopWidth`（8）倍数的残留制表位，并覆写 `core._inputHandler.tabSet = () => true` 拦截后续 stray `ESC H` / `C1 HTS`
  2. 在 `decPrivateModes.synchronizedOutput === true` 期间拦截 `_syncTextArea`、`updateCompositionElements`、`handleCursorMove` 并置 dirty 标记，在 `onRender` / `onWriteParsed` 且 `synchronizedOutput === false` 时一次性按序 flush 对齐
  3. 包装 `compositionstart()`，切 `active` 后立即调 `updateCompositionElements(true)` 对齐当前光标坐标
- **配套修复（仓库外 `~/bin/fanbox`）**：macOS `/bin/bash` 3.2 在 UTF-8 locale 下会把变量后紧贴的全角中文标点首字节吞进变量名触发 `set -u` 报 `unbound variable`，将第 31 行 `$PID，` 与第 61 行 `$LOG）` 统一改为 `${PID}` / `${LOG}`
- **实测验证（2026-12-03）**：在活 Electron 实例（CDP 9223）双轨实测：① 线上 5 个活 tab 热补实测 1.5s 拦截 75 次（长跑累计 92,133 次）同步输出中途非法锚点跳跃，清除 `t3` 幽灵制表位 `106` 后打字光标悬空横跳消失；② 独立离屏 `Terminal` 实例加载真实 `bindCursorImeGuard` 代码跑 4 项回归测试全过（未保护基线 `\x1b[1;107H\x1bH\x1b[1;126H\x1b[7Z` 落 `80` → 保护后精准落 `72` 且非标准制表位 `[]`、`sync=true` 期间 `textarea` 坐标锁死并在 `?2026l` 帧尾精准落位、`compositionstart` 零闪回旧坐标、重复调用幂等）

### 30. v1.7.6 预览区调用本机应用/编辑器打开后自动收起右侧预览（9d319d4）

- **改动（`public/app.js` `openFromPreview`）**：右侧预览顶栏「↗ 打开」（`default`）、「`>_` 在编辑器打开」（`editor`）以及跟随产物卡「打开」统一走 `openFromPreview(path, withApp)`——调起本机应用前若有未落盘自动保存改动先执行 `autosaveFlush()`，`/api/open` 返回 `ok: true` 且当前预览未切走其它文件/标签时自动调用 `closePreview()` 收起右侧预览并解绑当前 Tab 的 `cockpitFile`；打开失败或点击「在访达显示」保留预览不误关
- **实测验证（2026-12-04）**：经 CDP 9223 热补正在运行的实例并跑 5 项回归实测全过（「↗ 打开」与「`>_` 在编辑器打开」均自动收起预览并清空 `#preview-body`、「在访达显示」与 `ok: false` 保留预览、`autosaveFlush` 严格先于 `/api/open` 执行，悬浮抽屉模式下全程 `fanboxPty.resize = 0`）

### 31. v1.7.7 右侧预览 Pin 改为仅当次打开生效（关闭/重开自动恢复默认悬浮）（6c9a9b9）

- **根因**：初版将右侧预览固定并排状态存入全局 `localStorage`，导致在任意 Tab 点一次固定后，跨 Tab 打开预览、关闭后再打开预览乃至重启后都一直处于挤压终端的并排状态
- **改法（`public/app.js` `cockpitPreviewDocked` / `setCockpitPreviewDocked`）**：移除全局持久化并在启动时自动清理历史残留键；将 `_docked` 降级为当次预览实例的纯内存瞬态属性（不进 `fb_term_tabs` 快照、不跨 Tab 共享）——每次从隐藏态新开右侧预览或点开新文件一律默认 `_docked = false`（悬浮覆盖零重排），点击顶栏固定按钮仅对当次打开的预览生效，一旦关闭该预览（`✕` / `Esc` / 本地打开自动关）立即销毁固定状态并将 `#term-body` 复位回 `.pv-overlay`（从已固定状态关闭或切走无预览 Tab 时重算一次终端回满全宽）
- **实测验证（2026-12-04）**：经 CDP 9223 热补运行实例跑 6 场景全链路回归全过（首次打开默认悬浮 `0 fit`、单次点击固定且 `localStorage` 为 `null`、跨 Tab 打开预览保持默认悬浮、切回未关闭预览保持当次固定、关闭后同 Tab 重开恢复默认悬浮 `0 fit`、直接点开另一文件恢复默认悬浮、`fb_term_tabs` 快照零 `_docked` 残留）

### 32. v1.7.8 侧栏 Agent 项目展示上限提升至 50（152a9d0）

- **改动（`server.js` `agentProjects` / `agyConvMeta`）**：将 `agentProjects()` 返回的近 30 天活跃项目上限从 `20` 提升至 `50`（与每项目 50 会话对齐），并同步将 `agyStepCache` 容量上限从 `500` 扩至 `2000`，避免项目数增多后触发缓存反复清空重扫 SQLite；`skillsData` 注释一并同步
- **实测验证（2026-12-07）**：① 空转装置跑真实数据：`agentProjects` / `agentSessions` 从 20 个扩至 38 个项目（260 条会话、热轮询 65ms、`agyStepCache=168`、当前 FanBox 会话 `9b1f6882` 呈 `open: true, status: running`）；模拟 65 个项目精确截断在 50 个；② 经 CDP 9223 实测侧栏渲染 50 个 `.proj-li` 正常且 `#sidebar`（`overflowY: auto`）可顺滑滚到底部第 50 项，测完恢复现场

### 33. v1.7.9 OSC 8 `file://` 中文 `0x9C` 截断链接兜底修复（a71c804）

- **根因**：`agy`（1.5.27）将未转码的中文 `file://` 路径写入 OSC 8 超链接，其内嵌 Go ANSI/排版解析器（`charmbracelet/x/ansi` + `uax29.oscLengthC1`）按字节扫描时把 UTF-8 多字节里出现的 `0x9C`（如 **本、朱、果、在、地、场、月、有、最、机、作**）误判为 8-bit C1 `ST` 提前终结超链接：
  - 底层 URI 在该字处拦腰截断并残留无效字节 `U+FFFD`（如 `.../研究计划-粤港澳大湾区资`、`.../2026-12/`、`.../DAComp/评测结`），点击时 `/api/locate` 按残缺名找不到文件；
  - 单行/回流场景把后半段 URI 漏印到屏幕上（正文色紧挨蓝色链接文字），折行场景则仅首行保留同 `linkId` 完整 URI、续行被截断
- **前后端四层兜底（不改上游正常链接行为，仅在 URI 含 `U+FFFD` / `%EF%BF%BD` 时介入）**：
  1. **前端信息提取与右键修复（`public/app.js` `inspectOscFileLink` / `resolveOscHoverLink` / `oscLinkHandler` / `openTermPath`）**：① 按 xterm `_oscLinkService._entriesWithId` 反查同 `linkId` 完整兄弟 URI（覆盖 `果` 等目录名在折行续行被截断的全部场景，含 `low-` + 漏出尾段拼接）；② 提取下划线区域按前景色拆分「漏出 URI 尾段」与「第 2 段真实链接展示名」（避免粘入后续切回正文/默认色的散文），并保留 `#L` 跳行信息；③ `hover` 同步修复 `sess._hoverLink`，右键「复制路径」直接拿到完整路径
  2. **服务端缺字桥接与粘连剥离（`server.js` `locateTruncatedPath` / `walkGluedPath` / `locatePath`）**：① 按 `parentDir` + `segPrefix` + `<1 个缺失字符（优先含 0x9C）>` + `segSuffix/restPath` 实盘 `readdir` + `stat` 精确还原，**同时覆盖文件名截断（首/中/尾）、目录名截断（含单字 `0x9C` 目录与路径多处 `0x9C`）、跨目录文件及自定义描述性链接文案**；② 无前景色区分时用整段下划线文本做前缀扫描 + `walkGluedPath` 逐层最长真实路径步进剥离粘连展示名；③ 历史折行滚出缓冲区时把修复后的目录加入多根搜索并按路径后缀优先排序；④ 非路径描述文案禁止盲目喂给 Spotlight，杜绝误开系统目录
- **实测验证（2026-12-09）**：① 空转装置跑 13 组服务端用例 `13/13` 全过（真盘 `研究计划-...资本...docx` 含/无色分 + 描述文案、跨目录 `朱琳 V6.docx` `%20` 空格、单行 `评测结果` 目录 `果` 含/无色分、折行滚出后缀匹配、行 106 兄弟拼接、合成多 `0x9C` + `#L42`、单字 `果/` 目录、正常中文 `胡秋琳 V3.docx` 无回归、2 组不存在文件负例严格 `found: false`）；② 经 CDP 9223 实测运行中 `Evaluate DACom`（`t65`）全部 7 条真实 `评测结` 断链 + 模拟 `t78`（本/朱/单行果/胡秋琳）`11/11` 点击定位与右键 hover 全过；未重启正在使用的实例

### 34. v1.8.0 多 Tab/分组完整重启恢复、WebGL 按需 LRU 与 `agy` 定时任务一键重挂（bea032b）

- **问题背景**：① 原 `restore()` 硬编码 `.slice(0, 16)`，开启超过 16 个标签（如 21 个）时第 17 个及之后的标签与分组成员会被静默截断丢弃，且多标签并发创建 `WebglAddon` 会撞穿 Chromium 单页 16 上限引发 FIFO 强杀；② `agy` 的 `schedule` 定时任务（Cron / Timer）存放在进程内存里，FanBox 重启发 `SIGTERM` 后即销毁，交互模式下 `agy --conversation` 恢复会话后不会自动重挂
- **改动**：
  1. **多 Tab/分组完整恢复与 WebGL 按需 LRU（`public/app.js` `restore` / `newTab` / `activate` / `mountWebgl` / `loadGroups` / `saveGroups`）**：恢复上限从 16 放宽至 50；恢复期后台标签传 `{ deferWebgl: true }` 量完真实列宽即隐藏、仅前景激活标签立刻挂载 WebGL，切到后台标签再由 `recoverWebgl` 按需秒装；`mountWebgl` 引入 `MAX_WEBGL = 12` LRU 主动回收最久未访问的隐藏后台标签，彻底杜绝撞穿 16 上限；`loadGroups` 兼容空数组回退 `saved.groups` 并回写 `fb_term_groups`，`saveGroups` 同步刷 `persistTabs()`
  2. **服务端活跃定时任务精准提取（`server.js` `readAgyActiveSchedules` + `GET /api/session-schedules`）**：结合单会话 SQLite `steps(step_type=132 AND status=2)` 与 `transcript.jsonl` 精准识别运行中的 `schedule`（`Cron` / `Timer`），自动排除 `run_command`/子代理及已触发/已取消/已停止任务；提取完整 `CronExpression`/`ExactTiming`/`IsDaemon`/`MaxIterations`/`DurationSeconds`/`TimerCondition` 与原定触发时刻 `targetAtMs`（一次性 Cron 借 `cronNext` 推算、Timer 按 `createdAt + DurationSeconds` 计算）；按 `.db + -wal + transcript.jsonl` 联合签名缓存（热读 1ms）
  3. **运行期快照 + 重启顶部确认条一键错峰重挂（`public/app.js` `syncSessionSchedules` / `refreshScheduleRestoreBar` / `runPendingScheduleRestore`、`public/style.css` `.sched-restore-bar`）**：每 20s 周期同步运行中 `agy` 会话的定时任务进 `fb_term_tabs[].schedules`（`beforeunload` 同步落盘，抗 `kill -9`）；重启恢复时静默跳过停机期间已过期的一次性任务，对仍有效的任务在 `#terminal-panel` 顶部渲染零 `SIGWINCH` 悬浮确认条（展示总数、可展开明细并单独移除或忽略）；点击「一键恢复」后逐 tab 等待 `agy` `>` 输入框静默就绪、发指令前实时复查 `/api/session-schedules` 幂等防双挂、按当前时刻动态重算 Timer 剩余秒数，错峰 2.5s 以括号粘贴 + 180ms 延时回车下发重挂指令（复用原 `task-xxx` 历史 Prompt）
- **实测验证（2026-12-09）**：① 空转装置跑真实 21 个运行中 tab 与非法 ID 校验 `13/13` 全过，精准识别全部 9 个活跃定时任务（8 个 2026-12-10 09:00 + 1 个 2026-12-09 23:00），自动排除 `t75`/`t80` 运行中的 shell 命令，热读 1ms；② 经 CDP 9223 跑 7 项前端回归全过（过期静默过滤、幂等匹配、Cron/Timer 动态剩余秒数指令生成、9/9 活 `agy` tab `isAgyPromptReady` 命中、悬浮确认条渲染/明细展开/单条移除/忽略与 `0` 终端列行重排、`loadGroups` 空数组回退、`mountWebgl` `MAX_WEBGL=12` LRU 保护前台回收最老后台）

### 35. v1.9.0 单 Tab / 跨全部 Tab 终端全文检索跳转 & 20,000 行缓冲扩容（8ee8f37）

- **需求背景**：多开 15+ 终端标签且长对话动辄数千行时，FanBox 仅有面向本机文件的 `⌘K` 检索，缺乏对终端对话内容的站内检索与点击跳转定位；原 `scrollback: 5000` 对超长会话容易顶出早期历史
- **改动（`public/app.js` `termSearch` + `scrollback: 20000`、`public/style.css` `.term-search` / `.ts-deco-*`；`public/index.html` 零改动）**：
  1. **双模式悬浮检索面板（`#term-search` + 顶栏 🔍 按钮 `#term-search-btn`）**：动态挂载于 `#terminal-panel` 右上角（零布局挤压、零 `SIGWINCH`），支持 `⌘F`（当前 Tab，焦点在右侧 `#preview`/Monaco 时不劫持编辑器查找）、`⌘⇧F`（跨全部已开 Tab 分组检索）、`Tab` 键秒切范围、`Aa` 区分大小写、`⌘G`/`⌘⇧G`/`↑`/`↓`/`↵` 顺序翻跳与 `Esc` 关闭归还焦点；macOS 仅拦截 `⌘` 组合键，不抢终端 `Ctrl+F` 光标右移；划选单行短文本按快捷键自动预填关键词，中文输入法组合态（IME）防抖不卡顿
  2. **20,000 行缓冲与分帧缓存引擎**：将 `new Terminal` 的 `scrollback` 从 `5000` 扩至 `20000`（实测 224 列按需分配约 `2.625 KB/行`，满载单 Tab ~55MB、日常 15~20 Tab ~250~350MB）；扫描期合并 `isWrapped` 软折行构建逻辑行快照，以 `(_outSeq, buf.length, baseY, cols, type)` 五元组缓存防脏读、10ms 时间片分帧扫描不阻塞主线程（关闭搜索即清缓存零常驻内存），并节流中间态列表重绘
  3. **精准滚动与 CJK 双层高亮定位**：点击结果或键盘翻跳时自动切到对应 Tab、将目标行滚至视口偏上 1/3 处；通过 `mapRowCharsToCols` 逐 cell 精确换算 CJK 双宽字符及跨软折行列坐标，在终端叠加整行柔光带（`.ts-deco-row`）+ 命中词高对比框（`.ts-deco-hit`）与静默选区（`_suppressAutoCopy` 保护不覆盖系统剪贴板）；跨 Tab 键盘预览时不抢走输入框焦点，结果项配 `scroll-margin-top: 34px` 避开粘性分组头遮挡
- **实测验证（2026-12-10）**：① 离屏 `Terminal` 6 项回归测试全过（20 列窄屏 CJK 跨软折行 `ABC关键词` 与 ASCII 跨折行 `WRAP_KEYWORD` 零偏移选区、`Aa` 大小写切换、19,502 行压测冷扫 `32.5ms`/热搜 `0.6ms`/精确跳转 `L1` 与 `L5001`、`_outSeq` 缓存失效、关闭清理装饰与缓存 + `0` 次误写剪贴板、`5000→20000` 运行期扩容保历史）；② 经 CDP 9223 热注入正在运行的 15 Tab 实例端到端实测并截屏肉眼核验：15 Tab 合计 2,199 条命中冷扫 `204.6ms` / 热搜 `6.8ms`，跨 Tab 点击跳转 `t22` 精准定位、`fanboxPty.resize = 0`、粘性组头零遮挡、关闭后完整复原现场

### 36. v1.9.1 `agy` 内联模式多行输入撑高防吞行（a39ea50）

- **问题根因**：`agy 1.5.27`（bubbletea/ultraviolet 内联模式）仅维护当前 `rows` 高度的可见屏 diff。当用户多行输入撑高输入框 `d` 行时，`agy` 在 DEC 2026 帧内用 `CSI nA` 原地向上平推并覆写可见屏顶上 `d` 行，但不把被顶出的行推入终端 scrollback（独立 PTY 实测 `fanbox`/`iTerm.app`/`ghostty`/`Apple_Terminal` 四终端完全一致复现），导致历史区末尾（`baseY - 1`）与可见屏首行（`baseY`）之间出现 `d` 行内容黑洞；删行缩回或提交后 `agy` 才会重绘/刷出这些行
- **改动（`public/app.js` `bindAgyInlineScrollbackGuard`）**：
  1. **DEC 2026 原子帧对比与精准隔离**：在 `setModePrivate(2026)`（进入同步输出前）与 `resetModePrivate(2026)`（帧解析完、渲染前）对比普通缓冲可见屏；严格限定 `agy` 会话（跳过 Claude Code / Devin / alt-screen），通过底向扫描全宽 `─` 分隔线 + `> ` 定位输入框 `{ top, bottom, height }`
  2. **三态守卫（补存 / 弹出 / 提交去重）**：
     - **增高补存**：`dy === 0` 且输入框真实增高（`afterBox.height > before.box.height`）、上方内容区精准上移 `d` 行 → `BufferLine.clone()` 完整保留 ANSI 色板、OSC 8 超链接与 `isWrapped` 软折行，通过 `normalBuf.lines.splice(ybase, 0, ...)` 插入历史区并同步 `ybase`/`ydisp`（用户上翻阅读历史时不跳屏）、滚动条与 `sess._outSeq`
     - **缩回弹出**：`dy === 0` 且输入框真实缩回、新露出顶行与暂存尾部原文完全一致 → 原子从 `ybase` 前弹出防重复
     - **提交/刷新去重**：`dy > 0` 时若紧随暂存区后检测到 `agy` 重绘了暂存行则原子去重（全空行需附带下一行锚点防误删）；未重绘且历史区推进超过一屏则永久提交保留；同时挂接 `onTrim`（满载 20,000 行环缓冲移位）、`onResize` 与 `ED 3`/`reset` 清理钩子，绝不误删非暂存历史
- **实测验证（2026-12-10）**：① 基于 3 组真实 `agy 1.5.27` PTY 原始录屏（22 行长回复→增高 6 行→删 2 行→提交、一次性粘贴 6 行+超限滚动+状态栏折行、全删回空框）与 10 组合成边界用例跑 `16/16` 全过（含 ANSI 颜色与 OSC 8 属性保真、满载环缓冲 `_startIndex > 0` 移位、`top === 0` 极限撑满再缩回、上翻阅读零跳屏、`/clear` 与 Claude/Devin 零误触发、`Marker` 行号同步、`224×44` 压测 `0.14ms/帧`）；② 经 CDP 9223 热补至正在运行的 14 个标签并接入新建 Tab 钩子，实测 `bindCursorImeGuard` + `bindAgyInlineScrollbackGuard` + `termSearch` 协同通过，`14/14` 标签 `ybase + rows === lines.length` 零异常

### 37. v1.10.0 / v1.10.1 终端复制自动清理空格与 TUI 硬折行（f568ccf, 3ebd4ba）

- **问题根因**：`agy`（Go `glamour`/`bubbletea`）在渲染回复时用显式空格字符（`0x20`）将每行铺满至终端右边界（如 224 列铺至第 221 列），空行亦写满 2~221 个空格，同时给正文加 2 格左边距、给代码块/提示词框加 4 格左边距（2 格文档 margin + 2 格代码块外壳），并按终端宽度写入硬换行；xterm.js 的 `getTrimmedLength()` 仅跳过空 cell（`code === 0`）不裁剪显式空格，导致复制出的内容 60%+ 是行尾填充空格，粘入窄输入框即撑出大片空白与腰斩断行
- **改动（`public/app.js` `cleanCopyEnabled` / `setCleanCopy` / `getCleanedSelection` / `cleanBufferRange` + ⚙ 设置面板开关 + 右键「复制原文」）**：
  1. **四路终端复制全覆盖**：统一接管 `⌘C`/`Ctrl+C`、右键「复制」、划词即复制（`onSelectionChange`）与系统菜单「编辑 → 复制」（`host` 捕获期拦截 `copy` 事件），不影响右侧文件预览区/编辑器与路径复制；矩形列选（Alt+拖拽）保持列对齐语义仅清行尾空白与 NBSP
  2. **去尾随空格 + 外壳感知顶格 Dedent**：无条件清每行末尾空格与纯空格假空行、将 `\u00a0`（NBSP）归一为普通空格；结合 `xterm.getSelectionPosition()` 与 cell ANSI 色彩结构（不写死皮肤 RGB：识别 `agy` 2 格文档 margin 与 `0..1 def + 2..3 RGB + 4 palette/bgDef` 4 格代码块外壳），先按行剥除 TUI 外壳，再按选区剩余真实缩进最小值做公共左缩进 Dedent——导语与提示词框全部顶格，同时完整保留框内二级列表缩进、Java/Python 代码块相对缩进与表格竖线对齐；跳过末行手滑多拖到下一行左侧边距的假空尾行
  3. **屏宽溢出证明的 TUI 硬折行还原**：利用 xterm cell 原生 `getWidth()` 统计下个不可拆词宽 `firstTokW`，对 `agy` 文档区（`isAgy && shellMargin >= 2`）直接锚定 `cols - 3` 排版右边界（不依赖 `ultraviolet` diff 渲染器把每行尾都铺满空格，修复 `padEnd` 停在 `visEnd` 或历史残影列时漏拼 `37.4 分钟降至 20.6\n分钟）` / `（MoM\n+54.9%）` 的问题），以严格溢出证明（`visEnd + 1 + firstTokW >= wrapW` 或顶边硬切）替代 55% 粗阈值，同时覆盖孤立列表符（`•`/`4.`）与下行为超长无空格中文/路径的折行；排除表格框线/分隔线/列表项（含全角 `3）`、`（1）`）/代码语句开头、整行加粗标题（`isHeadingLike`）及中文句末标点（`。！？：；`），精准区分需插空格与无缝拼接（`-`/`/`、小数点/后缀/版本号 `.` 及顶边硬截断）
  4. **可配开关与逃生口**：⚙ 设置面板新增默认开启的「复制清理空格与折行」（`localStorage` `fb_term_clean_copy`）；右键有选区时并列提供「复制原文」逃生项
- **实测验证（2026-12-10 ~ 2026-12-11）**：① 初版经 CDP 9223 提取磁盘真实方法热注入在线 15 Tab 实例跑 23 项断言 + 补测全过（4,095 字原样本净化至 1,453 字，500 行压测 `6.6ms`）；② v1.10.1 在线复现 `t39` `r=339` `padEnd=177`/`166` 瞬态 100% 重现旧版断行、新版稳定拼回 `37.4 分钟降至 20.6 分钟）` 与 `（MoM +54.9%）`，全量扫描 15 Tab 额外召回 39 处真折行且 0 误拼（含全角 `3）`、用户手动短回车、严格溢出与表格回归 12/12 全过），并直接热补生效于运行中实例

### 38. v1.11.0 OpenAI Codex CLI (`codex`) 四引擎驾驶舱接入（42d61ed）

- **配套 `~/bin/codex` 统一包装器（取代旧 `.zshrc` 桌面皮肤函数）**：移除 `~/.zshrc` 中指向 `codex-dream-skin` 的旧 `codex()`/`codex-cli()` 函数，新建 `~/bin/codex` 直指 `/Applications/ChatGPT.app/.../CodexCLI.app/Contents/MacOS/codex`：
  - 交互会话（新建 / `resume` / `fork`）默认注入 `--no-daemon`（CLI 进程独立持有 `thread-writer-locks/<uuid>.lock`、退出秒释放，避免后台 `managed-daemon` 脱离 `FANBOX_TERM_ID` 且不撒锁造成假在线与桌面 App 死锁）、`--no-alt-screen`（内联模式保留原生 20k scrollback、划词复制与 `⌘F` 检索；设 `CODEX_FULLSCREEN=1` 可临时关闭）与 `--dangerously-bypass-approvals-and-sandbox`（免审批最高权限，与 `claudex`/`agy`/`devin` 拉齐）
  - 非交互/管理子命令（`exec`/`review`/`doctor`/`mcp`/`app-server` 等，支持跳过前导 `-c` 选项识别）100% 原样透传；`agents` 子命令仅注入 `--no-daemon --no-alt-screen`
- **四引擎同树混排、探活与四态对齐（`server.js`）**：
  - `listCodexSessions` 读取 `~/.codex/state_5.sqlite`（WAL + 当前生效 `model_provider` 联合签名缓存），自动剔除子代理（`thread_source='subagent'`/`source LIKE '{"subagent":%'`/`attached_thread_parent_id IS NOT NULL`）、`gpt-worker` 无头审查任务（`source='exec'`）及非当前 `config.toml` 生效渠道的老会话（如已注释的 `sankuai`，切回时自动切换）；桌面 App 聊过的同渠道会话（`source='vscode'`）天然可直接在 FanBox 续聊
  - `liveCodexSessions` 用 `pgrep -a -x codex` + `lsof`（16MB `maxBuffer`、超时保旧缓存）定向反查 `~/.codex/thread-writer-locks/<uuid>.lock → pid`，并接入 `sessionHost` 读 `FANBOX_TERM_ID` 实现本地 Tab 认领、点击切换与外部宿主（含 Codex 桌面 App）防双开
  - `codexLiveTurns` + `codexRolloutTailSignal` 仅对活会话索引点查 400MB+ 的 `~/.codex/thread_history_1.sqlite`（`<10ms`）与 rollout 尾 8KB，判定 `waiting` / `running`（`inProgress` 10 分钟保护防僵尸） / `done`
  - `readCodexConfig` / `readDefaultAgentModels` 解析 `config.toml` 顶层 `model`（未显式配置且走 `openai` 时从 `models_cache.json` `visibility='list'` 最小 `priority` 项推算默认模型 `gpt-6.2-sol`），默认模型走裸 `codex resume {id}`、非默认模型追加 `--model '<model>'`
- **前端四引擎交互与隔离适配（`public/app.js` + `public/assets/agents/codex-badge.svg`）**：
  - 不修改上游纯黑 `codex.svg`（防 merge 冲突），新增翡翠青绿渐变 `codex-badge.svg` 保证暗色蓝莓皮肤清晰可辨
  - `SESS_AGENTS` / `sessUI` / `buildSessionResumeCmd` / 项目行 `＋` 四选一新建菜单 / `launchAgent` 全部接通 `codex`
  - 暂沿用 `agy`/`devin` 同款 **1.42 舒展行高 + `.is-agy` 垫图柔暗** 并打标 `.is-codex`；`locateInputBox` 与 `cleanBufferRange` 补充支持 Codex `› ` 提示符（↑/↓ 边界、鼠标点击落光标、空框 placeholder 识别与复制防误拼无缝生效）；`bindAgyInlineScrollbackGuard` 显式排除 `codex` 与 `? for shortcuts` / `OpenAI Codex` 底栏防误触
- **实测验证（2026-12-12）**：① 空转装置跑真实数据 + 真实 `~/bin/codex resume 01a2360e...` PTY 端到端联调：`readCodexConfig` / `readDefaultAgentModels` 四引擎齐备、`listCodexSessions` 精准收口 5 条当前 `openai` 会话（0 子代理 / 0 `exec` / 0 停用 `sankuai`）、5 项状态机断言全过、当前 FanBox `agy` 会话 `d1f0db36` 保持 `open: true, status: running`、活 PTY 探活精准命中 `pid` + `FANBOX_TERM_ID='t_codex_e2e'` 且退出即释放锁（0 残留 `managed-daemon`）；② 经 Electron CDP 9223 跑前端回归全过：`codex-badge.svg` 加载成功、`buildSessionResumeCmd`、离屏 xterm `locateInputBox`/`arrowBoundary`（空框 placeholder + 单/多行）、`bindAgyInlineScrollbackGuard`（已认领与裸 shell 均 `0` 误触发）、`applyAgentStyle` `1.42↔1.2` 与 `cleanBufferRange` `› ` 断行保护全部通过

### 39. v1.12.0 终端输入区 txt 级编辑体验（全选 / 选区删改 / 剪切 / 粘贴替换 / 撤销重做）（de94215）

- **需求背景**：在终端四引擎输入区（Claude Code `❯` / Antigravity `>` / Devin `❭` / Codex `›`）撰写提示词时，原生终端不支持文本编辑器习惯的「选中按删除、选中直接打字/粘贴替换、`⌘A` 全选输入区、`⌘X` 剪切、`⌘Z`/`⌘⇧Z` 撤销重做」，且 `onSelectionChange` 划词即复制会覆盖系统剪贴板导致无法「外部复制 → 选中输入框 → `⌘V` 替换」
- **前后端改动（`public/app.js` + `electron/main.js`）**：
  1. **输入区精准选区与剪贴板保护（`getInputSelection` / `selectInputAll` / `onSelectionChange`）**：严格限定 `locateInputBox` 框内 `[startY..endY, col 2..eol]`（顺手修复 `locateInputBox` 对 Codex 空续行单空格 `" "` 识别断链），绝不干扰上方 AI 历史输出；`⌘A` 仅全选输入区文字（空框时亦拦截防浏览器整页变蓝）；输入区划选与 `⌘A` 全选跳过自动复制保护剪贴板，`⌘C` / `⌘X` / 右键菜单继续同口径写入纯文本（无提示符与缩进壳）
  2. **相对行号 + `onWriteParsed` 逐行闭环删改与串行排队（`_moveInputCursorTo` / `_deleteInputBackTo` / `runInputEdit` / `_writeInputTextRaw`）**：用相对偏移 `relRow = y - box.startY` 免疫满屏贴底输入框收缩时行号下移漂移，逐行清至行首后单发 `\x7f` 跨行再读真实落点列，彻底消除软折行与硬换行差 1 格风险；异步删改期间后续键入暂存 `bufferedKeys` 完成后顺序补发防丢字；支持英文、数字、豆包中文标点、中文 IME（`compositionstart` 捕获期冻结选区、`compositionend` 取消保留/上屏替换）及 `⌘V`/右键/菜单粘贴（含图片路径）直接替换选区；多行还原按行分片 + `\x1b\r` 防触发 `[Pasted text]` 折叠；选区态下 `←`/`→` 落至选区首尾、`Esc` 清选区
  3. **每 Tab 独立 Undo/Redo 快照栈（`captureInputUndo` / `undoInput` / `redoInput`）**：结构化编辑前与日常输入停顿 700ms/切换删改/换行自动记录快照（上限 50 步，裸回车提交清空本轮栈）；`⌘Z` / `⌘⇧Z` 进入串行编辑队列避免连按竞态，清空后还原目标快照
  4. **Electron 原生 Edit 菜单桥接（`electron/main.js` `buildMenu` + `window.__fbMenuEdit`）**：`撤销`/`重做`/`剪切`/`全选` 优先询问渲染进程 `dispatchMenuEdit`（40ms 防双触发），仅在焦点位于终端输入区时接管，焦点在右侧预览/Monaco/搜索框/`⌘K`/弹窗时原样回退原生 `webContents`
- **实测验证（2026-12-12）**：① Electron CDP 9223 离屏全真 TUI 模拟器 `11/11` 全过（单行中英文删改、AI 输出隔离与自动复制保留、`⌘A` 不污染剪贴板 + 3 行清空、快打排队零丢字、IME 取消保留与上屏替换、多行粘贴替换、跨行剪切、贴底 4 行行号漂移+软硬折行混排局部删、零间隔连按两次 `⌘Z` 与 `⌘⇧Z`、选区 `←`/`→`/`Esc`、空框与裸 shell 隔离）；② 经 `node-pty` 驱动真实 `~/bin/codex` 与 `~/bin/agy` 进程完成两行输入 → 选中 `红色` 替换 `蓝色` → `⌘A` 清空 → `⌘Z`×2 → `⌘⇧Z` 全闭环实测 100% 通过（并在真 Codex 实测中提前发现并根治空续行单空格 `" "` 断链）

### 40. v1.13.0 Windows 驾驶舱全量适配、Codex 双引擎、统一记事本级输入编辑与 WebGL 视觉修复（34a75a9，合入 `forwindows`）

- **跨平台底座与 Windows `agy + codex` 双引擎（`server.js` + `electron/main.js` + `electron/preload.js` + `scripts/win/*`）**：
  1. **常驻 Python Helper（`scripts/win/helper.py`）**：零第三方依赖（Python 3 标准库 + Win32 `ctypes`），通过 stdin/stdout NDJSON 提供只读 SQLite 查询、1ms `CreateFileW` + `rstrtmgr.dll` 免提权精准持锁探活（覆盖 `agy` 与 `codex` 活锁）、进程树与命令行快照、`CF_HDROP` 资源管理器多文件剪贴板读取；同步新增 `/api/health`、`/api/session-events`（~1 秒级 SSE 实时变灯）、`/api/session-status-batch` 与带 token 鉴权的 `/api/app/shutdown` 优雅退出接口
  2. **主进程权威代次表、原子占位与 Electron 33 沙箱适配**：`electron/preload.js` 改走同步 IPC `env:init` 适配 Electron 33 preload 沙箱，新增 `fanboxPty` 占位/绑定桥（`claimOpen`/`releaseOpen`/`bindTab`/`unbindTab`/`updateCwd`/`registrySnapshot`）、`fanboxNotify` 原生系统通知桥（点击按 `sid` 精准切回活 Tab；静音开关同步屏蔽系统通知，`public/i18n-dict.js` 同步文案）与 `fanboxWin` 顶栏 Overlay/2s 优雅退出刷盘桥；`server.js` 新增 Origin 端口校验阻断 4568 预览页跨端口 POST 写 4567 接口
  3. **Windows 启停、原生直调与美区出口门禁**：新增多尺寸 `build/icon.ico`、`scripts/win/fanbox.ps1`（支持 `start`/`stop`/`restart`/`status`/`log`/`shortcut`/`install-cmd` 全局 `fanbox` 命令）、`scripts/win/agy-init.ps1`（OSC 9;9 CWD 上报 + 绕开 `.cmd` 原生直调 `agy.exe`/`codex.exe` 默认最高权限与 `--no-daemon --no-alt-screen`）与 `scripts/win/us-proxy-guard.ps1`（动态读取 Clash Verge Rev `mixed-port` 与 TUN 状态，经 `cdn-cgi/trace` 核验 `loc=US` 的 Fail-Closed 门禁，`FANBOX_SKIP_PROXY_GUARD=1` 可临时跳过）
  4. **路径与细节修复**：前端新增 `stripWinExtPrefix` 剥离 Windows `\\?\` / `\\.\` 扩展长路径前缀合并同名项目与面包屑；支持 `config.json` `customRoots` 置顶目录与快捷目录新建即启动；修复已关闭会话点击自锁与冷启预览抽屉残留
- **WebGL 透明垫图修复、Codex 底条优化与字体下拉（`public/app.js` + `public/style.css`）**：
  - `patchWebglBg` 修复 WebGL 透明垫图下 `dim`/`italic` 标志位混入背景色导致纯黑补丁的问题（改用 `BG_COLOR_MASK` 与 `blendFuncSeparate`），同时收敛 Codex CLI 256 色 `#238`（`#444444`）三行灰砖用户消息条：暗色/壁纸改柔和冷灰半透底条，并隐藏首尾纯空白灰底填充行
  - 设置面板新增字体下拉实时切换；Codex 行高切为 `1.2`（`.is-agy` 保留给 `agy`/`devin` 1.42 行高）；`v1.13.1` 顺手修平合并残留的 `newTab` 首帧 `codex` 仍走 `1.42` 导致的二次 WebGL 拆装与两处过期注释（CDP 9223 实测五种引擎 + 裸 shell→codex 过渡零 WebGL 拆装全过）
- **跨平台统一记事本级输入编辑（`public/app.js`）**：
  - 将 v1.12.0 输入区编辑能力与 Windows 端合流重构为 `locateEditableInput` / `getInputSelection` / `cutInputSelection` / `deleteInputSelection` / `applyInputSnapshot` / `undoInput` / `redoInput` / `extendKeyboardSelection` / `dispatchMenuEdit` 统一实现：同时覆盖四引擎多行输入框与 PowerShell 裸 shell 命令行，补充 `Shift+方向键/Home/End` 键盘扩选、`Ctrl+Y` 重做、Windows `Ctrl+A/X/Z` 快捷键矩阵，并保留 `onSelectionChange` 输入区免覆写剪贴板与 `electron/main.js` `window.__fbMenuEdit` 菜单桥（60ms `_stampInputMenu` 防双触发）
- **Windows 专项设计文档**：完整架构与回归核对项见 `docs/FORK-WIN-AGY.md`

## 已知限制

- xterm canvas 渲染与 CoreText 存在先天字形差异，字重 500 追回约九成观感
- `npm run dist` 需先改掉 package.json 里原作者的签名配置（`identity`/`notarize`/`appId`）
- kimi/opencode 的会话不进侧栏（只做 Claude Code + Antigravity + Devin + Codex）
- `projectMemory`（项目记忆页，上游代码）仍按目录名读会话，汉字撞车的目录里会混入别的项目的会话——二开只修了侧栏
- `agy`（1.5.27）OSC 8 `0x9C` 截断导致屏幕多印出的半截重复文字在写出 PTY 前已由上游拼坏，FanBox 仅兜底点击打开与右键「复制路径」
- 重启后定时任务一键重挂仅覆盖 `agy`（依赖运行期快照 + 顶部确认条人工点击触发、各会话消耗一次极短模型轮次调 `schedule`），Claude Code `/loop` 暂未纳入
- 终端全文检索（`⌘F`/`⌘⇧F`）仅覆盖已开 Tab 的 xterm 内存缓冲（末 20,000 行），不检索已关闭的历史会话落盘日志；`devin` 外包 `tmux` 翻页历史位于 `tmux` 缓冲内，xterm 侧仅能检出当前可见屏内容
- `agy` 内联防吞行守卫（`bindAgyInlineScrollbackGuard`）仅作用于默认内联模式（`altScreenMode: "default"`）挂载后的实时 DEC 2026 帧，不追溯修复挂载/热补前已被覆写的历史缺行；若 `agy` 自身高速连删导致 diff 错位 1 行（首行残留旧行），守卫按“宁留不误删”保守放行（备选方案是在 `agy` 配置切 `"altScreenMode": "always"`，但会失去原生 scrollback 与 `⌘F` 历史检索）
- 终端复制的 TUI 硬折行自动拼接基于屏宽溢出与排版结构启发式判定，极端窄屏下的无空格超长独立句仍可能存在极低误拼概率；需原样复制时可用右键「复制原文」逃生口或在 ⚙ 设置中关闭「复制清理空格与折行」

## 验证方式（历次实测手段）

```bash
# 服务端数据
curl -s http://127.0.0.1:4567/api/agent-sessions | jq '.projects[].sessions[] | {id, agent, model, resumeModel, open, status}'
curl -s 'http://127.0.0.1:4567/api/session-schedules?ids=<convId>' | jq .
# UI 实测：带 CDP 启动，Playwright connect_over_cdp 驱动真实 App
fanbox   # ~/bin/fanbox 启动器，已带 --remote-debugging-port=9223；停止 fanbox stop，日志 fanbox log
```

**服务端函数改了、又不想动正在用的实例**：不要另起第二个 FanBox（会再起一套定时任务调度器，重复触发并改写共用的 cron 文件）。改用「空转装置」——加载 `server.js` 但让 `listen`/写盘/`setInterval` 空转，只导出目标函数跑真实数据（2026-10-12 实测可用，v1.3.2 侧栏修正即靠它验证）：

```bash
node -e '
const Module=require("module"),fs=require("fs"),path=require("path"),http=require("http");
const SRC=process.argv[1];
fs.writeFileSync=()=>{}; fs.mkdirSync=()=>{};
http.createServer=()=>({on(){},listen(){},close(){}});
global.setInterval=()=>({unref(){},ref(){}});
const m=new Module(SRC,null); m.filename=SRC; m.paths=Module._nodeModulePaths(path.dirname(SRC));
m._compile(fs.readFileSync(SRC,"utf8")+"\nmodule.exports={agentProjects,agentSessions};",SRC);
m.exports.agentSessions().then(d=>{console.log("侧栏项目数:",d.projects.length);process.exit(0)});
' "$PWD/server.js"
```
