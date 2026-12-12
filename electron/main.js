'use strict';
/**
 * FanBox — Electron 主进程
 *
 * 复用零依赖后端 server.js（文件能力），叠加 node-pty 内嵌终端，
 * 让 TUI coding agent（Claude Code / Codex / Aider…）在界面里直接跑起来。
 */
const { app, BrowserWindow, ipcMain, shell, nativeImage, Menu, clipboard, dialog, net, session, Notification } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const { execFile, execFileSync } = require('child_process');

// ==== 二开: win-agy —— 单实例锁前置、AUMID、纯 agy 模式同步解析与原生壳桥 ====
if (process.platform === 'win32') {
  try { app.setAppUserModelId('com.fanbox.agy'); } catch { /* */ }
}
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
  return;
}

const FANBOX_CONFIG_FILE = path.join(os.homedir(), '.fanbox', 'config.json');
const FANBOX_RUNTIME_FILE = path.join(os.homedir(), '.fanbox', 'runtime.json');
const AGY_ONLY = (() => {
  if (process.env.FANBOX_AGY_ONLY === '1') return true;
  if (process.env.FANBOX_AGY_ONLY === '0') return false;
  try {
    const cfg = JSON.parse(fs.readFileSync(FANBOX_CONFIG_FILE, 'utf8'));
    if (typeof cfg.agyOnly === 'boolean') return cfg.agyOnly;
  } catch { /* */ }
  return process.platform === 'win32';
})();
process.env.FANBOX_AGY_ONLY = AGY_ONLY ? '1' : '0';

const WIN_BUILD = (() => {
  if (process.platform !== 'win32') return 0;
  try { return Number(String(os.release() || '').split('.')[2]) || 0; } catch { return 0; }
})();

// 供沙箱 preload 零依赖同步获取平台与构建号（Electron 33 preload 沙箱禁 require('os')）
ipcMain.on('env:init', (e) => {
  e.returnValue = {
    isDesktopApp: true,
    platform: process.platform,
    windowsBuild: WIN_BUILD,
    agyOnly: AGY_ONLY,
  };
});

global.__fanboxShell = {
  openPath: (target) => shell.openPath(target),
  showItemInFolder: (target) => shell.showItemInFolder(target),
  trashItem: (target) => shell.trashItem(target),
};

const SHUTDOWN_TOKEN = crypto.randomBytes(24).toString('hex');
global.__fanboxShutdownToken = SHUTDOWN_TOKEN;
// ==== /二开: win-agy ====

// 复用现有后端：require 即 listen 127.0.0.1:PORT，不自动开浏览器
process.env.FANBOX_NO_OPEN = '1';
const PORT = Number(process.env.FANBOX_PORT) || 4567;
const PREVIEW_PORT = PORT + 1;
require('../server.js');

// ==== 二开: win-agy —— 写入运行时实例信息（供 fanbox.ps1 stop 校验身份优雅退出）====
try {
  fs.mkdirSync(path.dirname(FANBOX_RUNTIME_FILE), { recursive: true });
  fs.writeFileSync(FANBOX_RUNTIME_FILE, JSON.stringify({
    pid: process.pid,
    port: PORT,
    previewPort: PREVIEW_PORT,
    shutdownToken: SHUTDOWN_TOKEN,
    agyOnly: AGY_ONLY,
    startedAt: Date.now(),
  }, null, 2));
} catch { /* */ }
// ==== /二开: win-agy ====

// node-pty 是原生模块，需 electron-rebuild 编译过；未就绪时终端能力降级但 app 仍可用
let pty = null;
try { pty = require('node-pty'); }
catch (e) { console.error('[fanbox] node-pty 未就绪（跑 npm run rebuild）：', e.message); }

const terminals = new Map();
const termTails = new Map(); // id -> 最近输出尾巴（去 ANSI），给微信 agent 感知别的终端在跑啥/卡哪
let win = null;

// ==== 二开: win-agy —— 重复启动聚焦已有主窗 ====
app.on('second-instance', () => {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});
// ==== /二开: win-agy ====

// ---------- Agent 控制接口状态（/api/agent/*，见 docs/12）----------
// token 每次启动随机生成、不落盘：只注入翻箱自己开的 pty 环境变量（FANBOX_CTL_TOKEN），
// 能力边界 = FanBox 进程树——只有跑在翻箱终端里的 agent 拿得到门票，本机其他进程无从读取。
// FANBOX_AGENT_TOKEN 环境变量可覆盖，供本地开发/自动化测试注入已知 token。
const AGENT_TOKEN = process.env.FANBOX_AGENT_TOKEN || crypto.randomBytes(24).toString('hex');
const termBufs = new Map();    // id -> 去 ANSI 滚动缓冲（~200KB），/api/agent/read 的数据源
const termLastOut = new Map(); // id -> 最近输出时间戳，wait 的 idle 判定
const termWaiters = new Map(); // id -> Set<fn(text)>，wait 的增量输出订阅

// ---------- 窗口尺寸/位置记忆 ----------
const stateFile = () => path.join(app.getPath('userData'), 'window-state.json');
function loadBounds() {
  try {
    const b = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    if (b && b.width > 400 && b.height > 300) return b;
  } catch { /* 首次启动无记录 */ }
  return { width: 1320, height: 860 };
}
function saveBounds() {
  if (!win || win.isDestroyed() || win.isMinimized()) return;
  try { fs.writeFileSync(stateFile(), JSON.stringify(win.getBounds())); } catch { /* */ }
}

function probeHttpPort(port, reqPath = '/') {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: reqPath, timeout: 600 }, (res) => {
      res.resume();
      resolve(true);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

function createWindow() {
  const b = loadBounds();
  const isWin = process.platform === 'win32';
  const iconIco = path.join(__dirname, '..', 'build', 'icon.ico');
  const iconPng = path.join(__dirname, '..', 'build', 'icon.png');
  const iconPath = (isWin && fs.existsSync(iconIco)) ? iconIco : iconPng;
  const winOpts = {
    width: b.width, height: b.height, x: b.x, y: b.y,
    minWidth: 920, minHeight: 600,
    backgroundColor: '#0b0c0a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  };
  if (isWin) {
    winOpts.titleBarStyle = 'hidden';
    winOpts.titleBarOverlay = { color: '#00000000', symbolColor: '#c8c4bc', height: 38 };
    if (fs.existsSync(iconPath)) winOpts.icon = iconPath;
  } else {
    winOpts.titleBarStyle = 'hiddenInset';
    winOpts.vibrancy = 'sidebar';
    winOpts.visualEffectState = 'active';
  }
  win = new BrowserWindow(winOpts);
  // 拖动/缩放后防抖记忆，关窗再存一次兜底
  let bt = null;
  const remember = () => { clearTimeout(bt); bt = setTimeout(saveBounds, 400); };
  win.on('resize', remember);
  win.on('move', remember);
  // macOS：点左上角红叉只隐藏到 Dock；Windows/Linux：走统一防误杀 + 刷盘退出流
  win.on('close', (e) => {
    saveBounds();
    if (process.platform === 'darwin') {
      if (!isQuitting) { e.preventDefault(); win.hide(); }
      return;
    }
    if (!isShuttingDown) {
      e.preventDefault();
      requestGracefulQuit({ source: 'close' });
    }
  });

  // 核验 4567 与 4568 双端口就绪后再加载界面（上限 5s 兜底）
  let tries = 0;
  const load = async () => {
    if (!win || win.isDestroyed()) return;
    const [p1, p2] = await Promise.all([probeHttpPort(PORT, '/api/health'), probeHttpPort(PREVIEW_PORT, '/fs/')]);
    if ((p1 && p2) || tries >= 30) {
      win.loadURL(`http://localhost:${PORT}`).catch(() => setTimeout(load, 150));
      return;
    }
    tries++;
    setTimeout(load, 150);
  };
  setTimeout(load, 120);

  // 外部链接走系统浏览器，不在 app 里开新窗口
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) { shell.openExternal(url); return { action: 'deny' }; }
    return { action: 'allow' };
  });
  // ==== 二开: 兜底「先开空白窗再改 location.href」的外部链接，防止在应用内弹浏览器窗 ====
  win.webContents.on('did-create-window', (childWin) => {
    childWin.webContents.on('will-navigate', (e, url) => {
      if (/^https?:/i.test(url)) {
        e.preventDefault();
        shell.openExternal(url);
        if (!childWin.isDestroyed()) childWin.close();
      }
    });
  });

  win.on('closed', () => { win = null; });
}

app.whenReady().then(() => {
  // 开发模式下 macOS 默认显示 Electron 图标——换成翻箱自己的（打包后由 electron-builder 的 icon 接管）
  if (process.platform === 'darwin' && app.dock) {
    try { app.dock.setIcon(nativeImage.createFromPath(path.join(__dirname, '..', 'build', 'icon.png'))); } catch { /* */ }
  }
  app.setName('FanBox');
  // 后端跑在 localhost，访问它永不该走代理。个别环境（clash 强制系统代理、企业 PAC 把 loopback 也代理）
  // 会把本地请求拦成 502 → 整个界面白屏。给 loopback 显式加旁路；其余（如查更新走 GitHub）仍按系统代理，互不影响。
  session.defaultSession.setProxy({ mode: 'system', proxyBypassRules: 'localhost;127.0.0.1;[::1]' }).catch(() => { /* 设置失败就退回默认行为，不影响启动 */ });
  // 合盖继续运行：恢复上次的开关意图；启动时把残留的禁休眠清掉（防上次崩溃没恢复），有终端跑起来再按需重新生效
  lidIntent = !!readConfig().lidStayAwake;
  wechatStayAwake = !!readConfig().wechatStayAwake;
  if (process.platform === 'darwin') trySetDisableSleep(false);
  // agent 忙闲轮询：开着「合盖继续干活」时每 30s 结算一次（所有终端收工、缓冲到期后恢复休眠靠它）
  setInterval(() => { if (lidIntent && terminals.size) refreshLidGuard(); }, 30000);
  buildMenu();
  try {
    const m = Menu.getApplicationMenu();
    const view = m && m.items.find((i) => i.label === M('视图', 'View'));
    console.log('[lid] 视图 子菜单 =', view ? JSON.stringify(view.submenu.items.map((x) => x.label || `<${x.type}>`)) : '没找到视图菜单');
  } catch (e) { console.log('[lid] dump menu 出错:', e.message); }
  createWindow();
  if (process.platform === 'darwin') {
    // 临时调试：dev 实例强制抢到最前，避免和正式版搞混
    setTimeout(() => { try { app.focus({ steal: true }); if (win && !win.isDestroyed()) { win.show(); win.focus(); win.setAlwaysOnTop(true); setTimeout(() => win.setAlwaysOnTop(false), 1500); } } catch { /* */ } }, 1200);
    startShotWatch();
    // 启动 6 秒后查一次新版本（不挡启动）；长开会话每 2 小时再查；
    // 窗口重新聚焦也顺手查（30 分钟节流）——否则发版当天老 app 要等满周期才知道有新版
    setTimeout(checkUpdate, 6000);
    setInterval(checkUpdate, 2 * 3600 * 1000);
    app.on('browser-window-focus', () => {
      if (Date.now() - lastAutoCheck > 30 * 60 * 1000) checkUpdate();
    });
  }
});

