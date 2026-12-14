# FanBox 二开仓（fork 自 alchaincyf/fanbox）

个人二开版：Codex 式 session 驾驶舱。上游是活跃项目，**一切改动以「能持续吃上游更新」为第一约束**。

## 仓库与分支纪律

- `origin` = linchenglong/fanbox（可推）；`upstream` = alchaincyf/fanbox（**push 已物理禁用**，只读）
- 主干 `master`；开发走 `feat/`、`fix/`、`chore/` 分支 → 合回 `master` → 推 `origin`
- tag 规范：交付 tag 带前缀 `<功能>-<期次>-v<SemVer>`（如 `cockpit-p1-v1.13.0`）；`base-<sha>` 为 fork 基线；勿动上游裸 `vX.Y.Z`
- 吃上游更新：`git fetch upstream && git merge upstream/master`，冲突集中在 `public/app.js` / `public/style.css` / `public/index.html` / `electron/main.js` / `public/assets/agents/agy.svg`（`package-lock.json` 直接重生成）

## 二开代码标记（merge 时的救命索）

所有二开代码块用注释围起，认领用（**必须 `-a`**：`app.js` 含 7 个上游遗留 NUL 字节，不带会被当二进制跳过）：

```
grep -an "==== 二开" server.js public/app.js public/style.css electron/main.js electron/preload.js electron/wechat/env.js
```

改二开功能时保持此标记；改上游代码时**不加标记、最小 diff**。

## 二开功能地图（详细机制见 docs/FORK.md 与 docs/FORK-WIN-AGY.md）

