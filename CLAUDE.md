# FanBox 二开仓（fork 自 alchaincyf/fanbox）

个人二开版：Codex 式 session 驾驶舱。上游是活跃项目，**一切改动以「能持续吃上游更新」为第一约束**。

## 仓库与分支纪律

- `origin` = linchenglong/fanbox（自己的 fork，可推）；`upstream` = alchaincyf/fanbox（**push 已物理禁用**，只读）
- 主干是 `master`（沿上游命名）。开发一律走分支（`feat/xxx`、`fix/xxx`）→ 合回 master → 推 origin
- tag 规范：自己的交付 tag 带前缀 `<功能>-<期次>-v<SemVer>`（如 `cockpit-p1-v1.0.0`）；`base-<sha>` 是 fork 基线标记。裸 `vX.Y.Z` 全是上游的，不要动
- 吃上游更新：`git fetch upstream && git merge upstream/master`，冲突集中在 `public/app.js` / `public/style.css` / `public/index.html` / `electron/main.js` / `public/assets/agents/agy.svg`（`package-lock.json` 冲突直接重新生成）

## 二开代码标记（merge 时的救命索）

所有二开代码块用注释围起，认领用（**必须 `-a`**：`app.js` 含 7 个上游遗留的 NUL 字节，不带会被当二进制文件跳过，漏掉二开最多的那个文件）：

```
grep -an "==== 二开" server.js public/app.js public/style.css electron/main.js electron/preload.js electron/wechat/env.js
```

改二开功能时保持这个标记习惯；改上游代码时**不加标记、最小 diff**。

## 二开功能地图（详细机制见 docs/FORK.md）

| 功能 | 服务端 | 前端 |
|---|---|---|
| cockpit 布局（隐藏文件区） | — | `applyCockpit`/`fbCockpit`，style.css `#app.cockpit` |
| 按 tab 隔离的终端右侧文件预览 | `/api/locate`（附单文件 `entry`） | `cockpitPreview`、`openFromPreview`（本机打开自动收起）、`mdHtml`+`preprocessXmlMd`（DOMPurify 禁 `<style>`/`<link>` + `.xml-block`）、`.pv-overlay`+`cockpitPreviewDocked`（默认悬浮、单次并排）、`openTermPath` |
| Office 三件套原地预览 | `/api/office`（OOXML `zlib` / LibreOffice PDF / `textutil`/`xlrd`） | `renderOfficePreview`（Excel 多 Sheet / Word 富文本含图 / PPT PDF·卡片） |
| 原模型记忆续接 / 重启恢复 tab & 定时任务 | `parseClaudeSession`、`agyConvMeta`、`listDevinSessions`、`listCodexSessions`、`readDefaultAgentModels`、`/api/session-schedules`（`readAgyActiveSchedules`） | `buildSessionResumeCmd`、`persistTabs`/`restore`（50 tab 上限 + 后台延迟 WebGL）、`syncSessionSchedules` + `#sched-restore-bar`（顶部悬浮确认条、错峰 2.5s + 幂等重挂） |
| 侧栏四引擎 session 列表 | `/api/agent-sessions`（近 30 天 50 项目 × 50 会话；滤子代理、`exec` 与非当前 `model_provider`、`takeWithLive` 保活）、`/api/session-name` | `loadAgentProjects`/`sessLi`/`openSession`（默认收起 `sessUI.expanded`）、`.sess-agent-ic` |
| 四态状态圆点（侧栏+tab 同源） | `decideSessionStatus` / `decideAgySessionStatus` / `decideDevinSessionStatus` / `decideCodexSessionStatus` | `SESS_STATUS`、`.sess-dot.st-*`、`.tab-dot.st-*` |
| open 探活 / 防双开 | `liveClaudeSessionIds`、`liveAgySessions`、`liveDevinSessions`、`liveCodexSessions`、`/api/session-host` | `refreshSessionOpenState`、`openSession` 三级判定 |
| tab 会话名标题 / 引擎标 / 置顶 | — | `syncSessTabTitles`、`.tab-agent-ic`、`adoptLiveSessions` / `adoptByHost` / `checkSessionTabsAlive`、`togglePinSession` |
| 终端 OSC 8 超链接、右键保护 & `0x9C` 断链兜底 | electron `did-create-window`、`locateTruncatedPath`/`walkGluedPath` | `oscLinkHandler` / `inspectOscFileLink` / `resolveOscHoverLink` / `registerLinkProvider`（仅左键打开、右键复制路径） |
| 输入框 ↑/↓ 边界移动 & 点击落光标 | — | `locateInputBox` / `arrowBoundary` / `bindInputClick`（四引擎 `❯`/`❭`/`>`/`›`） |
| Devin 鼠标点击/划词保护 | — | `isDevinMouseGuard` / `bindDevinMouseGuard` + `.is-devin` |
| 终端光标、中文输入法与 `agy` 多行防吞行 | — | `bindCursorImeGuard`（禁 stray `ESC H`/`0x88` 制表位 + DEC 2026 锁 IME 锚点）、`bindAgyInlineScrollbackGuard`（`agy` 多行输入撑高覆写顶行自动补存 scrollback + 缩回/提交精准去重，显式排除 `claude`/`devin`/`codex`） |
| 蓝莓皮肤 Adeberry | — | `[data-theme="adeberry"]`（Warp 官方色板） |
| 终端样式 / WebGL 零泄漏与 LRU | `liveAgySessions`/`liveDevinSessions`/`liveCodexSessions` 超时保缓存 | `term.setFont`/`setBg`、滚轮接管、`applyAgentStyle`+`.is-agy`/`.is-codex`、`disposeWebgl`/`mountWebgl`（`MAX_WEBGL=12` LRU）/`recoverWebgl` |
| tab 拖拽排序与分组 | — | HTML5 drag（`x-fanbox-tab`/`x-fanbox-tab-group`）、`openTabMenu`、`.term-group-tab`、`#tab-group-pop`、`loadGroups`/`saveGroups` |
| 单 Tab / 跨全部 Tab 终端检索与 20k 缓冲 | — | `termSearch`（`⌘F`/`⌘⇧F`/`⌘G` + `#term-search-btn`，五元组快照缓存 + 10ms 分帧扫描 + CJK cell 精准高亮 + `_suppressAutoCopy` 防覆盖剪贴板）、`scrollback: 20000` |
| 终端复制空格与折行自动清理 | — | `getCleanedSelection`/`cleanBufferRange`（四路复制全接管 + `agy` 2/4 格壳剥离与公共缩进顶格 + 屏宽溢出证明硬折行还原 + 右键「复制原文」+ ⚙ 开关） |
| 选图对话框桥 | electron `ui:pick-image` | `window.fanboxUi.pickImage` |