// ---------- 截图直通车：监听系统截屏落盘，新截图推给渲染层浮出直通卡 ----------
function screenshotDir() {
  try {
    const out = require('child_process').execSync('defaults read com.apple.screencapture location 2>/dev/null', { encoding: 'utf8' }).trim();
    if (out) return out.startsWith('~') ? path.join(os.homedir(), out.slice(1)) : out;
  } catch { /* 未自定义 → 默认桌面 */ }
  return path.join(os.homedir(), 'Desktop');
}
let shotWatcher = null;
const shotSent = new Map(); // path -> t，fs.watch 同一文件会连发多个事件，3s 内去重
function startShotWatch() {
  if (process.platform !== 'darwin' || shotWatcher) return;
  const dir = screenshotDir();
  if (!fs.existsSync(dir)) return;
  try {
    shotWatcher = fs.watch(dir, { persistent: false }, (evt, filename) => {
      const name = filename ? filename.toString() : '';
      // 截屏写盘有「.截屏xxx.png」点前缀的中间态，跳过；只认系统截屏的命名习惯
      if (!/^(截屏|截圖|截图|Screenshot|Screen Shot|CleanShot|SCR-)/i.test(name) || !/\.(png|jpe?g)$/i.test(name)) return;
      const fp = path.join(dir, name);
      // 等写盘「真正完成」再通知：Retina 全屏截图有几 MB，固定等 600ms 可能文件还在写，
      // 缩略图会拿到半截文件生成失败→裂图。改成轮询直到大小连续两次不变（最多 ~3s）。
      const waitStable = (tries, lastSize) => {
        fs.stat(fp, (err, st) => {
          if (err || !st.isFile()) return;
          if (st.size >= 1000 && st.size === lastSize) { // 大小稳定 = 写完
            const last = shotSent.get(fp) || 0;
            if (Date.now() - last < 3000) return;
            shotSent.set(fp, Date.now());
            if (shotSent.size > 50) { const k = shotSent.keys().next().value; shotSent.delete(k); }
            if (win && !win.isDestroyed()) win.webContents.send('shot:new', { path: fp, name, size: st.size });
            return;
          }
          if (tries > 0) setTimeout(() => waitStable(tries - 1, st.size), 250); // 还在涨，再等
        });
      };
      setTimeout(() => waitStable(12, -1), 350);
    });
  } catch { /* 无权限等，静默放弃 */ }
}