| 功能 | 服务端 | 前端 |
|---|---|---|
| cockpit 布局 | — | `applyCockpit`/`fbCockpit`、`#app.cockpit` |
| 按 tab 隔离右侧预览 | `/api/locate`（附 `entry`） | `cockpitPreview`、`openFromPreview`、`mdHtml`+`preprocessXmlMd`（DOMPurify 禁 `<style>`/`<link>`）、`.pv-overlay`+`cockpitPreviewDocked`、`openTermPath` |
| Office 三件套原地预览 | `/api/office`（OOXML/LibreOffice/`textutil`/`xlrd`） | `renderOfficePreview` |
| 原模型续接 / 重启恢复 & 定时任务 | `parseClaudeSession`、`agyConvMeta`、`listDevinSessions`、`listCodexSessions`、`readDefaultAgentModels`、`/api/session-schedules`（`readAgyActiveSchedules`） | `buildSessionResumeCmd`、`persistTabs`/`restore`（50 tab + 延迟 WebGL）、`syncSessionSchedules` + `#sched-restore-bar` |
| 侧栏四引擎 session 列表 | `/api/agent-sessions`（50 项目 × 50 会话、`takeWithLive` 保活）、`/api/session-name` | `loadAgentProjects`/`sessLi`/`openSession`（默认收起 `sessUI.expanded`）、`.sess-agent-ic` |
| 四态状态圆点（侧栏+tab 同源） | `decideSessionStatus` / `decideAgySessionStatus` / `decideDevinSessionStatus` / `decideCodexSessionStatus` | `SESS_STATUS`、`.sess-dot.st-*`、`.tab-dot.st-*` |
| open 探活 / 防双开 | `liveClaudeSessionIds`、`liveAgySessions`、`liveDevinSessions`、`liveCodexSessions`、`/api/session-host` | `refreshSessionOpenState`、`openSession` 三级判定 |
| tab 标题 / 引擎标 / 置顶 | — | `syncSessTabTitles`、`.tab-agent-ic`、`adoptLiveSessions` / `adoptByHost` / `checkSessionTabsAlive`、`togglePinSession` |
| OSC 8 超链接、右键保护 & `0x9C` 兜底 | electron `did-create-window`、`locateTruncatedPath`/`walkGluedPath` | `oscLinkHandler` / `inspectOscFileLink` / `resolveOscHoverLink` / `registerLinkProvider` |
| 输入框 ↑/↓ 边界、点击落光标 & 记事本级编辑 | electron `buildMenu` Edit 桥（`__fbMenuEdit`） | `locateInputBox`/`locateEditableInput`/`arrowBoundary`/`bindInputClick`/`getInputSelection`/`cutInputSelection`/`deleteInputSelection`/`undoInput`/`redoInput`/`extendKeyboardSelection`/`dispatchMenuEdit`（四引擎 `❯`/`❭`/`>`/`›` + PowerShell：`⌘`/`Ctrl`+A/X/Z/Y、`Shift`+方向键/Home/End、选区删改与 IME/粘贴替换） |
| Devin 鼠标保护 | — | `isDevinMouseGuard` / `bindDevinMouseGuard` + `.is-devin` |
| 光标 / IME 与 `agy` 防吞行 | — | `bindCursorImeGuard`、`bindAgyInlineScrollbackGuard`（排除 `claude`/`devin`/`codex`） |
| 蓝莓皮肤 Adeberry | — | `[data-theme="adeberry"]`（Warp 色板） |
| 终端样式 / WebGL 零泄漏与 LRU | `liveAgySessions`/`liveDevinSessions`/`liveCodexSessions` 超时保缓存 | `term.setFont`/`setBg`、滚轮接管、`applyAgentStyle`+`.is-agy`/`.is-codex`、`patchWebglBg`（透明垫图 dim 修复 + Codex 底条收敛）、`disposeWebgl`/`mountWebgl`（`MAX_WEBGL=12`）/`recoverWebgl` |
| tab 拖拽排序与分组 | — | `x-fanbox-tab`/`x-fanbox-tab-group`、`openTabMenu`、`.term-group-tab`、`#tab-group-pop`、`loadGroups`/`saveGroups` |
| 终端全文检索与 20k 缓冲 | — | `termSearch`（`⌘F`/`⌘⇧F`/`⌘G` + `#term-search-btn`，五元组缓存 + 10ms 分帧 + `_suppressAutoCopy`）、`scrollback: 20000` |
| 终端复制空格与折行清理 | — | `getCleanedSelection`/`cleanBufferRange`（四路接管 + 右键「复制原文」+ ⚙ 开关） |
| Windows 跨平台与双引擎 | `scripts/win/helper.py`（SQLite/1ms 锁探活/进程树/`CF_HDROP`）、`/api/session-events`（SSE）、`/api/session-status-batch`、`/api/health`、`/api/app/shutdown`、electron `env:init`/`notify:show`/`session:*` | `stripWinExtPrefix`、`fanboxEnv.agyOnly`、`fanboxNotify`、ConPTY `windowsPty`、OSC 9;9 cwd、`scripts/win/{fanbox,agy-init,us-proxy-guard}.ps1`、`build/icon.ico` |
| 选图对话框桥 | electron `ui:pick-image` | `window.fanboxUi.pickImage` |

## 配置键速查

- `~/.fanbox/config.json`：`sessionResumeCmd`/`sessionNewCmd`（`claudex`）、`agyResumeCmd`/`agyNewCmd`（`agy`）、`devinResumeCmd`/`devinNewCmd`（`devin`）、`codexResumeCmd`/`codexNewCmd`（`codex`）、`sessionNames`、`sessionActiveWindowMs`（默认 `60000`）、`customRoots`
- localStorage：`fb_cockpit`、`fb_cockpit_pvw`、`fb_term_tabs`、`fb_term_groups`、`fb_term_font`（PT Mono）、`fb_term_fontsize`（18）、`fb_term_fontweight`（500）、`fb_term_scroll`（3）、`fb_term_clean_copy`（默认开）、`fb_term_bgimg`/`fb_term_bgmask`、`fb_sess_pinned`
- 配套脚本：macOS 仓外 `~/bin/`（`fanbox`、`claudex`、`agy` 美区代理 Fail-Closed + 最高权限、`devin` 含 `tmux -L devin` `~/.config/devin/statusline/tmux.conf`、`codex` 交互 `--no-daemon --no-alt-screen --dangerously-bypass-approvals-and-sandbox`）；Windows 仓内 `scripts/win/`（`fanbox.ps1`、`agy-init.ps1`、`us-proxy-guard.ps1`、`helper.py`）