## 配置键速查

- `~/.fanbox/config.json`：`sessionResumeCmd`（默认 `claudex -r {id}`）、`sessionNewCmd`（默认 `claudex`）、`agyResumeCmd`（默认 `agy --conversation {id}`）、`agyNewCmd`（默认 `agy`）、`devinResumeCmd`（默认 `devin -r {id}`）、`devinNewCmd`（默认 `devin`）、`codexResumeCmd`（默认 `codex resume {id}`）、`codexNewCmd`（默认 `codex`）、`sessionNames`（改名 map）、`sessionActiveWindowMs`（running 活跃窗，默认 60000）
- localStorage：`fb_cockpit`、`fb_cockpit_pvw`（终端右侧预览宽）、`fb_term_tabs`（含会话 ID/引擎/非默认模型/右侧文件/分组归属/活跃 `agy` 定时任务快照的恢复记录）、`fb_term_groups`（自定义 Tab 分组定义）、`fb_term_font`（默认 PT Mono）、`fb_term_fontsize`（默认 18）、`fb_term_fontweight`（默认 500）、`fb_term_scroll`（滚速 1-15，默认 3）、`fb_term_clean_copy`（终端复制清理空格与折行，默认开启）、`fb_term_bgimg`/`fb_term_bgmask`（垫图）、`fb_sess_pinned`（置顶）
- 仓库外配套脚本（`~/bin/`）：`fanbox`（启停器，见下踩坑警示）、`claudex`、`agy`（美区代理 `10.71.96.37:8080` Fail-Closed 封装 + 默认 `--dangerously-skip-permissions`）、`devin`（自适应内网代理 + 登录态兜底 + 默认 `--permission-mode dangerous --respect-workspace-trust false` + 交互会话外包 `tmux -L devin` 渲染 `~/.config/devin/statusline/tmux.conf` 状态栏）、`codex`（直指 ChatGPT.app 官方 Codex CLI 二进制，交互会话默认 `--no-daemon --no-alt-screen --dangerously-bypass-approvals-and-sandbox`，非交互子命令如 `exec`/`doctor`/`app-server` 100% 透传）

## 踩坑警示（违反必翻车）