// ---------- 更新检测：查 GitHub Releases，有新版本通知渲染层引导下载 ----------
// 现阶段只做「检测 + 引导」：Apple Development 签名过不了 Squirrel.Mac 的校验，
// electron-updater 全自动更新要等升级 Developer ID 后再换
function cmpVer(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map(Number);
  const pb = String(b).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d; }
  return 0;
}
const REL_PAGE = 'https://github.com/alchaincyf/fanbox/releases/latest';
async function fetchLatestRelease() {
  // 先走 API（信息全）；代理共享出口 IP 很容易吃 GitHub API 的未认证限流（60 次/小时/IP，403），
  // 失败就退回抓 releases/latest 网页重定向——重定向后的 URL 自带 tag，且不占 API 配额
  try {
    const res = await net.fetch('https://api.github.com/repos/alchaincyf/fanbox/releases/latest', {
      headers: { 'User-Agent': 'fanbox-app', Accept: 'application/vnd.github+json' },
    });
    if (res.ok) {
      const rel = await res.json();
      // 顺带带上资产清单（网页兜底那条路拿不到，那时为 null 表示「不知道」）
      if (rel.tag_name) return { tag: rel.tag_name, url: rel.html_url || REL_PAGE, assets: (rel.assets || []).map((a) => a.name) };
    }
  } catch { /* 走兜底 */ }
  const res = await net.fetch(REL_PAGE, { headers: { 'User-Agent': 'fanbox-app' } });
  const m = String(res.url || '').match(/\/releases\/tag\/([^/?#]+)/);
  if (m) return { tag: decodeURIComponent(m[1]), url: res.url, assets: null };
  return null;
}
let pendingUpdate = null; // 渲染层晚注册监听也能拉到（启动 6 秒的推送 vs init 加载大目录，谁先谁后说不准）
let latestAssets = null; // 最新 Release 的资产文件名清单；null = 没拿到（走了网页兜底），此时不拦下载
let updRetry = 0;
let lastAutoCheck = 0;
async function checkUpdate(opts) {
  const manual = !!(opts && opts.manual);
  if (!manual) lastAutoCheck = Date.now();
  let info = null;
  try { info = await fetchLatestRelease(); } catch { info = null; }
  if (!info) {
    if (manual) {
      dialog.showMessageBoxSync(win && !win.isDestroyed() ? win : undefined, {
        type: 'warning', buttons: [M('好', 'OK')], message: M('检查更新失败', 'Update check failed'),
        detail: M('没连上 GitHub（网络问题或接口限流），稍后再试。', 'Could not reach GitHub (network issue or rate limit). Try again later.'),
      });
    } else if (updRetry < 3) { updRetry++; setTimeout(checkUpdate, 10 * 60 * 1000); } // 失败别干等 12 小时
    return;
  }
  updRetry = 0;
  const newer = cmpVer(info.tag, app.getVersion()) > 0;
  if (newer) {
    pendingUpdate = { version: info.tag.replace(/^v/, ''), url: info.url };
    latestAssets = Array.isArray(info.assets) ? info.assets : null;
    if (win && !win.isDestroyed()) win.webContents.send('update:available', pendingUpdate);
  }
  if (manual) {
    const owner = win && !win.isDestroyed() ? win : undefined;
    if (newer) {
      const c = dialog.showMessageBoxSync(owner, {
        type: 'info', buttons: [M('去下载', 'Download'), M('取消', 'Cancel')], defaultId: 0, cancelId: 1,
        message: M(`发现新版本 v${pendingUpdate.version}`, `New version v${pendingUpdate.version} available`),
        detail: M(`当前版本 v${app.getVersion()}。点「去下载」打开发布页，下载后替换 /Applications 里的旧版即可。`, `You are on v${app.getVersion()}. "Download" opens the release page; replace the old app in /Applications.`),
      });
      if (c === 0) shell.openExternal(pendingUpdate.url);
    } else {
      dialog.showMessageBoxSync(owner, {
        type: 'info', buttons: [M('好', 'OK')], message: M('已是最新版本', 'You are up to date'),
        detail: M(`当前版本 v${app.getVersion()} 就是最新发布版。`, `v${app.getVersion()} is the latest release.`),
      });
    }
  }
}
ipcMain.handle('update:open', (e, { url }) => { if (/^https:\/\/github\.com\//.test(String(url))) shell.openExternal(url); });
ipcMain.handle('update:get', () => pendingUpdate);

// #26 应用内下载更新：按当前架构拼 dmg 资产地址（发布产物统一 FanBox-<版本>-<arch>.dmg），
// 下到 ~/Downloads 后直接打开挂载，拖进 Applications 即完成。全自动安装（Squirrel）仍要等 Developer ID 签名
let updDownloading = false;
ipcMain.handle('update:download', async (e, { version }) => {
  if (updDownloading) return { ok: false, error: 'busy' };
  const ver = String(version || '').replace(/^v/, '');
  if (!/^\d+\.\d+\.\d+$/.test(ver)) return { ok: false, error: 'bad version' };
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const name = `FanBox-${ver}-${arch}.dmg`;
  // 这个 Release 没发当前架构的包时（x64 产物最后一次是 v2.5.0），别甩个必然 404 的地址给用户：
  // 直接开发布页，让渲染层说明一句。资产清单没拿到（走了网页兜底）就不拦，照旧试下载
  if (latestAssets && pendingUpdate && pendingUpdate.version === ver && !latestAssets.includes(name)) {
    shell.openExternal(pendingUpdate.url || REL_PAGE);
    return { ok: false, error: 'no-asset', arch };
  }
  const url = `https://github.com/alchaincyf/fanbox/releases/download/v${ver}/${name}`;
  const dest = path.join(app.getPath('downloads'), name);
  const send = (m) => { if (win && !win.isDestroyed()) win.webContents.send('update:progress', m); };
  updDownloading = true;
  const tmp = dest + '.part';
  try {
    const res = await net.fetch(url, { headers: { 'User-Agent': 'fanbox-app' } });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const total = Number(res.headers.get('content-length')) || 0;
    const out = fs.createWriteStream(tmp);
    let got = 0, lastPct = -1;
    for await (const chunk of res.body) {
      const buf = Buffer.from(chunk);
      if (!out.write(buf)) await new Promise((r) => out.once('drain', r));
      got += buf.length;
      const pct = total ? Math.floor((got / total) * 100) : -1;
      if (pct !== lastPct) { lastPct = pct; send({ state: 'downloading', pct }); }
    }
    await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
    await fs.promises.rename(tmp, dest);
    send({ state: 'done', file: dest });
    shell.openPath(dest);
    return { ok: true, file: dest };
  } catch (err) {
    fs.promises.unlink(tmp).catch(() => {});
    send({ state: 'error', error: String((err && err.message) || err) });
    return { ok: false, error: String((err && err.message) || err) };
  } finally { updDownloading = false; }
});

// 点完成通知把 app 拉到前台（渲染层 window.focus() 唤不醒最小化/被遮挡的窗口）
ipcMain.handle('win:focus', () => {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

// 预览全屏时藏掉左上角红黄绿系统按钮——它和右侧自家关闭图标太像，容易让人误点
ipcMain.handle('win:traffic', (e, { show }) => {
  if (!win || win.isDestroyed() || typeof win.setWindowButtonVisibility !== 'function') return;
  win.setWindowButtonVisibility(!!show);
});

// ==== 二开: win-agy —— Windows TitleBarOverlay 随皮肤变色 + 主进程原生系统通知 ====
ipcMain.handle('win:set-overlay-theme', (e, { color, symbolColor, height } = {}) => {
  if (process.platform !== 'win32' || !win || win.isDestroyed() || typeof win.setTitleBarOverlay !== 'function') return { ok: false };
  try {
    win.setTitleBarOverlay({
      color: color || '#00000000',
      symbolColor: symbolColor || '#c8c4bc',
      height: Number(height) || 38,
    });
    return { ok: true };
  } catch (err) { return { ok: false, error: err.message }; }
});

const activeNotifications = new Set();
ipcMain.handle('notify:show', (e, { title, body, sid, tabId } = {}) => {
  try {
    if (!Notification.isSupported()) return { ok: false, error: 'unsupported' };
    const iconPath = path.join(__dirname, '..', 'build', 'icon.png');
    const n = new Notification({
      title: String(title || 'FanBox'),
      body: String(body || ''),
      silent: true, // 提示音由渲染层统一播放，杜绝双响
      ...(fs.existsSync(iconPath) ? { icon: iconPath } : {}),
    });
    activeNotifications.add(n);
    n.on('click', () => {
      if (win && !win.isDestroyed()) {
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
        win.webContents.send('notify:clicked', { sid: sid || '', tabId: tabId || '' });
      }
    });
    n.on('close', () => activeNotifications.delete(n));
    n.show();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});
// ==== /二开: win-agy ====

// 界面语言：用户手动选过的存在 ~/.fanbox/config.json（渲染层切换时写入），没选过跟随系统
function uiLang() {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.fanbox', 'config.json'), 'utf8'));
    if (c.lang === 'zh' || c.lang === 'en') return c.lang;
  } catch { /* 没配置过 */ }
  return String(app.getLocale() || '').toLowerCase().startsWith('zh') ? 'zh' : 'en';
}
const M = (zh, en) => (uiLang() === 'zh' ? zh : en);

// ---------- 合盖继续运行（禁用合盖休眠）----------
// macOS 的「合盖休眠」是独立机制，caffeinate / powerSaveBlocker 这类 power assertion 都挡不住，
// 唯一手段是 `pmset -a disablesleep 1`（需 root）。为避免智能模式反复弹密码，首次开启时装一条
// 仅限 pmset disablesleep 0/1 的 sudoers 免密规则，之后静默切换。
// 智能模式：只有「开关开 且 有终端在跑」才真正禁休眠；终端全退/退出 app 立即恢复，绝不让 Mac 一直不睡。
const CONFIG = path.join(os.homedir(), '.fanbox', 'config.json');
function readConfig() { try { return JSON.parse(fs.readFileSync(CONFIG, 'utf8')); } catch { return {}; } }
function writeConfig(patch) {
  try { const c = readConfig(); Object.assign(c, patch); fs.mkdirSync(path.dirname(CONFIG), { recursive: true }); fs.writeFileSync(CONFIG, JSON.stringify(c, null, 2)); }
  catch { /* 写失败不致命，下次再写 */ }
}
let lidIntent = false; // 用户意图（侧栏/菜单勾选），跨会话持久
let lidActive = false; // 当前是否已对系统下达禁休眠
let wechatStayAwake = false; // 「微信遥控不断线」开关，跨会话持久
let wechatConnected = false; // 微信 ClawBot 当前是否连着（bridge 回调更新）

// ---- agent 工作状态检测：前台不是裸 shell = 终端里有东西在跑（和微信 termControl 同一判据）----
const BARE_SHELL = /^-?(zsh|bash|sh|fish|login|pwsh(?:\.exe)?|powershell(?:\.exe)?|cmd(?:\.exe)?)$/i;
function baseProcName(proc) {
  return String(proc || '').split(/[\\/]/).pop().replace(/^-/, '');
}
function termBusyAny() {
  for (const p of terminals.values()) {
    const proc = baseProcName(p && p.process);
    if (proc && !BARE_SHELL.test(proc)) return true;
  }
  return false;
}
// 收工不立刻放行休眠：agent 工具调用间隙 / 刚跑完下一句还没起，留 2 分钟缓冲防误判
const IDLE_GRACE_MS = 2 * 60 * 1000;
let lastBusyAt = 0;
let lidPoke = null; // 终端一有输出就尽快结算（1s 去抖），刚启动的 agent 不用等 30s 轮询才被护住
function termsBusyRecently() {
  if (termBusyAny()) { lastBusyAt = Date.now(); return true; }
  return lidActive && Date.now() - lastBusyAt < IDLE_GRACE_MS;
}

// 电源状态汇总：渲染层侧栏开关 + 状态点都吃这一份
function powerPayload() {
  const busy = termBusyAny();
  return {
    ok: true, platform: process.platform,
    lid: lidIntent, wechat: wechatStayAwake, active: lidActive,
    busy, terms: terminals.size, wechatConnected,
    // 分条「正在生效」判定，侧栏状态点直接用（lid 侧含收工缓冲期）
    lidHolding: lidIntent && terminals.size > 0 && (busy || (lidActive && Date.now() - lastBusyAt < IDLE_GRACE_MS)),
    wechatHolding: wechatStayAwake && wechatConnected,
  };
}
function sendPower() {
  if (win && !win.isDestroyed()) win.webContents.send('power:changed', powerPayload());
}

// 用 sudo -n（非交互）切换；sudoers 没装好就直接失败、绝不在后台弹密码
function trySetDisableSleep(on) {
  if (process.platform !== 'darwin') return false;
  // stdio 全静音：免密规则没装时 `sudo -n` 会往 stderr 喷「a password is required」，无害但会误导
  try { require('child_process').execFileSync('/usr/bin/sudo', ['-n', 'pmset', '-a', 'disablesleep', on ? '1' : '0'], { stdio: 'ignore' }); return true; }
  catch { return false; }
}

// 首次开启时弹一次系统管理员框，装仅限本用户、仅限 pmset disablesleep 0/1 的免密规则
function installSudoers() {
  return new Promise((resolve) => {
    const user = (os.userInfo().username || '').replace(/[^a-zA-Z0-9._-]/g, '');
    if (!user) return resolve(false);
    const sh = [
      '#!/bin/sh', 'set -e',
      'f=/etc/sudoers.d/fanbox-pmset',
      "cat > \"$f\" <<'EOF'",
      `${user} ALL=(root) NOPASSWD: /usr/bin/pmset -a disablesleep 0, /usr/bin/pmset -a disablesleep 1`,
      'EOF',
      'chown root:wheel "$f"',
      'chmod 440 "$f"',
      '/usr/sbin/visudo -cf "$f" || { rm -f "$f"; exit 1; }',
      '',
    ].join('\n');
    let tmp;
    try { tmp = path.join(app.getPath('temp'), 'fanbox-sudoers-install.sh'); fs.writeFileSync(tmp, sh, { mode: 0o700 }); }
    catch { return resolve(false); }
    const apple = `do shell script "/bin/sh " & quoted form of "${tmp}" with administrator privileges`;
    console.log('[lid] running osascript admin prompt, tmp =', tmp);
    require('child_process').execFile('/usr/bin/osascript', ['-e', apple], (err, stdout, stderr) => {
      console.log('[lid] osascript done. err =', err && err.message, '| stderr =', stderr);
      try { fs.unlinkSync(tmp); } catch { /* */ }
      resolve(!err); // 用户取消 → err（-128）→ false
    });
  });
}

// 确保 pmset 免密规则就位（探针：设 0 无害；不行就装一次规则）。两个开关共用。
async function ensurePmsetRule() {
  if (process.platform !== 'darwin') return false;
  if (trySetDisableSleep(false)) return true; // 已有免密规则
  return installSudoers();
}

// 按「意图 × 触发条件」结算系统状态，幂等。终端起落、agent 忙闲轮询、微信连断、开关变化都调它。
//  两条独立诉求 OR 起来：① 合盖继续干活（要有 agent 正在干活）② 微信遥控不断线（微信连着就保持唤醒，断开自动恢复）
function refreshLidGuard() {
  if (process.platform !== 'darwin') return;
  const want = (lidIntent && terminals.size > 0 && termsBusyRecently()) || (wechatStayAwake && wechatConnected);
  if (want !== lidActive) {
    const ok = trySetDisableSleep(want);
    if (want && !ok) { // 免密规则丢了，两个开关都退回关闭，别让用户以为还护着
      lidIntent = false; wechatStayAwake = false;
      writeConfig({ lidStayAwake: false, wechatStayAwake: false });
    }
    lidActive = want && ok;
    buildMenu();
  }
  sendPower();
}

// 侧栏开关 / 菜单勾选共用的入口
async function setLidIntent(on) {
  console.log('[lid] setLidIntent called, on =', on);
  if (process.platform !== 'darwin') return { ok: false, error: 'macOS only' };
  if (on) {
    const choice = dialog.showMessageBoxSync(win && !win.isDestroyed() ? win : undefined, {
      type: 'warning', buttons: [M('开启', 'Enable'), M('取消', 'Cancel')], defaultId: 0, cancelId: 1,
      message: M('Agent 干活时，合盖继续', 'Keep working with lid closed'),
      detail: M('翻箱能看到每个终端窗口的工作状态。开启后：只要检测到有 agent 正在干活，合上盖子也不休眠，任务接着跑；所有终端都空闲约两分钟后，自动恢复正常休眠——不会让 Mac 一直不睡。\n\n注意：合盖期间持续耗电发热，建议接电源。\n\n首次开启需输入一次管理员密码（装一条仅限电源设置的免密规则）。',
        'FanBox watches what each terminal is doing. When any agent is actively working, closing the lid won\'t sleep the Mac — the task keeps going. Once every terminal has been idle for ~2 minutes, normal sleep resumes automatically.\n\nNote: it keeps drawing power and heat while closed; stay plugged in.\n\nFirst time needs your admin password once (installs a power-only passwordless rule).'),
    });
    console.log('[lid] warning dialog choice =', choice, '(0=开启)');
    if (choice !== 0) { buildMenu(); sendPower(); return { ok: false, error: 'cancelled' }; } // 取消 → 复位勾选
    // 探针：能否免密 sudo（设 0 无害）。不行就装规则。
    const probe = trySetDisableSleep(false);
    console.log('[lid] sudo probe ok =', probe, '→', probe ? '已有免密规则' : '需安装');
    if (!probe) {
      const installed = await installSudoers();
      console.log('[lid] installSudoers result =', installed);
      if (!installed) { buildMenu(); sendPower(); return { ok: false, error: 'setup-cancelled' }; } // 装失败/取消 → 保持关闭
    }
  }
  lidIntent = !!on;
  writeConfig({ lidStayAwake: !!on });
  refreshLidGuard();
  buildMenu();
  return { ok: true, on: lidIntent };
}

// 侧栏「离开电脑」两个开关的 IPC（微信开关的 handler 在下方微信段，要联动 bridge）
ipcMain.handle('power:state', () => powerPayload());
ipcMain.handle('power:setLid', async (e, { on } = {}) => {
  const r = await setLidIntent(!!on);
  return { ...powerPayload(), ...r };
});

// 原生菜单——关键是 Edit role，终端里的 ⌘C/⌘V 才生效
function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ label: 'FanBox', submenu: [
      { role: 'about', label: M('关于 FanBox', 'About FanBox') },
      { label: M('检查更新…', 'Check for Updates…'), click: () => checkUpdate({ manual: true }) },
      { type: 'separator' },
      { role: 'hide', label: M('隐藏 FanBox', 'Hide FanBox') }, { role: 'hideOthers', label: M('隐藏其他', 'Hide Others') }, { role: 'unhide', label: M('全部显示', 'Show All') },
      { type: 'separator' },
      { role: 'quit', label: M('退出 FanBox', 'Quit FanBox') },
    ] }] : []),
    { label: M('文件', 'File'), submenu: [
      ...(isMac ? [] : [{ label: M('检查更新…', 'Check for Updates…'), click: () => checkUpdate({ manual: true }) }, { type: 'separator' }]),
      isMac ? { role: 'close' } : { role: 'quit' },
    ] },
    // ==== 二开: input-box-editor —— 编辑菜单优先路由到终端输入区编辑器，非输入区原样回退原生 webContents ====
    { label: M('编辑', 'Edit'), submenu: [
      {
        label: M('撤销', 'Undo'), accelerator: 'CmdOrCtrl+Z',
        click: (_item, w) => {
          if (!w || w.isDestroyed()) return;
          w.webContents.executeJavaScript('Boolean(window.__fbMenuEdit && window.__fbMenuEdit("undo"))')
            .then((ok) => { if (!ok && !w.isDestroyed()) w.webContents.undo(); })
            .catch(() => { if (!w.isDestroyed()) w.webContents.undo(); });
        },
      },
      {
        label: M('重做', 'Redo'), accelerator: isMac ? 'Shift+Cmd+Z' : 'Ctrl+Y',
        click: (_item, w) => {
          if (!w || w.isDestroyed()) return;
          w.webContents.executeJavaScript('Boolean(window.__fbMenuEdit && window.__fbMenuEdit("redo"))')
            .then((ok) => { if (!ok && !w.isDestroyed()) w.webContents.redo(); })
            .catch(() => { if (!w.isDestroyed()) w.webContents.redo(); });
        },
      },
      { type: 'separator' },
      {
        label: M('剪切', 'Cut'), accelerator: 'CmdOrCtrl+X',
        click: (_item, w) => {
          if (!w || w.isDestroyed()) return;
          w.webContents.executeJavaScript('Boolean(window.__fbMenuEdit && window.__fbMenuEdit("cut"))')
            .then((ok) => { if (!ok && !w.isDestroyed()) w.webContents.cut(); })
            .catch(() => { if (!w.isDestroyed()) w.webContents.cut(); });
        },
      },
      { role: 'copy', label: M('复制', 'Copy') }, { role: 'paste', label: M('粘贴', 'Paste') },
      {
        label: M('全选', 'Select All'), accelerator: 'CmdOrCtrl+A',
        click: (_item, w) => {
          if (!w || w.isDestroyed()) return;
          w.webContents.executeJavaScript('Boolean(window.__fbMenuEdit && window.__fbMenuEdit("selectAll"))')
            .then((ok) => { if (!ok && !w.isDestroyed()) w.webContents.selectAll(); })
            .catch(() => { if (!w.isDestroyed()) w.webContents.selectAll(); });
        },
      },
    ] },
    // ==== /二开: input-box-editor ====
    { label: M('视图', 'View'), submenu: [
      { role: 'reload', label: M('重新加载', 'Reload') }, { role: 'toggleDevTools', label: M('开发者工具', 'Developer Tools') },
      { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
      { type: 'separator' }, { role: 'togglefullscreen', label: M('全屏', 'Full Screen') },
      ...(isMac ? [{ type: 'separator' }, {
        // 合盖继续干活：仅在检测到 agent 正在干活时真正生效（智能模式）；勾选状态反映用户意图
        label: lidActive ? M('合盖继续干活（生效中）', 'Keep working with lid closed (active)') : M('合盖继续干活', 'Keep working with lid closed'),
        type: 'checkbox', checked: lidIntent,
        click: (item) => { setLidIntent(item.checked); },
      }] : []),
    ] },
    { role: 'window', label: M('窗口', 'Window'), submenu: [{ role: 'minimize', label: M('最小化', 'Minimize') }, { role: 'zoom' }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
  else if (win && !win.isDestroyed()) { win.show(); win.focus(); } // 从 Dock 点回来：显示隐藏的窗口，状态原样还在
});
// ==== 二开: win-agy —— 统一优雅退出流（防误杀 + 2s 刷盘落盘 + will-quit 必清全部 PTY/Helper）====
let quitConfirmed = false;
let isQuitting = false; // 真正退出（⌘Q / 菜单退出 / Win 关窗）才置真；Mac 点红叉只隐藏不退出
let isShuttingDown = false;
let flushSeq = 0;
const flushWaiters = new Map();

ipcMain.on('app:flush-done', (e, { reqId } = {}) => {
  const done = flushWaiters.get(reqId);
  if (done) { flushWaiters.delete(reqId); done(); }
});

function requestRendererFlush(timeoutMs = 2000) {
  return new Promise((resolve) => {
    if (!win || win.isDestroyed() || !win.webContents || win.webContents.isDestroyed()) return resolve();
    const reqId = 'fl' + (++flushSeq);
    const timer = setTimeout(() => { flushWaiters.delete(reqId); resolve(); }, timeoutMs);
    flushWaiters.set(reqId, () => { clearTimeout(timer); resolve(); });
    try { win.webContents.send('app:before-quit-flush', { reqId }); }
    catch { clearTimeout(timer); flushWaiters.delete(reqId); resolve(); }
  });
}

async function requestGracefulQuit({ force = false, source = 'close' } = {}) {
  if (isShuttingDown) return;
  if (!force && !quitConfirmed && terminals.size > 0) {
    const choice = dialog.showMessageBoxSync(win && !win.isDestroyed() ? win : undefined, {
      type: 'warning',
      buttons: [M('取消', 'Cancel'), M('退出', 'Quit')],
      defaultId: 0,
      cancelId: 0,
      message: M(`还有 ${terminals.size} 个终端会话在运行`, `${terminals.size} terminal session(s) still running`),
      detail: M('退出会终止正在运行的 agent 任务，确定退出？', 'Quitting will terminate running agent tasks. Quit anyway?'),
    });
    if (choice !== 1) return;
    quitConfirmed = true;
  }
  isShuttingDown = true;
  isQuitting = true;
  try { await requestRendererFlush(2000); } catch { /* 超时兜底不阻断退出 */ }
  app.quit();
}
global.__fanboxShutdown = requestGracefulQuit;

function killAllPtysAndResources() {
  for (const [, p] of [...terminals]) {
    const pid = p && p.pid;
    if (process.platform === 'win32' && pid) {
      // 同步清整个 PTY 进程树，杜绝退出后残留孤儿 agy.exe 占用锁文件
      try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 1500 }); } catch { /* */ }
    }
    try { p.kill(); } catch { /* */ }
  }
  terminals.clear();
  if (typeof tabSessionRegistry !== 'undefined') tabSessionRegistry.clear();
  if (typeof openingBySid !== 'undefined') openingBySid.clear();
  if (lidActive) { trySetDisableSleep(false); lidActive = false; } // 终端没了，别让 Mac 一直不睡
  recorders.forEach((r) => { try { r.stream.end(); } catch { /* */ } }); // 收尾刷盘，别丢最后几行
  recorders.clear();
  if (typeof watchers !== 'undefined') {
    for (const [, w] of watchers) { try { w.close(); } catch { /* */ } }
    watchers.clear();
  }
  try { if (global.__fanboxCloseWatchers) global.__fanboxCloseWatchers(); } catch { /* */ }
  try { if (global.__fanboxWinHelper) global.__fanboxWinHelper.kill(); } catch { /* */ }
  // 清理本实例写入的 runtime.json
  try {
    if (fs.existsSync(FANBOX_RUNTIME_FILE)) {
      const rt = JSON.parse(fs.readFileSync(FANBOX_RUNTIME_FILE, 'utf8'));
      if (rt && rt.pid === process.pid) fs.unlinkSync(FANBOX_RUNTIME_FILE);
    }
  } catch { /* */ }
}

app.on('before-quit', (e) => {
  if (isShuttingDown) return;
  if (process.platform === 'darwin' && (quitConfirmed || terminals.size === 0)) {
    isShuttingDown = true;
    isQuitting = true;
    return;
  }
  e.preventDefault();
  requestGracefulQuit({ source: 'before-quit' });
});
app.on('window-all-closed', () => {
  killAllPtysAndResources();
  if (process.platform !== 'darwin') app.quit();
});
// 退出兜底：无论怎么退，都显式回收全部 PTY、Helper、Watcher，Mac 恢复系统休眠
app.on('will-quit', () => {
  killAllPtysAndResources();
  if (process.platform === 'darwin') trySetDisableSleep(false);
});
// ==== /二开: win-agy ====

// ---------- 终端录制（黑匣子）：把 PTY 字节流旁路成 asciinema v2 .cast ----------
// 设计铁律：录制器是一根哑管子——只异步旁路字节，全程 try/catch，写失败就静默自废，
// 绝不把异常抛回 PTY 数据通路。所有「聪明」（压缩/变速/导出）都推迟到回放层做。
const recorders = new Map(); // id -> { stream, start, path }
const REC_DIR = () => path.join(app.getPath('userData'), 'recordings');
function recEnabled() {
  if (AGY_ONLY) return process.env.FANBOX_RECORD === '1';
  return process.env.FANBOX_NO_RECORD !== '1';
}
// 常开录制不能让磁盘无限涨：保留最近 60 个 / 总量 800MB，超了从最旧删起（正在录的跳过）
function recPrune() {
  try {
    const dir = REC_DIR();
    if (!fs.existsSync(dir)) return;
    const live = new Set([...recorders.values()].map((r) => r.path));
    const files = fs.readdirSync(dir).filter((n) => n.endsWith('.cast'))
      .map((n) => path.join(dir, n)).filter((f) => !live.has(f))
      .map((f) => { try { return { f, st: fs.statSync(f) }; } catch { return null; } }).filter(Boolean)
      .sort((a, b) => a.st.mtimeMs - b.st.mtimeMs); // 旧→新
    const MAX_FILES = 60, MAX_BYTES = 800 * 1024 * 1024;
    let total = files.reduce((s, x) => s + x.st.size, 0), count = files.length;
    for (const x of files) {
      if (count <= MAX_FILES && total <= MAX_BYTES) break;
      try { fs.rmSync(x.f, { force: true }); total -= x.st.size; count--; } catch { /* */ }
    }
  } catch { /* */ }
}
function recStart(id, { cols, rows, cwd, theme }) {
  if (!recEnabled()) return;
  try {
    const dir = REC_DIR();
    fs.mkdirSync(dir, { recursive: true });
    recPrune();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(dir, `${stamp}-${id}.cast`);
    const stream = fs.createWriteStream(file, { flags: 'a' });
    stream.on('error', () => { try { recorders.delete(id); } catch { /* */ } }); // 盘满/权限等：自废，不连累终端
    const header = {
      version: 2, width: cols || 80, height: rows || 24,
      timestamp: Math.floor(Date.now() / 1000), env: { TERM: 'xterm-256color' },
      // fanbox 私有元信息：回放/列表用，asciinema 标准解析器会忽略未知字段
      fanbox: { cwd: cwd || '', cols: cols || 80, rows: rows || 24, startedAt: Date.now(), theme: theme || '' },
    };
    stream.write(JSON.stringify(header) + '\n');
    recorders.set(id, { stream, start: Date.now(), path: file });
  } catch { /* 录制失败静默自废 */ }
}
function recEvent(id, code, data) {
  const r = recorders.get(id);
  if (!r) return;
  try { r.stream.write(JSON.stringify([(Date.now() - r.start) / 1000, code, data]) + '\n'); }
  catch { /* */ }
}
function recStop(id) {
  const r = recorders.get(id);
  if (!r) return;
  recorders.delete(id);
  try { r.stream.end(); } catch { /* */ }
}

// ==== 二开: win-agy —— 主进程权威 Tab↔Session 进程代次表 + 原子占位 + Windows PowerShell 探测 ====
const tabSessionRegistry = new Map(); // tabId -> { tabId, ptyPid, startCwd, liveCwd, sid, claimSource, agyPid, agyCreatedAt, boundAt }
const openingBySid = new Map(); // sid -> { tabId, at }，15s 有效防连点双开
const OPENING_TTL_MS = 15000;

function pruneOpening() {
  const now = Date.now();
  for (const [sid, rec] of openingBySid) {
    if (now - rec.at > OPENING_TTL_MS) openingBySid.delete(sid);
  }
}

function findTabBySid(sid) {
  if (!sid) return null;
  for (const entry of tabSessionRegistry.values()) {
    if (entry.sid === sid && terminals.has(entry.tabId)) return entry;
  }
  return null;
}

function findOpeningBySid(sid) {
  pruneOpening();
  if (!sid) return null;
  const rec = openingBySid.get(sid);
  if (!rec) return null;
  if (rec.tabId && rec.tabId !== '__pending__' && !terminals.has(rec.tabId)) {
    openingBySid.delete(sid);
    return null;
  }
  return rec;
}

function findTabByPidAncestor(pid, parentsMap) {
  if (!pid || !parentsMap) return null;
  const pidToTab = new Map();
  for (const [tabId, entry] of tabSessionRegistry) {
    if (entry.ptyPid && terminals.has(tabId)) pidToTab.set(Number(entry.ptyPid), tabId);
  }
  if (!pidToTab.size) return null;
  let cur = Number(pid);
  const visited = new Set();
  for (let depth = 0; depth < 16 && cur > 0; depth++) {
    if (visited.has(cur)) break;
    visited.add(cur);
    const hit = pidToTab.get(cur);
    if (hit) return hit;
    const next = Number(parentsMap[String(cur)] || 0);
    if (!next || next === cur) break;
    cur = next;
  }
  return null;
}

function confirmTabSession(tabId, sid, agyPid, agyCreatedAt, source = 'lock', agent = 'agy') {
  const entry = tabSessionRegistry.get(tabId);
  if (!entry || !sid) return;
  const ag = agent || entry.agent || 'agy';
  const prevSid = entry.sid || '';
  const changed = prevSid !== sid || entry.agent !== ag || entry.agyPid !== (Number(agyPid) || 0) || entry.agyCreatedAt !== String(agyCreatedAt || '');
  entry.sid = sid;
  entry.agent = ag;
  entry.agyPid = Number(agyPid) || entry.agyPid || 0;
  entry.agyCreatedAt = String(agyCreatedAt || entry.agyCreatedAt || '');
  entry.claimSource = source;
  entry.boundAt = Date.now();
  openingBySid.delete(sid);
  if (changed && win && !win.isDestroyed()) {
    win.webContents.send('session:tab-changed', {
      tabId, sid, prevSid, agent: ag, agyPid: entry.agyPid, agyCreatedAt: entry.agyCreatedAt,
      action: prevSid && prevSid !== sid ? 'rebind' : 'bind',
    });
  }
}

function syncWinLiveAgent(agent, detailsMap, procSnap) {
  if (process.platform !== 'win32' || !detailsMap || !procSnap) return;
  const ag = agent || 'agy';
  const parents = procSnap.parents || {};
  const procList = ag === 'codex' ? (procSnap.codexs || []) : (procSnap.agys || []);
  const aliveKey = new Set();
  for (const a of procList) {
    aliveKey.add(`${a.pid}:${a.startTime || ''}`);
    aliveKey.add(`${a.pid}:`);
  }
  // 1. 建立 tabId -> 当前子树里该引擎的活锁会话
  const liveByTab = new Map();
  for (const [convId, info] of detailsMap) {
    if (!info || !info.pid || info.pid <= 0) continue;
    const tabId = findTabByPidAncestor(info.pid, parents);
    if (tabId) {
      liveByTab.set(tabId, { sid: convId, pid: info.pid, startTime: String(info.startTime || '') });
    }
  }
  // 2. 逐 Tab 执行精确绑定、换代接力或核销同引擎旧 SID（跨引擎互不误伤）
  const now = Date.now();
  for (const [tabId, entry] of tabSessionRegistry) {
    if (!terminals.has(tabId)) continue;
    const hit = liveByTab.get(tabId);
    if (hit) {
      if (entry.sid !== hit.sid || entry.agent !== ag || entry.agyPid !== hit.pid || entry.agyCreatedAt !== hit.startTime) {
        confirmTabSession(tabId, hit.sid, hit.pid, hit.startTime, 'lock', ag);
      }
      continue;
    }
    const entryAg = entry.agent || 'agy';
    if (entry.sid && entryAg === ag) {
      // 刚显式拉起 12s 宽限期内还没写好 .lock 文件不提前核销
      if (entry.claimSource === 'explicit' && !entry.agyPid && now - (entry.boundAt || 0) < 12000) continue;
      const key = `${entry.agyPid}:${entry.agyCreatedAt || ''}`;
      const procAlive = entry.agyPid > 0 && (aliveKey.has(key) || (!entry.agyCreatedAt && aliveKey.has(`${entry.agyPid}:`)));
      const lockAlive = detailsMap.has(entry.sid);
      if (!procAlive && !lockAlive) {
        const prevSid = entry.sid;
        entry.sid = null;
        entry.agyPid = 0;
        entry.agyCreatedAt = '';
        entry.claimSource = null;
        if (win && !win.isDestroyed()) {
          win.webContents.send('session:tab-changed', { tabId, sid: null, prevSid, agent: ag, agyPid: 0, agyCreatedAt: '', action: 'unbind' });
        }
      }
    }
  }
}

function syncWinLiveAgy(detailsMap, procSnap) {
  return syncWinLiveAgent('agy', detailsMap, procSnap);
}

global.__fanboxPty = {
  findTabBySid,
  findOpeningBySid,
  findTabByPidAncestor,
  confirmTabSession,
  syncWinLiveAgy,
  syncWinLiveAgent,
  getTabMeta: (tabId) => tabSessionRegistry.get(tabId) || null,
};

ipcMain.handle('session:claim-open', (e, { sid, tabId } = {}) => {
  pruneOpening();
  if (!sid) return { ok: true };
  const existing = findTabBySid(sid);
  if (existing) return { ok: false, existingTabId: existing.tabId, reason: 'already-open' };
  const opening = findOpeningBySid(sid);
  if (opening) return { ok: false, existingTabId: opening.tabId === '__pending__' ? '' : opening.tabId, reason: 'opening' };
  openingBySid.set(sid, { tabId: tabId || '__pending__', at: Date.now() });
  return { ok: true };
});

ipcMain.handle('session:release-open', (e, { sid, tabId } = {}) => {
  if (sid) {
    const rec = openingBySid.get(sid);
    if (rec && (!tabId || rec.tabId === tabId || rec.tabId === '__pending__')) openingBySid.delete(sid);
  }
  return { ok: true };
});

ipcMain.handle('session:bind-tab', (e, { tabId, sid, agent, source, agyPid, agyCreatedAt } = {}) => {
  if (!tabId) return { ok: false };
  let entry = tabSessionRegistry.get(tabId);
  if (!entry) {
    const p = terminals.get(tabId);
    entry = { tabId, ptyPid: (p && p.pid) || 0, startCwd: '', liveCwd: '', sid: null, agent: 'agy', claimSource: null, agyPid: 0, agyCreatedAt: '', boundAt: 0 };
    tabSessionRegistry.set(tabId, entry);
  }
  entry.sid = sid || null;
  if (agent) entry.agent = String(agent);
  entry.claimSource = source || 'explicit';
  if (agyPid) entry.agyPid = Number(agyPid);
  if (agyCreatedAt) entry.agyCreatedAt = String(agyCreatedAt);
  entry.boundAt = Date.now();
  if (sid) openingBySid.set(sid, { tabId, at: Date.now() });
  return { ok: true };
});

ipcMain.handle('session:unbind-tab', (e, { tabId } = {}) => {
  const entry = tabSessionRegistry.get(tabId);
  if (entry) {
    if (entry.sid) openingBySid.delete(entry.sid);
    entry.sid = null;
    entry.agyPid = 0;
    entry.agyCreatedAt = '';
    entry.claimSource = null;
  }
  return { ok: true };
});

ipcMain.on('session:update-cwd', (e, { tabId, cwd } = {}) => {
  const entry = tabSessionRegistry.get(tabId);
  if (entry && cwd && typeof cwd === 'string') entry.liveCwd = cwd;
});

ipcMain.handle('session:registry-snapshot', () => {
  const out = {};
  for (const [tabId, entry] of tabSessionRegistry) {
    out[tabId] = { ...entry };
  }
  return { ok: true, entries: out };
});

let _winShellCache = null;
function resolveWinShell() {
  if (_winShellCache) return _winShellCache;
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const pwshCands = [
    path.join(pf, 'PowerShell', '7', 'pwsh.exe'),
    path.join(localApp, 'Microsoft', 'WindowsApps', 'pwsh.exe'),
  ];
  for (const c of pwshCands) {
    if (fs.existsSync(c)) { _winShellCache = c; return c; }
  }
  try {
    const out = execFileSync('where.exe', ['pwsh.exe'], { encoding: 'utf8', timeout: 2500, windowsHide: true });
    const hit = String(out || '').split(/\r?\n/).map((s) => s.trim()).find((x) => x && fs.existsSync(x));
    if (hit) { _winShellCache = hit; return hit; }
  } catch { /* 回退 Windows PowerShell 5.1 */ }
  _winShellCache = 'powershell.exe';
  return _winShellCache;
}

function getWinInitScriptPath() {
  const repoScript = path.join(__dirname, '..', 'scripts', 'win', 'agy-init.ps1');
  if (fs.existsSync(repoScript)) return repoScript;
  const userScript = path.join(os.homedir(), '.config', 'fanbox', 'agy-init.ps1');
  if (fs.existsSync(userScript)) return userScript;
  return '';
}

function prependWinEnvPath(env, dirToAdd) {
  if (!dirToAdd || !fs.existsSync(dirToAdd)) return;
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'Path';
  const cur = String(env[pathKey] || '');
  const parts = cur.split(';').filter(Boolean);
  const low = dirToAdd.toLowerCase();
  if (!parts.some((x) => x.toLowerCase() === low)) {
    env[pathKey] = dirToAdd + (cur ? ';' + cur : '');
  }
}
// ==== /二开: win-agy ====

// ---------- 终端 IPC（node-pty）----------
ipcMain.handle('pty:spawn', (e, { id, cwd, cols, rows, theme }) => {
  if (!pty) return { ok: false, error: 'node-pty 未编译，跑：npm run rebuild' };
  const isWin = process.platform === 'win32';
  // Windows 绝不读 process.env.SHELL（防被 Git Bash 劫持），优先 pwsh.exe 回退 powershell.exe
  const shellPath = isWin ? resolveWinShell() : (process.env.SHELL || '/bin/zsh');
  const startCwd = cwd && fs.existsSync(cwd) ? cwd : os.homedir();
  let shellArgs;
  if (isWin) {
    const initScript = getWinInitScriptPath();
    if (initScript) {
      const escaped = initScript.replace(/'/g, "''");
      shellArgs = ['-NoLogo', '-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', `. '${escaped}'`];
    } else {
      shellArgs = ['-NoLogo', '-NoExit'];
    }
  } else {
    // login shell（-l）：GUI 启动的进程只继承精简 PATH，不读 .zprofile/.zlogin
    shellArgs = ['-l'];
  }
  const env = {
    ...process.env, TERM: 'xterm-256color', FANBOX: '1',
    // 终端里的 agent 天生知道自己是几号窗口、控制接口在哪、门票是啥——skill 零配置（见 docs/12）
    FANBOX_TERM_ID: id, FANBOX_CTL: `http://127.0.0.1:${PORT}/api/agent`, FANBOX_CTL_TOKEN: AGENT_TOKEN,
  };
  // ==== 二开: 清掉 Claude Code 的污染环境变量 ====
  for (const k of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_EXECPATH', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ATTENDED', 'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_PID']) delete env[k];
  // ==== 二开: TERM_PROGRAM 归属改写为 fanbox ====
  env.TERM_PROGRAM = 'fanbox';
  delete env.TERM_PROGRAM_VERSION;
  if (isWin) {
    // Windows 自动把 %LOCALAPPDATA%\agy\bin 前插进 PTY PATH，设 PYTHONUTF8=1，不强注 LANG=zh_CN.UTF-8
    const agyBinDir = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'agy', 'bin');
    prependWinEnvPath(env, agyBinDir);
    env.PYTHONUTF8 = '1';
    env.PYTHONIOENCODING = 'utf-8';
  } else if (!/UTF-8/i.test(env.LC_ALL || env.LC_CTYPE || env.LANG || '')) {
    env.LANG = 'zh_CN.UTF-8';
  }
  let p;
  try {
    p = pty.spawn(shellPath, shellArgs, {
      name: 'xterm-256color',
      cols: cols || 80,
      rows: rows || 24,
      cwd: startCwd,
      env,
    });
  } catch (err) { return { ok: false, error: err.message }; }
  terminals.set(id, p);
  tabSessionRegistry.set(id, {
    tabId: id, ptyPid: p.pid || 0, startCwd, liveCwd: startCwd,
    sid: null, agent: null, claimSource: null, agyPid: 0, agyCreatedAt: '', boundAt: 0,
  });
  refreshLidGuard(); // 开关开着时，第一个终端起来即生效
  recStart(id, { cols, rows, cwd: startCwd, theme });
  p.onData((data) => {
    if (win && !win.isDestroyed()) win.webContents.send('pty:data', { id, data });
    // 开关开着但还没生效 → 有输出说明可能刚开工，尽快结算电源守卫（1s 去抖）
    if (lidIntent && !lidActive && !lidPoke) lidPoke = setTimeout(() => { lidPoke = null; refreshLidGuard(); }, 1000);
    recEvent(id, 'o', data);
    const stripped = data.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b[()][AB0]|\r/g, '');
    termTails.set(id, ((termTails.get(id) || '') + stripped).slice(-4000)); // 留最后 ~4KB，给微信 agent 看「最近输出」
    termBufs.set(id, ((termBufs.get(id) || '') + stripped).slice(-200000)); // 大缓冲给 /api/agent/read
    termLastOut.set(id, Date.now());
    const ws = termWaiters.get(id);
    if (ws) for (const fn of ws) { try { fn(stripped); } catch { /* 单个 waiter 异常不连累别人 */ } }
  });
  p.onExit(({ exitCode }) => {
    terminals.delete(id);
    const reg = tabSessionRegistry.get(id);
    if (reg && reg.sid) openingBySid.delete(reg.sid);
    tabSessionRegistry.delete(id);
    termTails.delete(id);
    termBufs.delete(id);
    termLastOut.delete(id);
    refreshLidGuard(); // 最后一个终端退出即恢复休眠
    recStop(id);
    if (win && !win.isDestroyed()) win.webContents.send('pty:exit', { id, exitCode });
  });
  return { ok: true, cwd: startCwd, pid: p.pid || 0 };
});
// ---------- 剪贴板：复制图片本体 / 复制文件（访达可粘贴）----------
ipcMain.handle('clip:image', (e, { path: p }) => {
  try { const img = nativeImage.createFromPath(p); if (img.isEmpty()) return { ok: false, error: '不是可读图片' }; clipboard.writeImage(img); return { ok: true }; }
  catch (err) { return { ok: false, error: err.message }; }
});
// 终端粘贴：Ctrl/⌘V 时问一句剪贴板里到底是什么。
// 文字照常回文字；资源管理器/访达复制的文件给真实路径（Windows 走常驻 Helper 原生 CF_HDROP 支持多文件）；图片落盘临时目录换路径。
ipcMain.handle('clip:read', async () => {
  try {
    const text = clipboard.readText();
    if (text) return { kind: 'text', text }; // 文字优先：表格类应用同时放文字和位图，别把复制的表格粘成图片路径
    if (process.platform === 'win32') {
      // ==== 二开: win-agy —— 走常驻 Helper 原生 CF_HDROP (15) 1ms 读取单/多文件，回退 FileNameW ====
      let files = [];
      if (global.__fanboxWinHelper && typeof global.__fanboxWinHelper.call === 'function') {
        try {
          const got = await global.__fanboxWinHelper.call('clip_files', {}, 1500);
          if (Array.isArray(got)) files = got.filter((f) => typeof f === 'string' && fs.existsSync(f));
        } catch { /* 回退 FileNameW */ }
      }
      if (!files.length) {
        try {
          const buf = clipboard.readBuffer('FileNameW');
          if (buf && buf.length >= 4) {
            const raw = buf.toString('utf16le').split('\0')[0].trim();
            if (raw && fs.existsSync(raw)) files = [raw];
          }
        } catch { /* */ }
      }
      if (files.length === 1) return { kind: 'file', path: files[0], paths: files };
      if (files.length > 1) return { kind: 'files', path: files[0], paths: files };
      // ==== /二开: win-agy ====
    } else if (process.platform === 'darwin') {
      const fileUrl = clipboard.read('public.file-url');
      if (fileUrl) {
        try {
          const fp = decodeURIComponent(new URL(fileUrl).pathname);
          if (fs.existsSync(fp)) return { kind: 'file', path: fp, paths: [fp] };
        } catch { /* 不是合法 file:// 就当没有 */ }
      }
    }
    const img = clipboard.readImage();
    if (!img.isEmpty()) {
      const dir = path.join(app.getPath('temp'), 'fanbox-drops');
      fs.mkdirSync(dir, { recursive: true });
      const d = new Date(), z = (x) => String(x).padStart(2, '0');
      const name = `粘贴图片-${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}.png`;
      const dest = path.join(dir, name);
      fs.writeFileSync(dest, img.toPNG());
      return { kind: 'image', path: dest };
    }
    return { kind: 'empty' };
  } catch (err) { return { kind: 'error', error: err.message }; }
});
ipcMain.handle('clip:file', (e, { path: p }) => new Promise((resolve) => {
  if (process.platform === 'win32') {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', 'Set-Clipboard -LiteralPath $args[0]', p], { windowsHide: true }, (err) => {
      resolve({ ok: !err, error: err && err.message });
    });
    return;
  }
  // argv 传路径，避免拼进 AppleScript 字面量被注入
  execFile('osascript', ['-e', 'on run argv', '-e', 'set the clipboard to (POSIX file (item 1 of argv))', '-e', 'end run', p], (err) => resolve({ ok: !err, error: err && err.message }));
}));