## 踩坑警示（违反必翻车）

- `npm install` 后 `node-pty` 的 `spawn-helper` 会丢执行位 → `chmod +x node_modules/node-pty/prebuilds/darwin-*/spawn-helper`
- `npm run dist` 前须先改掉 `package.json` 里原作者签名证书（`identity`/`notarize`）
- 上游 `README.md` / `CHANGELOG.md` 不动，二开叙事一律写 `docs/FORK.md` / `docs/FORK-WIN-AGY.md`
- 启停一律走 `fanbox` / `fanbox stop` / `fanbox log`（已含 CDP 9223、清污染变量、修 `spawn-helper`）；换新代码须 `fanbox stop && fanbox`，别只杀 `npx` 包装进程
- **PTY spawn 必清 Claude 污染环境变量**（`electron/main.js` `pty:spawn` 与 `~/bin/fanbox` 已剥离 `CLAUDECODE`、`CLAUDE_CODE_SESSION_ID`、`CLAUDE_CODE_ENTRYPOINT`、`CLAUDE_CODE_EXECPATH`、`CLAUDE_CODE_CHILD_SESSION`、`CLAUDE_CODE_SESSION_ATTENDED`、`CLAUDE_CODE_MESSAGING_*`、`CLAUDE_PID`），漏清会导致子会话不写 jsonl 丢对话
- **提取 Claude 模型禁读 `assistant.message.model`**（网关会剥 `[1m]` 并改写底层名）：只信 `attachment.identity.modelId` 与 `/model` 回执；与默认模型一致时不传 `--model`
- **node-pty `proc` 判不了 claude 存亡**（`claudex` 末行无 `exec` 恒返 `'zsh'`）：统一走 `/api/session-host` 探活，`isPlainShell` 对挂会话 tab 直接 `false`
- **所有子进程出口必将 `TERM_PROGRAM` 改写为 `fanbox` 并删 `TERM_PROGRAM_VERSION`**（`pty:spawn`、`electron/wechat/env.js`），防 claude 调 `osascript` 拉起空 Terminal.app
- **项目身份读会话头 `cwd`，禁信 `~/.claude/projects/` 目录名**（中文/符号压成 `-` 会撞车）：用 `sessionFileCwd(fp)`
- **Devin 的 `alternate` + `mouseTrackingMode:'drag'` 来自外层 `tmux`**：`bindDevinMouseGuard` 把点击/划词/右键收归 xterm 原生，仅留 `wheel` 走 SGR 发 `tmux`——勿拆断此分工
- **销毁 `WebglAddon` 必走 `term.disposeWebgl` / `term.releaseGl`**：`@xterm/addon-webgl` `dispose()` 不调 `WEBGL_lose_context.loseContext()`，裸调会泄漏并撞穿 Chromium 16 上限致老 tab 永久退化为 DOM 渲染
- **会话认领禁覆盖活会话或认领死会话，同 tab 换绑须原地接力**：`adoptLiveSessions` 校验 `x.open === true` 且 `cur.open` 时禁改绑；`adoptByHost`/`checkSessionTabsAlive` 交接不得经 `sessionAgent = null`，防 WebGL 反复拆装与 `1.42↔1.2` 行高闪烁
- **保留 `bindCursorImeGuard`**：禁 stray `ESC H`/`0x88` 非 8 倍数制表位（防 `agy` `\x1b[nZ` 横跳）并在 DEC 2026 同步输出期间锁 IME 锚点；`~/bin/fanbox` 跑 macOS `/bin/bash` 3.2，变量紧贴中文标点必用 `${VAR}`
- **多标签恢复、`agy` 定时任务快照与 OSC 8 红线**：`restore()` 后台标签必传 `{ deferWebgl: true }` 且 `mountWebgl` 保 `MAX_WEBGL=12` LRU；`agy` 收 `SIGTERM` 会把 SQLite `steps.status` `2→3`，定时任务须靠运行期 `syncSessionSchedules()` 提前落盘；OSC 8 断链兜底禁把无后缀/无斜杠描述文本喂 Spotlight
- **程序化选区与 20k 检索红线**：调 `xterm.select()` 前必置 `term._suppressAutoCopy = true` 防覆盖剪贴板；20k 缓冲检索必走 `termSearch` 五元组缓存 + 10ms 分帧，关面板即清缓存
- **`agy` 防吞行守卫红线（`bindAgyInlineScrollbackGuard`）**：仅限 `agy` 普通缓冲 DEC 2026 帧且必校验 `box.height` 增高/缩回（排除 `claude`/`devin`/`codex`）；插/弹 `normalBuf.lines` 须维持 `ybase + rows === lines.length`、`onTrim` 同步 `stashBase`、校验原文后去重，并递增 `sess._outSeq`
- **终端复制净化红线（`getCleanedSelection` / `cleanBufferRange`）**：`⌘C`、右键「复制」、`onSelectionChange`、`host` capture `copy` 四路同源；识 `agy` 2/4 格壳按 ANSI 模式结构判禁写死 RGB；禁拿 `padEnd >= cols - 8` 作 `agy` 折行前提；矩形列选（`_activeSelectionMode === 3`）禁做 Dedent/Unwrap
- **Codex CLI 接入红线（`~/bin/codex` + `listCodexSessions` + `liveCodexSessions`）**：交互必带 `--no-daemon`（防后台 `managed-daemon` 脱离 `FANBOX_TERM_ID` 且 CLI 退出后不释放 `thread-writer-locks/<id>.lock`）与 `--no-alt-screen`（保 20k scrollback 与 `⌘F`）；`listCodexSessions` 缓存签名必含 `config.toml` 当前生效 `model_provider` 并滤子代理与 `exec`；`thread_history_1.sqlite`（400MB+）禁全表扫，仅对活会话索引点查；勿改上游 `public/assets/agents/codex.svg`（暗色独立用 `codex-badge.svg`）
- **输入区编辑器红线（`locateEditableInput` / `deleteInputSelection` / `dispatchMenuEdit` + `electron/main.js` Edit 桥）**：输入区选区（`getInputSelection`）禁触发 `onSelectionChange` 自动复制（防覆盖外部剪贴板致 `⌘V` 替换失效）；`locateInputBox` 续行判空须用 `trim()`（Codex 空续行为单空格 `" "`）；多行删除须用相对行号 `curRelRow`/`targetRelRow` 闭环免疫贴底行号漂移，异步期间键入入 `_pendingEditQueue`、`applyInputSnapshot` 以 `_applyingSnapshot` 互斥防连按竞态；`electron/main.js` 菜单桥在非输入区焦点必须回退原生 `webContents`
- **Windows 与 Electron 33 跨平台红线**：`electron/preload.js` 跑在沙箱下禁 `require('os')`，平台/BuildNumber/`agyOnly` 统一走 `ipcRenderer.sendSync('env:init')`；Windows 锁探活/SQLite/`CF_HDROP` 经 `scripts/win/helper.py`，`agy`/`codex` 启动前必过 `us-proxy-guard.ps1` 美区出口门禁；`patchWebglBg` 修透明垫图 dim 黑块必带 `BG_COLOR_MASK` 与 `blendFuncSeparate`

## 验证习惯

改完用 CDP 9223 实测，别只过语法。四态试金石：本会话在持续 tool_use 时应为 running/蓝点。正在用的实例**不要重启**（纯函数/CSS 可经 CDP 注入实测），也**不要另起第二个实例**（会重复触发共用 cron 调度器）：服务端改动用 `docs/FORK.md`「验证方式」空转装置跑真实数据。