- `npm install` 后 node-pty 的 spawn-helper 会丢执行位 → 终端报 `posix_spawnp failed`。修复：`chmod +x node_modules/node-pty/prebuilds/darwin-*/spawn-helper`
- `npm run dist` 走不通：package.json 写死原作者签名证书（`identity`/`notarize`），本地打包前必须改掉
- 上游 README/CHANGELOG 不要改（月更多次必冲突），二开叙事一律写 docs/FORK.md
- 启停一律用 `fanbox` / `fanbox stop` / `fanbox log`（`~/bin/fanbox`，在仓库外；已含 CDP 9223、清污染变量、修 spawn-helper 执行位）。已在跑时 `fanbox` 只提示不重启，换新代码须 `fanbox stop && fanbox`。别 kill npx 包装进程——杀不掉 Electron 本体（`fanbox stop` 按 4567 端口杀）
- **PTY spawn 必须清 CLAUDECODE 等污染环境变量**（electron/main.js `pty:spawn` 与 `~/bin/fanbox` 已做，含 `CLAUDECODE`、`CLAUDE_CODE_SESSION_ID`、`CLAUDE_CODE_ENTRYPOINT`、`CLAUDE_CODE_EXECPATH`、`CLAUDE_CODE_CHILD_SESSION`、`CLAUDE_CODE_SESSION_ATTENDED`、`CLAUDE_CODE_MESSAGING_*`、`CLAUDE_PID`）。漏清会导致终端里起的 claude 自认子会话，报 `Transcript saving is off` 不往 jsonl 写对话 → 内容丢失、`claudex -r <id>` 找不到会话
- **提取 Claude 会话模型严禁读 `assistant.message.model`**：自适应代理网关回包会剥掉 `[1m]` 后缀并改写底层模型名（如把默认 `deepseek-v4.1-flash[1m]` 回成 `deepseek-v4-flash`），只信客户端侧 `attachment.identity.modelId` 与 `/model` 回执；且与默认模型一致时不传 `--model`以免覆盖默认 `[1m]` 配置
- **node-pty 的 `proc` 判不了「claude 在不在跑」**：claudex 包装脚本末行不带 `exec`，前台进程组长是 zsh，claude 活着 proc 也返回 `'zsh'`。判 claude 存亡用 `/api/session-host`（注册表+ps 探活）；`isPlainShell` 对挂会话标签的 tab 必须直接 false
- **子进程的 `TERM_PROGRAM` 必须改写成 `fanbox`**（`pty:spawn` 与 `electron/wechat/env.js` 两个出口已做，新增子进程出口要照做）：从 Terminal.app 启动时它是 `Apple_Terminal`，claude 据此发通知前跑 `osascript tell application "Terminal"`，Terminal 没运行就被拉起 → 空终端随机弹出
- **项目身份读会话文件头的 `cwd`，别信 `~/.claude/projects/` 的目录名**：目录名把每个汉字/符号压成 `-`（`BAA定位`/`BAA记忆` 同目录），按目录取 cwd 会吞项目、串会话。用 `sessionFileCwd(fp)`（`agentProjects`/`agentSessions` 已用；`projectMemory` 还没，见 FORK.md 已知限制）
- **Devin 终端看到的 `alternate` + `mouseTrackingMode:'drag'` 来自外层 `tmux` 而非 Devin CLI**：`~/bin/devin` 为渲染底部状态栏套了 `tmux -L devin`（`set -g mouse on`），Devin 自身 `alt=0 / m_*=0`。`bindDevinMouseGuard` 把点击/划词/右键收归 xterm 原生选择，仅保留 `wheel` 走 SGR 上报给 `tmux` 翻历史——改鼠标/滚轮逻辑时勿拆断这条分工
- **销毁 xterm `WebglAddon` 必须走 `term.disposeWebgl` / `term.releaseGl`**：`@xterm/addon-webgl` 的 `dispose()` 不调 `WEBGL_lose_context.loseContext()`，裸调会持续泄漏 Chromium 单页 16 个 WebGL 上下文名额并触发 FIFO 踢掉最老活标签，导致其永久退化为 DOM 渲染器（标点裂宽 + 选区错位）
- **会话认领严禁覆盖活会话或认领死会话，同 tab 换绑须原地接力**：`adoptLiveSessions` 必须校验候选 `x.open === true` 且在 `cur.open` 时禁改绑；`adoptByHost` / `checkSessionTabsAlive` 遇同 tab 新旧会话交接须直接改绑不经 `sessionAgent = null`，否则 `applyAgentStyle` 会反复拆装 `WebglAddon`、跳变 `1.42↔1.2` 行高并连发 `SIGWINCH` 全屏闪烁重绘
- **禁止放行 xterm 非标准制表位或在 DEC 2026 同步输出期间更新 IME 锚点**：stray `ESC H`/`0x88` 钉入非 8 倍数制表位会导致 `agy`（bubbletea）发 `\x1b[nZ` 逢 8 列悬空 +8 格横跳，xterm 6 在 `synchronizedOutput` 期间也未锁 `_syncTextArea`/`updateCompositionElements`，须保留 `bindCursorImeGuard`；另 `~/bin/fanbox` 走 macOS `/bin/bash` 3.2，变量紧贴中文标点一律用 `${VAR}` 防 `unbound variable`
- **多标签恢复与 `agy` 定时任务快照红线**：`restore()` 后台标签必须传 `{ deferWebgl: true }` 且 `mountWebgl` 保留 `MAX_WEBGL=12` LRU 回收，否则超过 16 个标签直接撞穿 Chromium 上限；`agy` 进程收 `SIGTERM` 会把 SQLite `steps.status` 从 `2` 翻成 `3`，定时任务必须靠运行期 `syncSessionSchedules()` 提前落盘快照，不可等重启后再反查；OSC 8 断链兜底禁止把无后缀/无斜杠的描述性链接文字喂给 Spotlight 避免误开系统目录
- **程序化终端选区与 20k 缓冲检索红线**：代码里调用 `xterm.select()`（如搜索跳转高亮）必须先置 `term._suppressAutoCopy = true`，否则会触发 `onSelectionChange` 选中即复制、静默覆盖剪贴板；`scrollback: 20000` 下禁止同步裸扫全部 Tab，检索须走 `termSearch` 五元组快照缓存 + 10ms 分帧扫描，关闭即清缓存防常驻内存膨胀
- **`agy` 内联防吞行守卫红线（`bindAgyInlineScrollbackGuard`）**：仅可作用于 `agy` 会话普通缓冲 DEC 2026 帧且严禁绕过 `box.height` 增高/缩回判定（防 `/clear` 或 `Ctrl+O` 误触发）；任何向 `normalBuf.lines` 补插/弹出操作必须保持 `ybase + rows === lines.length`、`onTrim` 同步 `stashBase`、校验暂存行原文完整后再去重，并同步递增 `sess._outSeq` 使 `termSearch` 缓存即时失效
- **终端复制净化红线（`getCleanedSelection` / `cleanBufferRange`）**：`⌘C`、右键「复制」、`onSelectionChange` 与 `host` capture `copy` 四路出口必须保持同源调用；识别 `agy` 2/4 格排版外壳严禁写死具体 RGB 皮肤色（须按 `isFgDefault`/`isFgRGB`/`isFgPalette` 模式结构判断）；`agy`（ultraviolet diff 渲染）不会把每行尾都铺满至 `cols - 3`，严禁拿 `padEnd >= cols - 8` 作为 `agy` 折行判定的必要前提；矩形列选（`_activeSelectionMode === 3`）仅清尾随空白与 NBSP，禁做 Dedent/Unwrap
- **Codex CLI 接入红线（`~/bin/codex` + `listCodexSessions` + `liveCodexSessions`）**：交互会话必须带 `--no-daemon`（否则后台 `managed-daemon` 脱离 `FANBOX_TERM_ID` 进程树且 CLI 退出后持续握住 `thread-writer-locks/<id>.lock` 不放，导致假在线与桌面 App 死锁）与 `--no-alt-screen`（避免全屏 alt-screen + 鼠标劫持废掉 20k scrollback 与 `⌘F` 检索）；`listCodexSessions` 按 `~/.codex/config.toml` 当前生效 `model_provider` 过滤（缓存签名必须含 `provider`）并剔除子代理与无头 `exec`；`thread_history_1.sqlite`（400MB+）严禁全表扫，仅对活会话索引点查 `thread_turns`；勿改动上游 `public/assets/agents/codex.svg`（暗色皮肤独立使用 `codex-badge.svg`）

## 验证习惯

改完用 Playwright CDP 连 9223 实测（参考 git log 里各 commit 的验证方式），别只过语法。四态判定的试金石：本会话（FanBox 项目）在持续 tool_use 时应为 running/蓝点。用户正在用的实例**不要重启**——CSS/纯函数可经 CDP `Runtime.evaluate` 注入热补实测（v1.3.1 的 ↑/↓ 修复即靠热补发现 NBSP 坑）。**也不要另起第二个实例**（会再起一套定时任务调度器，重复触发并改写共用的 cron 文件）：服务端函数用「空转 listen/写盘/定时器地加载 server.js」的装置跑真实数据，见 FORK.md「验证方式」。