// 拖拽落盘：file-promise 类拖入（截图浮窗等）没有真实路径，把字节写进临时目录换路径
ipcMain.handle('drop:save', (e, { name, buf }) => {
  try {
    const dir = path.join(app.getPath('temp'), 'fanbox-drops');
    fs.mkdirSync(dir, { recursive: true });
    const safe = String(name || '拖入文件.png').replace(/[/\\:]/g, '_');
    let dest = path.join(dir, safe);
    if (fs.existsSync(dest)) dest = path.join(dir, `${Date.now()}-${safe}`);
    fs.writeFileSync(dest, Buffer.from(buf));
    return { ok: true, path: dest };
  } catch (err) { return { ok: false, error: err.message }; }
});
// 同名不覆盖：foo.png 已存在就退而求其次 foo 2.png（仿访达）
function uniqueDest(dest) {
  if (!fs.existsSync(dest)) return dest;
  const d = path.dirname(dest), ext = path.extname(dest), base = path.basename(dest, ext);
  for (let i = 2; i < 1000; i++) { const c = path.join(d, `${base} ${i}${ext}`); if (!fs.existsSync(c)) return c; }
  return path.join(d, `${Date.now()}-${base}${ext}`);
}
// 拖进文件区：把没路径的拖入内容（截图浮窗等）写进目标目录
ipcMain.handle('drop:save-into', (e, { dir, name, buf }) => {
  try {
    if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return { ok: false, error: '目标目录无效' };
    const safe = String(name || '拖入文件').replace(/[/\\:]/g, '_');
    const dest = uniqueDest(path.join(dir, safe));
    fs.writeFileSync(dest, Buffer.from(buf));
    return { ok: true, path: dest };
  } catch (err) { return { ok: false, error: err.message }; }
});
// 拖进文件区：把已有路径的文件（Finder 文件）复制进目标目录
ipcMain.handle('drop:copy-into', (e, { srcPath, dir }) => {
  try {
    if (!srcPath || !fs.existsSync(srcPath)) return { ok: false, error: '源文件不存在' };
    if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return { ok: false, error: '目标目录无效' };
    const dest = uniqueDest(path.join(dir, path.basename(srcPath)));
    if (path.resolve(srcPath) === path.resolve(dest)) return { ok: true, path: dest }; // 原地拖入，无需复制
    fs.copyFileSync(srcPath, dest);
    return { ok: true, path: dest };
  } catch (err) { return { ok: false, error: err.message }; }
});

ipcMain.on('pty:input', (e, { id, data }) => { const p = terminals.get(id); if (p) { p.write(data); recEvent(id, 'i', data); } });
ipcMain.on('pty:resize', (e, { id, cols, rows }) => { const p = terminals.get(id); if (p) { try { p.resize(cols, rows); } catch { /* */ } recEvent(id, 'r', `${cols}x${rows}`); } });
ipcMain.on('pty:kill', (e, { id }) => {
  const p = terminals.get(id);
  if (p) {
    if (process.platform === 'win32' && p.pid) {
      try { execFile('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true }, () => {}); } catch { /* */ }
    }
    try { p.kill(); } catch { /* */ }
    terminals.delete(id);
    const reg = tabSessionRegistry.get(id);
    if (reg && reg.sid) openingBySid.delete(reg.sid);
    tabSessionRegistry.delete(id);
    refreshLidGuard();
    recStop(id);
  }
});

// ---------- Agent 控制接口：把跨终端感知/控制能力开成本机 HTTP（server.js 的 /api/agent/* 调这里）----------
// 让跑在翻箱终端里的 agent 指挥兄弟窗口：列表/读屏/输入/开窗/等待/关闭。安全模型与接口规范见 docs/12。
const BARE_SHELL_RE = /^-?(zsh|bash|sh|fish|login|pwsh(?:\.exe)?|powershell(?:\.exe)?|cmd(?:\.exe)?)$/i;
let agentReqSeq = 0;
const agentCreateWaiters = new Map(); // reqId -> resolve（渲染进程建 tab 的回执）

function agentTouch(id, action) { // 被 agent 控制的 tab 在界面上闪 ⚡：审计 + 围观
  if (win && !win.isDestroyed()) win.webContents.send('agent:touch', { id, action });
}
async function agentList() {
  const arr = [];
  for (const [id, p] of terminals) {
    const proc = baseProcName(p && p.process);
    const reg = tabSessionRegistry.get(id);
    const cwd = process.platform === 'win32'
      ? ((reg && (reg.liveCwd || reg.startCwd)) || '')
      : await termCwdByPid(p && p.pid);
    arr.push({
      id, cwd, name: cwd ? path.basename(cwd) : '', proc,
      busy: !!proc && !BARE_SHELL_RE.test(proc),
      tail: (termTails.get(id) || '').slice(-500),
    });
  }
  return { ok: true, terminals: arr };
}
function agentRead(id, lines) {
  if (!terminals.has(id)) return { ok: false, error: 'no such terminal' };
  const n = Math.max(1, Math.min(2000, lines || 200));
  return { ok: true, id, text: (termBufs.get(id) || '').split('\n').slice(-n).join('\n') };
}
function agentSend(id, text, opts = {}) {
  const p = terminals.get(id);
  if (!p) return { ok: false, error: 'no such terminal' };
  let t = String(text == null ? '' : text);
  if (opts.paste) t = '\x1b[200~' + t + '\x1b[201~'; // bracketed paste：多行文本整块进 TUI，不被逐行提交
  else t = t.replace(/\r\n|\n/g, '\r'); // 换行 → 回车才会真正提交
  if (opts.submit !== false && !/\r$/.test(t)) t += '\r';
  try { p.write(t); recEvent(id, 'i', t); agentTouch(id, 'send'); return { ok: true }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
}
function agentCreate(opts = {}) {
  return new Promise((resolve) => {
    if (!win || win.isDestroyed()) return resolve({ ok: false, error: 'no window' });
    const reqId = 'ac' + (++agentReqSeq);
    agentCreateWaiters.set(reqId, resolve);
    win.webContents.send('agent:term-create', { reqId, cwd: typeof opts.cwd === 'string' ? opts.cwd : '' });
    setTimeout(() => { if (agentCreateWaiters.delete(reqId)) resolve({ ok: false, error: 'renderer timeout' }); }, 10000);
  }).then(async (r) => {
    if (!r.ok) return r;
    agentTouch(r.id, 'create');
    if (!opts.autorun) return r;
    // 等 shell 就绪（有过输出且静默 ≥400ms）再敲命令，login shell 初始化慢也不怕
    const t0 = Date.now();
    await new Promise((done) => {
      const iv = setInterval(() => {
        const last = termLastOut.get(r.id);
        if ((last && Date.now() - last >= 400) || Date.now() - t0 > 8000) { clearInterval(iv); done(); }
      }, 100);
    });
    const s = agentSend(r.id, String(opts.autorun));
    return { ...r, autorun: s.ok };
  });
}
ipcMain.on('agent:term-created', (e, { reqId, ok, id, error } = {}) => {
  const resolve = agentCreateWaiters.get(reqId);
  if (!resolve) return;
  agentCreateWaiters.delete(reqId);
  resolve(ok && id ? { ok: true, id } : { ok: false, error: error || 'create failed' });
});
function agentWait(id, opts = {}) {
  return new Promise((resolve) => {
    if (!terminals.has(id)) return resolve({ ok: false, error: 'no such terminal' });
    let re = null;
    if (opts.until) {
      try { re = new RegExp(String(opts.until), 'm'); }
      catch { return resolve({ ok: false, error: 'bad regex' }); }
    }
    const idleMs = Math.max(500, Math.min(30000, Number(opts.idleMs) || 2000));
    const timeoutMs = Math.max(1000, Math.min(240000, Number(opts.timeoutMs) || 60000)); // 240s < node requestTimeout(300s)
    const quietMode = opts.idle === 'quiet'; // quiet：只看输出静默（TUI 回答完）；默认还要求前台回到裸 shell
    const started = Date.now();
    let acc = ''; // 只累计 wait 开始后的新输出，正则也只匹配这段
    let set = termWaiters.get(id);
    if (!set) termWaiters.set(id, set = new Set());
    const finish = (extra) => {
      clearInterval(iv); set.delete(onData);
      resolve({ elapsed: Date.now() - started, output: acc.slice(-8000), ...extra });
    };
    const onData = (s) => { acc = (acc + s).slice(-64000); if (re && re.test(acc)) finish({ ok: true, matched: true }); };
    set.add(onData);
    const iv = setInterval(() => {
      const p = terminals.get(id);
      if (!p) return finish({ ok: true, exited: true });
      if (Date.now() - started >= timeoutMs) return finish({ ok: false, timeout: true });
      if (re) return; // until 模式只认正则
      if (Date.now() - (termLastOut.get(id) || started) < idleMs) return;
      const proc = baseProcName(p.process);
      if (quietMode || !proc || BARE_SHELL_RE.test(proc)) finish({ ok: true, idle: true });
    }, 200);
  });
}
function agentKill(id) {
  const p = terminals.get(id);
  if (!p) return { ok: false, error: 'no such terminal' };
  try { p.kill(); agentTouch(id, 'kill'); return { ok: true }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
}
global.__fanboxAgent = { token: AGENT_TOKEN, list: agentList, read: agentRead, send: agentSend, create: agentCreate, wait: agentWait, kill: agentKill };

// ---------- 录制文件管理 IPC ----------
// 列表：读每个 .cast 的头行拿元信息 + 文件大小/时长（末事件时间），按新→旧。失败的文件跳过不报错。
ipcMain.handle('rec:list', () => {
  try {
    const dir = REC_DIR();
    if (!fs.existsSync(dir)) return { ok: true, items: [] };
    const live = new Set([...recorders.values()].map((r) => r.path));
    const items = [];
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.cast')) continue;
      const full = path.join(dir, name);
      try {
        const st = fs.statSync(full);
        if (!st.isFile()) continue;
        // 「打开但没干活」的空终端会留下几百字节的壳（提示符+括号粘贴开关），是噪音：
        // 非正在录且体量过小的直接不进列表，省得满屏空录像
        if (st.size < 700 && !live.has(full)) continue;
        const head = readFirstLine(full);
        const meta = head ? JSON.parse(head) : {};
        items.push({
          name, path: full, size: st.size, mtime: st.mtimeMs,
          width: meta.width || 80, height: meta.height || 24,
          cwd: (meta.fanbox && meta.fanbox.cwd) || '',
          startedAt: (meta.fanbox && meta.fanbox.startedAt) || (meta.timestamp ? meta.timestamp * 1000 : st.birthtimeMs),
          duration: readLastEventTime(full, st.size), // 原始时长（末事件时间），列表里给用户选片参考
          recording: live.has(full), // 还在录的会话
        });
      } catch { /* 损坏的文件跳过 */ }
    }
    items.sort((a, b) => b.startedAt - a.startedAt);
    return { ok: true, items };
  } catch (err) { return { ok: false, error: err.message, items: [] }; }
});
ipcMain.handle('rec:read', (e, { path: p }) => {
  try {
    if (!isInRecDir(p)) return { ok: false, error: '非录制目录' };
    return { ok: true, text: fs.readFileSync(p, 'utf8') };
  } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('rec:delete', (e, { path: p }) => {
  try {
    if (!isInRecDir(p)) return { ok: false, error: '非录制目录' };
    fs.rmSync(p, { force: true });
    return { ok: true };
  } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('rec:reveal', (e, { path: p }) => {
  try { shell.showItemInFolder(isInRecDir(p) ? p : REC_DIR()); return { ok: true }; }
  catch (err) { return { ok: false, error: err.message }; }
});
// 把导出好的视频/GIF 字节落进录制目录旁，返回真实路径供「在访达显示」
ipcMain.handle('rec:save-export', (e, { name, buf }) => {
  try {
    const dir = path.join(REC_DIR(), 'exports');
    fs.mkdirSync(dir, { recursive: true });
    const safe = String(name || 'export.webm').replace(/[/\\:]/g, '_');
    const dest = uniqueDest(path.join(dir, safe));
    fs.writeFileSync(dest, Buffer.from(buf));
    return { ok: true, path: dest };
  } catch (err) { return { ok: false, error: err.message }; }
});
// 导出：渲染层录出的永远是 WebM；要 MP4/GIF 就用本机 ffmpeg 转一道（检测不到 ffmpeg 优雅退回 WebM）。
function findFfmpeg() {
  for (const c of ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg']) { try { if (fs.existsSync(c)) return c; } catch { /* */ } }
  return null;
}
ipcMain.handle('rec:export', async (e, { name, buf, format }) => {
  const { execFile } = require('child_process');
  const crypto = require('crypto');
  try {
    const dir = path.join(REC_DIR(), 'exports');
    fs.mkdirSync(dir, { recursive: true });
    const base = String(name || 'export').replace(/[/\\:]/g, '_').replace(/\.[a-z0-9]+$/i, '').slice(0, 120);
    const tmp = path.join(dir, '.tmp-' + process.pid + '-' + crypto.randomBytes(3).toString('hex') + '.webm');
    fs.writeFileSync(tmp, Buffer.from(buf));
    const saveWebm = (reason) => { const d = uniqueDest(path.join(dir, base + '.webm')); fs.renameSync(tmp, d); return { ok: true, path: d, format: 'webm', fellBack: reason || null }; };
    if (format === 'webm') return saveWebm();
    const ff = findFfmpeg();
    if (!ff) return saveWebm('未检测到 ffmpeg，已存 WebM');
    const run = (args) => new Promise((res, rej) => execFile(ff, args, { timeout: 180000 }, (err, so, se) => (err ? rej(new Error((se || err.message || '').slice(0, 300))) : res())));
    try {
      if (format === 'mp4') {
        const dest = uniqueDest(path.join(dir, base + '.mp4'));
        // 偶数宽高（yuv420p 要求）+ faststart（边下边播）
        await run(['-y', '-i', tmp, '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', dest]);
        fs.rmSync(tmp, { force: true });
        return { ok: true, path: dest, format: 'mp4' };
      }
      if (format === 'gif') {
        const dest = uniqueDest(path.join(dir, base + '.gif'));
        const pal = tmp + '.png';
        // 两遍调色板，GIF 才不糊不抖；宽度封到 900，15fps，体积友好
        await run(['-y', '-i', tmp, '-vf', 'fps=15,scale=900:-1:flags=lanczos,palettegen=stats_mode=diff', pal]);
        await run(['-y', '-i', tmp, '-i', pal, '-lavfi', 'fps=15,scale=900:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=3', dest]);
        fs.rmSync(tmp, { force: true }); fs.rmSync(pal, { force: true });
        return { ok: true, path: dest, format: 'gif' };
      }
    } catch (convErr) { try { return saveWebm('转码失败（' + convErr.message + '），已存 WebM'); } catch { /* */ } }
    return saveWebm();
  } catch (err) { return { ok: false, error: err.message }; }
});
function isInRecDir(p) {
  try { const r = path.resolve(REC_DIR()); return p && path.resolve(p).startsWith(r + path.sep); }
  catch { return false; }
}
// 只读文件头一行（.cast 头），不把整个大文件读进内存
function readFirstLine(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(8192);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const s = buf.slice(0, n).toString('utf8');
    const nl = s.indexOf('\n');
    return nl >= 0 ? s.slice(0, nl) : s;
  } finally { fs.closeSync(fd); }
}
// 读文件尾，取最后一条事件的时间戳 = 原始时长（不把大文件整读进内存）
function readLastEventTime(file, size) {
  try {
    const len = Math.min(4096, size);
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, Math.max(0, size - len));
      const lines = buf.toString('utf8').split('\n').map((l) => l.trim()).filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i--) {
        try { const v = JSON.parse(lines[i]); if (Array.isArray(v) && typeof v[0] === 'number') return v[0]; } catch { /* 末行可能被截断，往前找 */ }
      }
    } finally { fs.closeSync(fd); }
  } catch { /* */ }
  return 0;
}

// lsof 在非 UTF-8 locale 下会把中文路径按字节转义成 \xe8 字面量（GUI 启动的 app 不继承 shell 的 locale，
// 正中这个坑：标签标题乱码、双击定位失效）。调 lsof 时显式给 UTF-8 locale，这里再留一层 \xNN 解码兜底
function decodeLsofPath(s) {
  if (!/\\x[0-9a-fA-F]{2}/.test(s)) return s;
  const bytes = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === 'x' && /^[0-9a-fA-F]{2}$/.test(s.slice(i + 2, i + 4))) {
      bytes.push(parseInt(s.slice(i + 2, i + 4), 16));
      i += 3;
    } else {
      for (const b of Buffer.from(s[i], 'utf8')) bytes.push(b);
    }
  }
  return Buffer.from(bytes).toString('utf8');
}
// 取某终端 shell 的真实当前目录（用 lsof 查 pty 子进程的 cwd）
function termCwdByPid(pid) {
  return new Promise((resolve) => {
    if (!pid) return resolve('');
    require('child_process').exec(`lsof -a -p ${pid} -d cwd -Fn`, { env: { ...process.env, LC_ALL: 'en_US.UTF-8' }, timeout: 3000 }, (err, stdout) => {
      if (err) return resolve('');
      const line = (stdout || '').split('\n').find((l) => l.startsWith('n'));
      resolve(line ? decodeLsofPath(line.slice(1)) : '');
    });
  });
}
// 取某终端 shell 的真实当前目录，实现「定位到终端目录」
ipcMain.handle('pty:cwd', async (e, { id }) => {
  const p = terminals.get(id);
  if (!p || !p.pid) return { ok: false };
  if (process.platform === 'win32') {
    const reg = tabSessionRegistry.get(id);
    const cwd = (reg && (reg.liveCwd || reg.startCwd)) || '';
    return cwd ? { ok: true, cwd } : { ok: false };
  }
  const cwd = await termCwdByPid(p.pid);
  return cwd ? { ok: true, cwd } : { ok: false };
});

// 取终端前台进程名（node-pty 维护）：判断当前是裸 shell 还是正跑着 claude/codex 等程序
ipcMain.handle('pty:proc', (e, { id }) => {
  const p = terminals.get(id);
  return p ? { ok: true, proc: p.process || '' } : { ok: false };
});

// ==== 二开: 终端皮肤垫图 —— 系统文件对话框选一张背景图，返回绝对路径 ====
ipcMain.handle('ui:pick-image', async () => {
  const r = await dialog.showOpenDialog(win && !win.isDestroyed() ? win : undefined, {
    title: '选择终端背景图',
    properties: ['openFile'],
    filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'heic'] }],
  });
  return r.canceled || !r.filePaths.length ? { ok: false } : { ok: true, path: r.filePaths[0] };
});

// ---------- 微信 ClawBot：不经 openclaw，直连腾讯 iLink 协议 + 本机 claude/codex 无头实例 ----------
// 编排见 electron/wechat/bridge.js（iLink 客户端 ilink.js + 本机 CLI 驱动 driver.js）。
// 参考的开源项目与署名见 docs/08-微信ClawBot-参考与署名.md。
const wechatBridge = require('./wechat/bridge');
let wechatInited = false;
function ensureWechat() {
  if (wechatInited) return;
  wechatInited = true;
  // 微信连/断 → 更新电源守卫（开了「离开不待机」时，连着才保持唤醒，断开自动恢复休眠）
  wechatBridge.onConnChange = (on) => { wechatConnected = !!on; refreshLidGuard(); };
  // 跨终端感知 + 控制：把本机其他 pty 终端的状态/写入能力交给微信 agent（手机上看电脑在跑啥、并能遥控）
  wechatBridge.termControl = {
    async list() {
      const arr = [];
      for (const [id, p] of terminals) {
        const proc = (p && p.process) || '';
        const cwd = await termCwdByPid(p && p.pid);
        const busy = !!proc && !/^-?(zsh|bash|sh|fish|login)$/i.test(proc); // 前台不是裸 shell = 正跑着东西
        arr.push({ id, cwd, name: cwd ? path.basename(cwd) : '', proc, busy, tail: termTails.get(id) || '' });
      }
      return arr;
    },
    send(id, text) {
      const p = terminals.get(id);
      if (!p) return { ok: false, error: 'no such terminal' };
      try { p.write(text); recEvent(id, 'i', text); return { ok: true }; }
      catch (e) { return { ok: false, error: String(e && e.message || e) }; }
    },
  };
  try { wechatBridge.init(win); } catch (e) { console.error('[wechat] init failed', e); }
  try { wechatConnected = wechatBridge.isConnected(); refreshLidGuard(); } catch { /* */ }
}
ipcMain.handle('wechat:env', async () => { ensureWechat(); return wechatBridge.env(); });
ipcMain.handle('wechat:setTarget', (e, { target } = {}) => { ensureWechat(); return wechatBridge.setTarget(target); });
ipcMain.handle('wechat:setCwd', (e, { dir } = {}) => { ensureWechat(); return wechatBridge.setCwd(dir); });
ipcMain.handle('wechat:setPersona', (e, { persona } = {}) => { ensureWechat(); return wechatBridge.setPersona(persona); });
ipcMain.handle('wechat:send', async (e, { text } = {}) => { ensureWechat(); return wechatBridge.sendDesktop(text); });
ipcMain.handle('wechat:conversation', (e, { id } = {}) => { ensureWechat(); return wechatBridge.conversation(id); });
ipcMain.handle('wechat:newConversation', async (e, { id } = {}) => { ensureWechat(); return wechatBridge.newConversation(id); });
ipcMain.handle('wechat:compact', async (e, { id } = {}) => { ensureWechat(); return wechatBridge.compact(id, false); });
ipcMain.handle('wechat:login', async () => { ensureWechat(); return wechatBridge.login(); });
ipcMain.handle('wechat:disconnect', async () => { ensureWechat(); return wechatBridge.disconnect(); });
ipcMain.handle('wechat:cancel', () => ({ ok: true }));
ipcMain.handle('wechat:check', async () => { ensureWechat(); return wechatBridge.check(); }); // 主动探活，返回 { state }

// 「微信遥控不断线」开关：开启时（首次需管理员密码装免密规则）+ 微信连着 → 禁休眠，息屏/合盖也能远程操控
ipcMain.handle('power:setWechat', async (e, { on } = {}) => {
  ensureWechat();
  if (process.platform !== 'darwin') return { ok: false, error: 'macOS only' };
  if (on) {
    const choice = dialog.showMessageBoxSync(win && !win.isDestroyed() ? win : undefined, {
      type: 'warning', buttons: [M('开启', 'Enable'), M('取消', 'Cancel')], defaultId: 0, cancelId: 1,
      message: M('离开电脑也能用微信遥控', 'Keep controllable via WeChat while away'),
      detail: M('开启后，只要微信 ClawBot 还连着，合盖 / 息屏也不休眠——你能一直用手机微信遥控本机的 Claude Code / Codex。\n\n注意：持续耗电发热，建议接电源。断开微信、或关掉这个开关，自动恢复正常休眠。\n\n首次开启需输入一次管理员密码（装一条仅限电源设置的免密规则）。',
        'While WeChat ClawBot stays connected, closing the lid / screen off won\'t sleep the Mac — you can keep remote-controlling Claude Code / Codex from your phone.\n\nNote: it keeps drawing power and heat; stay plugged in. Disconnecting WeChat or turning this off restores normal sleep.\n\nFirst time needs your admin password once (installs a power-only passwordless rule).'),
    });
    if (choice !== 0) return { ...powerPayload(), ok: false, error: 'cancelled' };
    const ruleOk = await ensurePmsetRule();
    if (!ruleOk) return { ...powerPayload(), ok: false, error: 'setup-cancelled' };
  }
  wechatStayAwake = !!on;
  writeConfig({ wechatStayAwake });
  try { wechatConnected = wechatBridge.isConnected(); } catch { /* */ }
  refreshLidGuard();
  return { ...powerPayload(), ok: true, on: wechatStayAwake };
});

// ---------- 文件监听（agent 改文件 → 自动刷新 + 跨项目变更收件箱）----------
// 多目录监听：浏览目录 + 每个终端会话所在的项目目录。一下午开多个项目跑 agent 时，
// 不在前台的项目也能感知变更。前端发来期望监听集，这里做增量 diff（关掉多余、补上新增）。
const watchers = new Map(); // dir -> FSWatcher
function startWatch(dir) {
  if (watchers.has(dir) || !dir || !fs.existsSync(dir)) return;
  try {
    // macOS(FSEvents)/Windows 原生递归；Linux 递归不可靠，降级为非递归监听当前目录
    const recursive = process.platform !== 'linux';
    const w = fs.watch(dir, { persistent: false, recursive }, (evt, filename) => {
      if (!win || win.isDestroyed()) return;
      const name = filename ? filename.toString() : null;
      // FSEvents 连「文件只是被读了一下」（atime/元数据更新）都报：agent cat/Read 个文件、
      // Spotlight 扫一遍都会触发。mtime/ctime 都不新鲜 = 内容根本没动过，丢弃；
      // stat 失败 = 刚被删，是真变更，照常转发
      if (name) {
        try {
          const st = fs.statSync(path.join(dir, name));
          const now = Date.now();
          if (now - st.mtimeMs > 3000 && now - st.ctimeMs > 3000) return;
        } catch { /* 已删除/无权限：当真变更转发 */ }
      }
      win.webContents.send('fs:changed', { dir, filename: name });
    });
    w.on('error', () => {
      try { w.close(); } catch { /* */ }
      if (watchers.get(dir) === w) watchers.delete(dir);
    });
    watchers.set(dir, w);
  } catch { /* 无权限等，跳过该目录 */ }
}
ipcMain.handle('fs:watch-set', (e, { dirs }) => {
  const want = new Set((dirs || []).filter(Boolean));
  for (const [dir, w] of watchers) { if (!want.has(dir)) { try { w.close(); } catch { /* */ } watchers.delete(dir); } }
  for (const dir of want) startWatch(dir);
  return { ok: true, count: watchers.size };
});
// 兼容旧单目录接口：等价于「只监听这一个目录」
ipcMain.handle('fs:watch', (e, { dir }) => {
  for (const [d, w] of watchers) { if (d !== dir) { try { w.close(); } catch { /* */ } watchers.delete(d); } }
  startWatch(dir);
  return { ok: true };
});
