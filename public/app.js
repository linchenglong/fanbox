/* FanBox 前端 */
'use strict';

const $ = (s) => document.querySelector(s);
const api = (p) => fetch(p).then((r) => r.json());
const apiPost = (p, body) => fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());

// ==== 二开: Markdown HTML 消毒（定向摘入上游 DOMPurify + 显式禁 style/link）====
// md 是 agent 和外部写进来的：<style> 会直接污染 FanBox 主窗口布局（如 body{display:flex} 挤扁界面），
// <img onerror>/<script> 会跑在握着 fanboxPty 的上下文里；DOMPurify 默认放行 <style>，必须显式禁掉。
const MD_PURIFY = { ADD_ATTR: ['target'], FORBID_TAGS: ['style', 'link'] };
// ==== 二开: Prompt 自定义 XML 标签 Markdown 预处理 ====
// 独占一行的 <role>/<system_confidentiality> 等非标准 HTML 标签在 CommonMark 下会触发 HTML Block，
// 导致后续正文/列表直到下一个空行全部停止 Markdown 解析，且反引号内标签被 DOMPurify 当未知标签吞空。
// 这里跳过代码块与行内反引号，把非标准 HTML 块标签转为带徽章标题的 .xml-block + 空行，让内部完整走 Markdown 渲染。
const STD_HTML_TAGS = new Set([
  'a','abbr','address','area','article','aside','audio','b','base','bdi','bdo','blockquote','body','br','button',
  'canvas','caption','cite','code','col','colgroup','data','datalist','dd','del','details','dfn','dialog','div','dl','dt',
  'em','embed','fieldset','figcaption','figure','footer','form','h1','h2','h3','h4','h5','h6','head','header','hgroup',
  'hr','html','i','iframe','img','input','ins','kbd','label','legend','li','link','main','map','mark','menu','meta',
  'meter','nav','noscript','object','ol','optgroup','option','output','p','param','picture','pre','progress','q','rp','rt',
  'ruby','s','samp','script','search','section','select','slot','small','source','span','strong','style','sub','summary',
  'sup','svg','table','tbody','td','template','textarea','tfoot','th','thead','time','title','tr','track','u','ul','var','video','wbr',
]);
const XML_OPEN_LINE_RE = /^\s*<([A-Za-z][A-Za-z0-9_-]*)(\s+(?:[^<>]|"[^"]*"|'[^']*')*)?\s*(\/)?>\s*$/;
const XML_CLOSE_LINE_RE = /^\s*<\/([A-Za-z][A-Za-z0-9_-]*)\s*>\s*$/;
const XML_INLINE_TAG_RE = /<(\/?)([A-Za-z][A-Za-z0-9_-]*)(\s+(?:[^<>]|"[^"]*"|'[^']*')*)?\s*(\/?)>/g;
function isCustomXmlTag(name) {
  return !!name && !STD_HTML_TAGS.has(name.toLowerCase());
}
function hasCustomXmlBlock(md) {
  const lines = String(md || '').split(/\r?\n/);
  let fence = null;
  for (const line of lines) {
    const fm = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fm) {
      if (!fence) fence = { ch: fm[1][0], len: fm[1].length };
      else if (fm[1][0] === fence.ch && fm[1].length >= fence.len && /^\s*$/.test(line.slice(fm[0].length))) fence = null;
      continue;
    }
    if (fence) continue;
    const om = XML_OPEN_LINE_RE.exec(line);
    if (om && isCustomXmlTag(om[1]) && !line.includes('://')) return true;
    const cm = XML_CLOSE_LINE_RE.exec(line);
    if (cm && isCustomXmlTag(cm[1])) return true;
  }
  return false;
}
function escapeInlineCustomXml(line) {
  if (!line.includes('<')) return line;
  let out = '', i = 0;
  const n = line.length;
  const flushPlain = (seg) => seg.replace(XML_INLINE_TAG_RE, (m, _sl, name) => {
    if (!isCustomXmlTag(name) || m.includes('://')) return m;
    return `<code class="xml-inline-tag">${escapeHtml(m)}</code>`;
  });
  let plainStart = 0;
  while (i < n) {
    if (line[i] === '`') {
      let j = i;
      while (j < n && line[j] === '`') j++;
      const ticks = line.slice(i, j);
      const end = line.indexOf(ticks, j);
      if (end !== -1) {
        if (i > plainStart) out += flushPlain(line.slice(plainStart, i));
        out += line.slice(i, end + ticks.length);
        i = end + ticks.length;
        plainStart = i;
        continue;
      }
      i = j;
      continue;
    }
    i++;
  }
  if (plainStart < n) out += flushPlain(line.slice(plainStart));
  return out;
}
function preprocessXmlMd(md) {
  const src = String(md || '');
  if (!src.includes('<')) return src;
  const lines = src.split(/\r?\n/);
  const openLines = new Map();
  const closeLines = new Set();
  const singleLines = new Map();
  const stack = [];
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fm = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fm) {
      if (!fence) fence = { ch: fm[1][0], len: fm[1].length };
      else if (fm[1][0] === fence.ch && fm[1].length >= fence.len && /^\s*$/.test(line.slice(fm[0].length))) fence = null;
      continue;
    }
    if (fence) continue;
    const om = XML_OPEN_LINE_RE.exec(line);
    if (om && isCustomXmlTag(om[1]) && !line.includes('://')) {
      const raw = line.trim();
      if (om[3] === '/') singleLines.set(i, raw);
      else stack.push({ idx: i, tag: om[1].toLowerCase(), raw });
      continue;
    }
    const cm = XML_CLOSE_LINE_RE.exec(line);
    if (cm && isCustomXmlTag(cm[1])) {
      const target = cm[1].toLowerCase();
      let matchPos = -1;
      for (let k = stack.length - 1; k >= 0; k--) {
        if (stack[k].tag === target) { matchPos = k; break; }
      }
      if (matchPos !== -1) {
        while (stack.length - 1 > matchPos) {
          const orphan = stack.pop();
          singleLines.set(orphan.idx, orphan.raw);
        }
        const open = stack.pop();
        openLines.set(open.idx, open.raw);
        closeLines.add(i);
      } else {
        singleLines.set(i, line.trim());
      }
    }
  }
  while (stack.length) {
    const orphan = stack.pop();
    singleLines.set(orphan.idx, orphan.raw);
  }
  const out = [];
  fence = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fm = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fm) {
      if (!fence) fence = { ch: fm[1][0], len: fm[1].length };
      else if (fm[1][0] === fence.ch && fm[1].length >= fence.len && /^\s*$/.test(line.slice(fm[0].length))) fence = null;
      out.push(line);
      continue;
    }
    if (fence) { out.push(line); continue; }
    if (openLines.has(i)) {
      out.push(`<div class="xml-block"><div class="xml-block-head">${escapeHtml(openLines.get(i))}</div>`, '');
    } else if (closeLines.has(i)) {
      out.push('', '</div>', '');
    } else if (singleLines.has(i)) {
      out.push(`<div class="xml-tag-line">${escapeHtml(singleLines.get(i))}</div>`, '');
    } else {
      out.push(escapeInlineCustomXml(line));
    }
  }
  return out.join('\n');
}
function mdHtml(md, opts) {
  const src = String(md || '');
  if (!window.marked || window.__noMarked || !window.DOMPurify) return escapeHtml(src);
  return window.DOMPurify.sanitize(window.marked.parse(preprocessXmlMd(src), opts), MD_PURIFY);
}

// ---------- SVG 图标系统（替代 emoji，统一矢量审美） ----------
const SVG = {
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>',
  text: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="14" y2="17"/>',
  code: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>',
  video: '<polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/>',
  audio: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  pdf: '<path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="9" y1="12" x2="15" y2="12"/>',
  data: '<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/><line x1="12" y1="3" x2="12" y2="21"/>',
  json: '<path d="M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5a2 2 0 0 0 2 2h1"/><path d="M16 3h1a2 2 0 0 1 2 2v5a2 2 0 0 1 2 2 2 2 0 0 1-2 2v5a2 2 0 0 1-2 2h-1"/>',
  archive: '<polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5"/><line x1="10" y1="12" x2="14" y2="12"/>',
  // UI 装饰图标（统一矢量，替代散落的 emoji）
  box: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.3 7 12 12 20.7 7"/><line x1="12" y1="22" x2="12" y2="12"/>',
  monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/>',
  star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  search: '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
  link: '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>',
  term: '<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>',
  clip: '<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  pen: '<path d="M12 19l7-7 3 3-7 7-3-3z"/><path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/><path d="M2 2l7.586 7.586"/><circle cx="11" cy="11" r="2"/>',
  edit3: '<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>',
  inbox: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  globe: '<circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',
  gitbranch: '<line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
  eye: '<path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"/><circle cx="12" cy="12" r="3"/>',
  maximize: '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>',
  dockcol: '<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="13" y1="3" x2="13" y2="21"/>', // ==== 二开: 预览浮层/并排切换图标 ====
  minimize: '<polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/>',
  undo: '<polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/>',
  redo: '<polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>',
  // 高辨识度文件类型图标
  md: '<rect x="2.5" y="5" width="19" height="14" rx="2"/><path d="M6 15.5V9l3 3 3-3v6.5"/><path d="M17 9v4.5"/><path d="M14.8 12.5L17 15l2.2-2.5"/>',
  html: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><polyline points="9.3 12.5 7.5 14.5 9.3 16.5"/><polyline points="14.7 12.5 16.5 14.5 14.7 16.5"/>',
  pdf: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M7.6 13.5h1.3a1.2 1.2 0 0 1 0 2.4H7.6zm0 0v4.2"/><path d="M12.4 13.5v4.2h1a1.5 1.5 0 0 0 1.5-1.5v-1.2a1.5 1.5 0 0 0-1.5-1.5z"/>',
};
// 按扩展名优先匹配的专属图标（比按 kind 更精准、辨识度更高）
const ICON_BY_EXT = { md: 'md', markdown: 'md', html: 'html', htm: 'html', pdf: 'pdf' };
// UI 图标快捷函数（默认 currentColor，随主题文字色自适应）
function ic(name, color, size) { return svgWrap(SVG[name], color || 'currentColor', size || 16, false); }
// ext → 类别 + 颜色
const EXT_KIND = {
  js: ['code', '#e8c95b'], mjs: ['code', '#e8c95b'], cjs: ['code', '#e8c95b'], jsx: ['code', '#5bc9e8'],
  ts: ['code', '#5b9ae8'], tsx: ['code', '#5b9ae8'], py: ['code', '#5b90c9'], go: ['code', '#5bc9d6'],
  rs: ['code', '#d68a5b'], swift: ['code', '#e8825b'], java: ['code', '#d68a5b'], rb: ['code', '#e85b5b'],
  c: ['code', '#7b9ae8'], cpp: ['code', '#7b9ae8'], h: ['code', '#7b9ae8'], php: ['code', '#9a7be8'],
  vue: ['code', '#5bd6a0'], sh: ['code', '#9aa3b2'], bash: ['code', '#9aa3b2'], lua: ['code', '#5b9ae8'],
  html: ['code', '#e87b5b'], htm: ['code', '#e87b5b'], css: ['code', '#5b9ae8'], scss: ['code', '#e85b9a'],
  json: ['json', '#e8c95b'], json5: ['json', '#e8c95b'], yml: ['json', '#d65b9a'], yaml: ['json', '#d65b9a'],
  toml: ['json', '#9a7be8'], ini: ['json', '#9aa3b2'], env: ['json', '#e8c95b'], xml: ['code', '#9aa3b2'],
  md: ['text', '#7bc9e8'], markdown: ['text', '#7bc9e8'], txt: ['text', '#9aa3b2'], log: ['text', '#9aa3b2'],
  csv: ['data', '#5bd6a0'], tsv: ['data', '#5bd6a0'], sql: ['data', '#e8a85b'],
  zip: ['archive', '#e8c95b'], rar: ['archive', '#e8c95b'], '7z': ['archive', '#e8c95b'],
  gz: ['archive', '#e8c95b'], tar: ['archive', '#e8c95b'],
};
const KIND_COLOR = { dir: '#6d8bff', image: '#5bd6a0', video: '#9a7be8', audio: '#e85b9a', pdf: '#e85b5b', text: '#9aa3b2', other: '#7a8294' };
// 缩略图加载失败时的回退图标
window.__svgVideo = svgWrap(SVG.video, KIND_COLOR.video, 34);
window.__svgImg = svgWrap(SVG.image, KIND_COLOR.image, 34);

// 图标配色随皮肤变化
function iconColorFor(e) {
  const ex = (e.name.split('.').pop() || '').toLowerCase();
  const t = state.theme;
  if (t === 'warm') {
    if (e.isDir) return '#c0714f';
    if (['md', 'markdown', 'txt', 'pdf'].includes(ex)) return '#a0895c';
    if (['csv', 'tsv', 'sql'].includes(ex)) return '#8a7a48';
    return '#9b8b6e';
  }
  if (t === 'editorial') {
    if (e.isDir) return '#0a0a0a';
    if (['html', 'htm'].includes(ex)) return '#ff433d';
    if (['md', 'markdown'].includes(ex)) return '#0000ee';
    if (e.kind === 'data' || ['csv', 'tsv'].includes(ex)) return '#00a33e';
    return '#0a0a0a';
  }
  // terminal：暖色多彩，文件夹用中性灰绿不抢 volt
  if (e.isDir) return '#9aa08a';
  if (EXT_KIND[ex]) return EXT_KIND[ex][1];
  return KIND_COLOR[e.kind] || KIND_COLOR.other;
}
function iconSvg(e, size = 22) {
  const rich = richIcon(e, size); // 强色实体字形优先
  if (rich) return rich;
  const color = iconColorFor(e);
  if (e.isDir) return svgWrap(SVG.folder, color, size, true);
  const ex = (e.name.split('.').pop() || '').toLowerCase();
  let shape = SVG[e.kind] || SVG.file;
  if (EXT_KIND[ex]) shape = SVG[EXT_KIND[ex][0]];
  if (ICON_BY_EXT[ex]) shape = SVG[ICON_BY_EXT[ex]]; // 专属图标优先（md/html/pdf）
  return svgWrap(shape, color, size);
}
function svgWrap(inner, color, size, fill) {
  const isCur = color === 'currentColor';
  const fillVal = fill ? (isCur ? 'currentColor' : color + '22') : 'none';
  const fillOp = (fill && isCur) ? ' fill-opacity="0.15"' : '';
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${fillVal}"${fillOp} stroke="${color}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
}

// ---------- 强色实体文件图标（10x 识别度）----------
// 文档族：实色页面 + 折角 + 白色短标签；代码族：品牌色圆角徽章 + 字母；媒体/压缩各有专属形。
// 颜色烧死在图标里，跨三套皮肤都醒目——一眼认出「这是个 PDF / JS / 压缩包」。
function gWrap(size, inner) { return `<svg class="rich-glyph" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none">${inner}</svg>`; }
function gDoc(color, fold) {
  return `<path d="M5 3.6A1.6 1.6 0 0 1 6.6 2H14l5 5v11.4A1.6 1.6 0 0 1 17.4 20H6.6A1.6 1.6 0 0 1 5 18.4z" fill="${color}"/>`
    + `<path d="M14 2l5 5h-3.4A1.6 1.6 0 0 1 14 5.4z" fill="${fold}"/>`;
}
function gLabel(t, fs) { return `<text x="11.6" y="16.6" text-anchor="middle" font-family="-apple-system,'Helvetica Neue',Arial,sans-serif" font-weight="800" font-size="${fs}" letter-spacing="0.1" fill="#fff">${t}</text>`; }
function gBadge(color) { return `<rect x="3" y="3" width="18" height="18" rx="5" fill="${color}"/>`; }
function gInit(t, fs, color) { return `<text x="12" y="15.7" text-anchor="middle" font-family="-apple-system,'Helvetica Neue',Arial,sans-serif" font-weight="800" font-size="${fs}" fill="${color}">${t}</text>`; }
// 文档族：[标签, 字号, 主体色, 折角色]
const DOC_TYPES = {
  pdf: ['PDF', 5, '#E64A3B', '#C23E31'],
  md: ['MD', 7, '#3B82F6', '#2E68C8'], markdown: ['MD', 7, '#3B82F6', '#2E68C8'],
  html: ['&lt;&gt;', 7, '#E8662A', '#C4541F'], htm: ['&lt;&gt;', 7, '#E8662A', '#C4541F'],
  css: ['CSS', 5, '#2D6FD6', '#2459AC'], scss: ['SCSS', 4, '#CF649A', '#A94E7C'], less: ['LESS', 4, '#2D5B8A', '#244A70'],
  json: ['{ }', 7, '#A6824C', '#856A3E'], json5: ['{ }', 7, '#A6824C', '#856A3E'],
  yml: ['YML', 5, '#9C5BD6', '#7E49AC'], yaml: ['YAML', 4.2, '#9C5BD6', '#7E49AC'], toml: ['TOML', 4.2, '#9C5BD6', '#7E49AC'],
  xml: ['XML', 5, '#5E8A3E', '#4A6E31'], svg: ['SVG', 5, '#E8923A', '#C4761F'],
  csv: ['CSV', 5, '#1FAE5A', '#188F4A'], tsv: ['TSV', 5, '#1FAE5A', '#188F4A'],
  sql: ['SQL', 5, '#C77D2E', '#A4661F'],
  doc: ['DOC', 5, '#2B579A', '#21457A'], docx: ['DOC', 5, '#2B579A', '#21457A'],
  xls: ['XLS', 5, '#1D6F42', '#155632'], xlsx: ['XLS', 5, '#1D6F42', '#155632'],
  ppt: ['PPT', 5, '#C43E1C', '#9E3216'], pptx: ['PPT', 5, '#C43E1C', '#9E3216'],
  log: ['LOG', 5, '#7A8290', '#626977'], txt: ['TXT', 5, '#7A8290', '#626977'],
};
// 代码族：[字母, 字号, 徽章色, 字色]
const CODE_BADGES = {
  js: ['JS', 8, '#F0DB4F', '#1A1A1A'], mjs: ['JS', 8, '#F0DB4F', '#1A1A1A'], cjs: ['JS', 8, '#F0DB4F', '#1A1A1A'],
  jsx: ['JSX', 6, '#61DAFB', '#1A1A1A'],
  ts: ['TS', 8, '#3178C6', '#fff'], tsx: ['TSX', 6, '#3178C6', '#fff'],
  py: ['PY', 8, '#3776AB', '#FFE05B'],
  go: ['GO', 7.5, '#00ACD7', '#fff'], rs: ['RS', 8, '#CE7B43', '#fff'],
  java: ['JV', 8, '#E7700E', '#fff'], kt: ['KT', 8, '#A97BFF', '#fff'],
  rb: ['RB', 8, '#CC342D', '#fff'], php: ['PHP', 6, '#7A86B8', '#fff'],
  c: ['C', 9, '#5C6BC0', '#fff'], h: ['H', 9, '#5C6BC0', '#fff'], cpp: ['C++', 6, '#5C6BC0', '#fff'], cc: ['C++', 6, '#5C6BC0', '#fff'],
  vue: ['Vue', 6, '#41B883', '#fff'], swift: ['SW', 8, '#F05138', '#fff'], dart: ['DT', 8, '#0A9EDC', '#fff'],
  sh: ['&gt;_', 8, '#33373D', '#3FD46A'], bash: ['&gt;_', 8, '#33373D', '#3FD46A'], zsh: ['&gt;_', 8, '#33373D', '#3FD46A'],
};
const ARCHIVE_EXT = new Set(['zip', 'rar', '7z', 'gz', 'tar', 'tgz', 'bz2', 'xz']);
// 终端裸文件名识别的扩展名白名单：没有它 e.g/node.js/v1.2 这类词全是误报下划线
// 首尾边界都含全角胶水标点：「生成了 a.png、b.png」顿号列举的两个名字才都识别得到
const TERM_LINK_RE_BARE = /(?<=^|[\s'"`(\[（【>：:=；，。、？！])[\p{L}\p{N}_@][\p{L}\p{N}_.\-@/\\]*\.(?:md|markdown|txt|pdf|png|jpe?g|gif|webp|svg|avif|heic|icns|ico|mp4|mov|webm|mkv|mp3|wav|m4a|flac|json|jsonl|js|mjs|cjs|ts|tsx|jsx|css|scss|sass|less|html?|xml|ya?ml|toml|ini|conf|lock|log|sh|zsh|bash|ps1|bat|cmd|py|rb|go|rs|java|kt|swift|c|h|cpp|hpp|cs|php|sql|csv|tsv|xlsx?|docx?|pptx?|key|numbers|pages|zip|tar|gz|tgz|dmg|app|plist|epub|srt|vtt|command)(?=$|[.\s'"`)\],:;。，）】、？！；：])/gu;
// 文件夹：干净扁平的单色实心文件夹（强色 + 简洁几何，不做作）
function gFolder(size, color) {
  return `<svg class="rich-glyph" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none">`
    + `<path d="M3.6 5.5h4.4a1.2 1.2 0 0 1 .85.35l1.3 1.3a1.2 1.2 0 0 0 .85.35H20a1.6 1.6 0 0 1 1.6 1.6v8.45A1.6 1.6 0 0 1 20 19.1H4A1.6 1.6 0 0 1 2.4 17.5V6.7A1.2 1.2 0 0 1 3.6 5.5z" fill="${color}"/>`
    + `</svg>`;
}
function richIcon(e, size) {
  if (e.isDir) return gFolder(size, iconColorFor(e));
  const ex = (e.name.split('.').pop() || '').toLowerCase();
  if (DOC_TYPES[ex]) { const [l, fs, c, f] = DOC_TYPES[ex]; return gWrap(size, gDoc(c, f) + gLabel(l, fs)); }
  if (CODE_BADGES[ex]) { const [l, fs, c, t] = CODE_BADGES[ex]; return gWrap(size, gBadge(c) + gInit(l, fs, t)); }
  if (ARCHIVE_EXT.has(ex)) {
    return gWrap(size, `<rect x="4" y="3.5" width="16" height="17" rx="2.2" fill="#E0A23B"/><rect x="4" y="3.5" width="16" height="17" rx="2.2" fill="#000" opacity="0.06"/>`
      + `<rect x="10.6" y="3.5" width="2.8" height="17" fill="#C8862A"/>`
      + `<rect x="10.6" y="8" width="2.8" height="3" rx="0.5" fill="#fff8e6"/><rect x="11.4" y="11" width="1.2" height="3.4" rx="0.6" fill="#fff8e6"/>`);
  }
  if (e.kind === 'audio') {
    return gWrap(size, gBadge('#E0457B') + `<g stroke="#fff" stroke-width="1.5" stroke-linecap="round"><line x1="8" y1="10" x2="8" y2="14"/><line x1="10.7" y1="8" x2="10.7" y2="16"/><line x1="13.3" y1="9.5" x2="13.3" y2="14.5"/><line x1="16" y1="7.5" x2="16" y2="16.5"/></g>`);
  }
  if (e.kind === 'video') {
    return gWrap(size, gBadge('#7C5CE0') + `<path d="M10 8.5l5 3.5-5 3.5z" fill="#fff"/>`);
  }
  if (e.kind === 'image') {
    return gWrap(size, gBadge('#2BB6A3') + `<circle cx="9" cy="9.5" r="1.6" fill="#fff"/><path d="M5 16l3.5-3.5 2.5 2.5L14.5 11 19 16z" fill="#fff"/>`);
  }
  return null; // 未知类型回退到细线通用图标
}
// 缩略图加载失败时的回退（覆盖前面用细线图标的版本，改用强色实体字形）
window.__svgImg = richIcon({ name: '_.jpg', kind: 'image' }, 40);
window.__svgVideo = richIcon({ name: '_.mp4', kind: 'video' }, 40);

const state = {
  cwd: null, home: null, platform: 'darwin', sep: '/',
  theme: localStorage.getItem('fb_theme') || 'warm',
  entries: [], project: null, history: [],
  view: localStorage.getItem('fb_view') || 'grid',
  gridSize: localStorage.getItem('fb_gridsize') || 'sm',
  sort: localStorage.getItem('fb_sort') || 'name',
  showHidden: localStorage.getItem('fb_hidden') === '1',
  filter: '', selected: null, cursor: -1, cols: 1, visible: [],
  favorites: [], recentOpened: [], recentMode: false, skillsMode: false,
  previewW: Number(localStorage.getItem('fb_preview_w')) || 0, // 0 = 用户还没拖过，走 1:2 比例默认
  previewH: Number(localStorage.getItem('fb_preview_h')) || 0,
  sidebarCollapsed: localStorage.getItem('fb_sidebar_collapsed') === '1',
  sidebarW: Math.min(420, Math.max(190, Number(localStorage.getItem('fb_sidebar_w')) || 248)),
  muted: localStorage.getItem('fb_muted') === '1', // WOW4 提示音静音开关
  changeLog: [], // 本会话 agent 改过的文件（跨所有监听目录，按文件去重、最新置顶），供「变更」面板回看
  changeTimeline: [], // 每一次写入事件（不去重，带时间戳），供「会话回放」拖时间轴重现
};

// ---------- 工具 ----------
function fmtSize(n) {
  if (!n) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v < 10 && i > 0 ? v.toFixed(1) : Math.round(v)} ${u[i]}`;
}
// 秒 → 人话时长（录像列表用）：93→「1分33秒」、5400→「1小时30分」、20→「20秒」
function fmtDur(sec) {
  sec = Math.round(sec || 0);
  if (sec < 60) return sec + '秒';
  const m = Math.floor(sec / 60), s = sec % 60;
  if (m < 60) return s ? `${m}分${s}秒` : `${m}分`;
  const h = Math.floor(m / 60), mm = m % 60;
  return mm ? `${h}小时${mm}分` : `${h}小时`;
}
function fmtTime(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const diff = Date.now() - ms;
  if (diff < 60000) return '刚刚';
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`;
  if (diff < 604800000) return `${Math.floor(diff / 86400000)} 天前`;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
// ==== 二开: win-agy —— 平台判断与统一三套路径编解码（盘符根/UNC/POSIX 全兼容）====
function isWinPlatform() {
  return state.platform === 'win32' || (window.fanboxEnv && window.fanboxEnv.platform === 'win32');
}
function isAgyOnly() {
  if (typeof state.agyOnly === 'boolean') return state.agyOnly;
  if (window.fanboxEnv && typeof window.fanboxEnv.agyOnly === 'boolean') return window.fanboxEnv.agyOnly;
  return isWinPlatform();
}
function isAbsPath(p) {
  if (!p || typeof p !== 'string') return false;
  return p.startsWith('/') || p.startsWith('~') || /^[A-Za-z]:[\\/]/.test(p) || /^\\\\[^\\]+\\[^\\]+/.test(p);
}
function toFsUrlPath(abs) {
  let s = String(abs || '').trim();
  if (!s) return '/fs/';
  if (s.startsWith('\\\\')) {
    const parts = s.slice(2).split(/[\\/]+/).filter(Boolean).map(encodeURIComponent);
    return '/fs/__unc__/' + parts.join('/');
  }
  if (/^\/[A-Za-z]:[\\/]/.test(s)) s = s.slice(1);
  if (/^[A-Za-z]:/.test(s)) {
    const drive = s.slice(0, 2).toUpperCase();
    const rest = s.slice(2).replace(/\\/g, '/').split('/').filter(Boolean).map(encodeURIComponent);
    return '/fs/' + drive + (rest.length ? '/' + rest.join('/') : '/');
  }
  const segs = s.replace(/\\/g, '/').split('/').filter(Boolean).map(encodeURIComponent);
  return '/fs/' + segs.join('/');
}
function dirOf(p) {
  const s = String(p || '');
  if (!s) return s;
  if (/^[A-Za-z]:[\\/]/.test(s) || s.startsWith('\\\\')) {
    const norm = s.replace(/\//g, '\\');
    const uncRoot = norm.match(/^(\\\\[^\\]+\\[^\\]+)\\*$/);
    if (uncRoot) return uncRoot[1] + '\\';
    if (/^[A-Za-z]:\\*$/.test(norm)) return norm.slice(0, 2) + '\\';
    const trimmed = norm.replace(/\\+$/, '');
    const i = trimmed.lastIndexOf('\\');
    if (i <= 2 && /^[A-Za-z]:/.test(trimmed)) return trimmed.slice(0, 2) + '\\';
    const uncParent = trimmed.slice(0, i);
    if (/^\\\\[^\\]+\\[^\\]+$/.test(uncParent)) return uncParent + '\\';
    return i > 0 ? uncParent : trimmed;
  }
  const trimmed = s === '/' ? '/' : s.replace(/\/+$/, '');
  const i = trimmed.lastIndexOf('/');
  return i > 0 ? trimmed.slice(0, i) : (i === 0 ? '/' : trimmed);
}
function baseOf(p) {
  const s = String(p || '');
  if (!s) return '';
  const parts = s.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || s;
}
function tilde(p) {
  if (!state.home || !p) return p;
  if (isWinPlatform()) {
    return p.toLowerCase().startsWith(state.home.toLowerCase()) ? '~' + p.slice(state.home.length) : p;
  }
  return p.startsWith(state.home) ? '~' + p.slice(state.home.length) : p;
}
// ==== /二开: win-agy ====
function isFav(path) { return state.favorites.some((f) => f.path === path); }
function toast(msg, isErr) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (isErr ? ' err' : '');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), 2200);
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- 未保存守卫 ----------
// 文本/图片编辑期间，离开当前编辑器（点别的文件、跳目录、关预览）都要先确认，
// 否则会静默丢掉改动。dirtyCheck 在进入编辑器时挂上，保存/确认离开后清空。
let dirtyCheck = null; // () => boolean，true=有未保存改动；null=当前没有编辑器
let autosaveFlush = null; // 自动保存编辑器挂上：离开前把未落盘的改动写掉，不弹「放弃？」
let edStatusTimer = null; // 代码编辑器「xx 之前已保存」每秒刷新的定时器；编辑器关掉时自清
// 当前打开的 md 编辑器，供「外部文件变更」时重载用。{ path, isDirty(), reload() }；离开时清空。
let currentEditor = null;
async function guardDirty() {
  if (autosaveFlush) {
    const f = autosaveFlush;
    autosaveFlush = null; dirtyCheck = null; currentEditor = null;
    await f();
    return true;
  }
  if (dirtyCheck && dirtyCheck()) {
    const ok = await confirmDialog('当前编辑有未保存的改动，放弃并离开？');
    if (!ok) return false;
  }
  dirtyCheck = null;
  return true;
}
const isMdName = (n) => /\.(md|markdown)$/i.test(String(n || ''));

// ---------- 导航 ----------
async function navigate(p, pushHistory = true) {
  if (!await guardDirty()) return;
  if (pushHistory && !follow.navving) restoreFileAreaIfHidden(); // 用户主动导航时，终端铺满/全铺就退出，让文件区回来
  p = stripWinExtPrefix(p);
  try {
    const data = await api('/api/list?path=' + encodeURIComponent(p));
    if (data.error) { toast('无法打开：' + data.error, true); return; }
    if (pushHistory && state.cwd) state.history.push(state.cwd);
    state.cwd = stripWinExtPrefix(data.path);
    try { window.fanboxWechat && window.fanboxWechat.setCwd(state.cwd); } catch { /* 微信 ClawBot 的 agent 工作目录跟随当前项目 */ }
    state.entries = data.entries;
    state.project = data.project;
    state.breadcrumb = data.breadcrumb;
    state.parent = data.parent;
    state.recentMode = false;
    state.skillsMode = false;
    state.cursor = -1;
    localStorage.setItem('fb_last_cwd', state.cwd); // 下次启动回到这里
    render();
    renderRootsActive();
    // 联动：监听此目录 + 各终端项目目录的文件变化（agent 改文件→自动刷新）
    updateWatches();
    // 手动跳目录 = 接管浏览，文件跟随让位（跟随自己发起的导航除外）
    if (follow.on && !follow.navving) setFileFollow(false, '手动接管，文件跟随已停');
  } catch (e) { toast('打开失败', true); }
}
// 汇总当前要监听的目录：浏览目录 + 每个终端会话的项目目录，发给主进程做增量监听
function updateWatches() {
  if (!window.fanboxFs) return;
  const dirs = new Set();
  if (state.cwd) dirs.add(state.cwd);
  if (typeof term !== 'undefined') term.sessions.forEach((s) => { if (s.startDir) dirs.add(s.startDir); });
  if (window.fanboxFs.watchSet) window.fanboxFs.watchSet([...dirs]);
  else window.fanboxFs.watch(state.cwd); // 旧版主进程兜底
}
// shell 单引号转义（PowerShell 用 ''，POSIX 用 '\''）
function shQuote(s) {
  const str = String(s);
  if (isWinPlatform()) return `'${str.replace(/'/g, "''")}'`;
  return `'${str.replace(/'/g, `'\\''`)}'`;
}
function goBack() { if (state.history.length) navigate(state.history.pop(), false); }
function goUp() { if (state.parent && state.parent !== state.cwd) navigate(state.parent); }

// ---------- 渲染 ----------
function render() {
  renderBreadcrumb();
  renderFiles();
}
function renderBreadcrumb() {
  const bc = $('#breadcrumb');
  bc.innerHTML = '';
  if (state.skillsMode) { bc.innerHTML = `<span class="crumb last">Skills 透视</span>`; return; }
  if (state.recentMode) { bc.innerHTML = `<span class="crumb last">${ic('clock', 'currentColor', 15)} 最近修改的文件</span>`; return; }
  (state.breadcrumb || []).forEach((c, i, arr) => {
    if (i > 0) { const s = document.createElement('span'); s.className = 'sep'; s.textContent = '›'; bc.appendChild(s); }
    const el = document.createElement('span');
    el.className = 'crumb' + (i === arr.length - 1 ? ' last' : '');
    if (c.name === '/') el.innerHTML = ic('monitor', 'currentColor', 15);
    else el.textContent = stripWinExtPrefix(c.name);
    el.onclick = () => navigate(stripWinExtPrefix(c.path));
    bc.appendChild(el);
  });
  // 项目配对色点：当前浏览目录落在某个终端的项目里 → 末级面包屑挂同款色，和终端标签图标呼应
  if (typeof term !== 'undefined' && term.sessions.length) {
    const ts = term.sessions
      // 排掉 / 和家目录这类浅根：它们 startsWith 任何路径都成立，色点会常亮、配对语义失效
      .filter((s) => s.cwd && s.cwd !== '/' && s.cwd !== state.home && (state.cwd === s.cwd || (state.cwd || '').startsWith(s.cwd.replace(/\/$/, '') + '/')))
      .sort((a, b) => b.cwd.length - a.cwd.length)[0];
    if (ts) {
      const d = document.createElement('span');
      d.className = 'crumb-proj';
      d.style.background = `hsl(${term.hueOf(ts.cwd)} 62% 48%)`;
      d.title = '终端「' + (ts.title || '') + '」正在这个项目里干活';
      bc.appendChild(d);
    }
  }
  if (state.project) {
    const b = document.createElement('span');
    b.className = 'proj-badge';
    b.textContent = state.project.toUpperCase() + ' 项目';
    bc.appendChild(b);
  }
  // 滚到末尾，确保被挤压时也能看到当前所在目录（而非根目录）
  requestAnimationFrame(() => { bc.scrollLeft = bc.scrollWidth; });
}
function visibleEntries() {
  let list = state.entries.slice();
  if (!state.showHidden) list = list.filter((e) => !e.hidden);
  const dirFirst = (a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : 0);
  // 最近修改视图：以时间为本义，默认按 mtime 倒序（用户可显式切到大小/名称）
  if (state.recentMode && state.sort === 'name') list.sort((a, b) => b.mtime - a.mtime);
  else if (state.sort === 'mtime') list.sort((a, b) => dirFirst(a, b) || b.mtime - a.mtime);
  else if (state.sort === 'size') list.sort((a, b) => dirFirst(a, b) || b.size - a.size);
  else list.sort((a, b) => dirFirst(a, b) || a.name.localeCompare(b.name, 'zh', { numeric: true }));
  return list;
}
// 底部状态条：当前文件夹的基础信息小字常驻，「占用透视」入口也安在这
function renderStatusbar() {
  const sb = $('#statusbar'); if (!sb) return;
  if (state.skillsMode || state.recentMode || !state.cwd) { sb.classList.add('hidden'); return; }
  sb.classList.remove('hidden');
  sb.innerHTML = `<span class="sb-links"><a id="sb-mem" title="这个文件夹里 AI 干过什么：历史会话、改过的文件、一键续上">项目记忆</a><a id="sb-snap" title="agent 每轮开工前的自动存档，可一键回到任意一轮之前">回合存档</a><a id="sb-du" title="算上子目录的真实磁盘占用">占用透视</a></span>`;
  $('#sb-du').onclick = () => diskPanel(state.cwd);
  $('#sb-mem').onclick = () => memoryPanel(state.cwd);
  $('#sb-snap').onclick = () => snapshotPanel(state.cwd);
}
function renderFiles() {
  if (state.skillsMode) return; // skills 视图自管 #file-area，文件渲染不要清掉它
  const area = $('#file-area');
  const list = visibleEntries();
  state.visible = list;
  renderStatusbar();
  if (!list.length) {
    const emptyMsg = state.recentMode ? '没找到最近修改的文件' : '这个文件夹是空的';
    const emptyIc = state.recentMode ? 'clock' : 'inbox';
    area.innerHTML = `<div class="empty-state"><div class="big">${ic(emptyIc, 'currentColor', 48)}</div>${emptyMsg}</div>`;
    return;
  }
  // 最近修改是跨目录平铺列表，强制列表视图并显示来源目录
  if (state.recentMode || state.view === 'list') {
    const wrap = document.createElement('div');
    wrap.className = 'list';
    const head = document.createElement('div');
    head.className = 'row list-head';
    head.innerHTML = `<div></div><div>名称</div><div>修改时间</div><div>大小</div><div></div>`;
    wrap.appendChild(head);
    list.forEach((e, i) => wrap.appendChild(listRow(e, i)));
    area.innerHTML = '';
    area.appendChild(wrap);
    if (state.recentMode && state.recentTruncated) area.insertAdjacentHTML('beforeend', truncNote());
    state.cols = 1;
    highlightCursor();
    return;
  }
  // 至此只剩网格视图（列表/最近已在上面提前返回）
  const grid = document.createElement('div');
  grid.className = 'grid size-' + state.gridSize;
  list.forEach((e, i) => grid.appendChild(gridItem(e, i)));
  area.innerHTML = '';
  area.appendChild(grid);
  measureCols();
  highlightCursor();
}
function measureCols() {
  const items = $('#file-area').querySelectorAll('.item');
  if (!items.length) { state.cols = 1; return; }
  const top0 = items[0].offsetTop;
  let c = 0;
  for (const it of items) { if (it.offsetTop === top0) c++; else break; }
  state.cols = Math.max(1, c);
}
function favBtn(e) {
  const on = isFav(e.path);
  return `<span class="fav-btn ${on ? 'on' : ''}" title="收藏">${svgWrap(SVG.star, 'currentColor', 15, on)}</span>`;
}
// 本机图片的「显示用 URL」：唯一的出口，谁要在屏幕上画一张本地图都从这里拿。
// 存储层（markdown 里的路径、state.entries[].path）永远是干净的绝对路径，只有渲染的
// 这一刻才映射成 URL。这条边界一破，编辑器就会为了显示一个 600px 的框去解码 4032px 的
// 原图（一张手机照片 = 48MB 位图），十张就能把渲染进程拖死。
// mtime 给了就带上版本号，服务端按「内容不会再变」发长缓存；给不了（md 里引用的图，
// 拿不到条目元数据）就不带，服务端改发协商缓存——改过的图下一眼就是新的，别让 7 天
// 强缓存把刚打完马赛克的图锁成旧的
function thumbUrl(abs, w, mtime) {
  return `/api/thumb?path=${encodeURIComponent(abs)}&w=${Math.round(w)}${mtime ? `&v=${mtime}` : ''}`;
}
// 能安全走缩略图的扩展名。gif 不能——服务端 sips 会把它转成 png，动图当场变成第一帧；
// svg 也不进——本来就是矢量、体积小，光栅化只会更糊更大
const DISPLAY_THUMB_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'bmp', 'tiff', 'tif', 'heic', 'heif', 'avif']);
function canThumb(p) {
  const b = baseOf(String(p || ''));
  return b.includes('.') && DISPLAY_THUMB_EXT.has((b.split('.').pop() || '').toLowerCase());
}
// 文档类图片的显示宽度：按预览区实宽 × 像素密度取图，跟着分栏拖动走。1600 是服务端上限
function displayImgWidth() {
  const host = $('#preview-body');
  const css = (host && host.clientWidth) || 900;
  return Math.min(1600, Math.max(480, Math.round(css * (window.devicePixelRatio || 1))));
}
function thumbHtml(e) {
  // 关键性能修复：用缩略图端点（sips/qlmanage 缓存小图），不再把原图/原视频整文件拉进来解码
  if (e.kind === 'image' || e.kind === 'video') {
    const w = state.gridSize === 'lg' ? 320 : (state.gridSize === 'sm' ? 160 : 240);
    const fb = e.kind === 'video' ? 'window.__svgVideo' : 'window.__svgImg';
    // 照片按原比例呈现（object-fit:contain）+ 柔和投影，像散落的照片；缩略图失败回退强色字形
    const img = `<img class="thumb" loading="lazy" decoding="async" src="${thumbUrl(e.path, w, e.mtime)}" alt="" onerror="this.closest('.thumb-wrap').replaceWith(Object.assign(document.createElement('span'),{className:'svg-icon',innerHTML:${fb}}))">`;
    const play = e.kind === 'video' ? '<span class="play-badge"><svg viewBox="0 0 24 24" width="40%" height="40%"><path d="M8 5.5l11 6.5-11 6.5z" fill="#fff"/></svg></span>' : '';
    return `<span class="thumb-wrap${e.kind === 'video' ? ' is-video' : ''}">${img}${play}</span>`;
  }
  const gs = state.gridSize;
  // 文件夹比文件略大，强化「容器」存在感；按网格尺寸分三档
  const sz = e.isDir
    ? (gs === 'lg' ? 84 : gs === 'sm' ? 46 : 64)
    : (gs === 'lg' ? 72 : gs === 'sm' ? 40 : 56);
  return `<span class="svg-icon">${iconSvg(e, sz)}</span>`;
}
// 项目类型徽章：文件夹卡片上标 node/web/py… 一眼认出 AI 起的项目
const PROJ_LABEL = { node: 'node', web: 'web', python: 'py', rust: 'rs', go: 'go', git: 'git' };
function projBadge(e) {
  if (!e.isDir || !e.project || !PROJ_LABEL[e.project]) return '';
  return `<span class="proj-tag proj-${e.project}">${PROJ_LABEL[e.project]}</span>`;
}
function gridItem(e, i) {
  const el = document.createElement('div');
  const chg = state.changed && state.changed.get(e.name);
  el.className = 'item' + (e.isDir ? ' is-dir' : ' is-file') + (e.hidden ? ' hidden-file' : '') + (state.selected === e.path ? ' selected' : '') + (chg ? ' changed' : '');
  el.dataset.idx = i;
  el.dataset.path = e.path;
  if (chg) { el.dataset.changed = chg.count > 1 ? '改·' + chg.count : '改'; el.style.setProperty('--heat', Math.min(1, 0.4 + chg.count * 0.12).toFixed(2)); if (chg.files.size) el.title = '刚变更：\n' + [...chg.files].join('\n'); }
  el.innerHTML = `<div class="icon" style="--tint:${iconColorFor(e)}">${thumbHtml(e)}${projBadge(e)}</div><div class="fname">${escapeHtml(e.name)}</div>${favBtn(e)}`;
  bindItem(el, e);
  return el;
}
function listRow(e, i) {
  const el = document.createElement('div');
  const chgR = state.changed && state.changed.get(e.name);
  el.className = 'row' + (e.isDir ? ' is-dir' : ' is-file') + (e.hidden ? ' hidden-file' : '') + (state.selected === e.path ? ' selected' : '') + (chgR ? ' changed' : '');
  el.dataset.idx = i;
  el.dataset.path = e.path;
  if (chgR) { el.dataset.changed = chgR.count > 1 ? '改·' + chgR.count : '改'; el.style.setProperty('--heat', Math.min(1, 0.4 + chgR.count * 0.12).toFixed(2)); if (chgR.files.size) el.title = '刚变更：\n' + [...chgR.files].join('\n'); }
  // 最近修改是跨目录列表，名称后缀显示来源目录，方便区分同名文件
  const dirHint = state.recentMode ? ` <span class="row-dir">· ${escapeHtml(tilde(e.dir || dirOf(e.path)))}</span>` : '';
  el.innerHTML = `<div class="icon">${(e.kind === 'image' || e.kind === 'video') ? `<img class="thumb-sm" loading="lazy" decoding="async" src="${thumbUrl(e.path, 96, e.mtime)}" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'svg-icon',innerHTML:this.dataset.fb||''}))" data-fb='${escapeHtml(iconSvg(e, 18))}'>` : `<span class="svg-icon">${iconSvg(e, 18)}</span>`}</div>
    <div class="fname">${escapeHtml(e.name)}${projBadge(e)}${dirHint}</div>
    <div class="meta">${fmtTime(e.mtime)}</div>
    <div class="meta">${e.isDir ? '' : fmtSize(e.size)}</div>
    ${favBtn(e)}`;
  bindItem(el, e);
  return el;
}
function bindItem(el, e) {
  // 拖拽到终端：把路径作为上下文喂给 coding agent
  el.draggable = true;
  el.addEventListener('dragstart', (ev) => {
    ev.dataTransfer.setData('text/plain', e.path);
    ev.dataTransfer.setData('application/x-fanbox-path', e.path);
    // 拖图片进 md 编辑器：插入原文件路径引用。不带这条时浏览器默认抓的是卡片缩略图的
    // /api/thumb?w=160 链接，低清且写进文档发出去就裂
    if (e.kind === 'image') ev.dataTransfer.setData('text/html', `<img src="${escapeHtml(encodeURI(e.path))}" alt="${escapeHtml(e.name)}">`);
    ev.dataTransfer.effectAllowed = 'copy';
  });
  el.onclick = (ev) => {
    if (ev.target.closest('.fav-btn')) { ev.stopPropagation(); toggleFav(e); return; }
    state.cursor = Number(el.dataset.idx);
    onItemClick(e);
  };
  el.ondblclick = (ev) => { if (ev.target.closest('.fav-btn')) return; onItemOpen(e); };
  el.oncontextmenu = (ev) => { state.cursor = Number(el.dataset.idx); showContextMenu(ev, e); };
}
// 把系统拖入的文件（Finder 文件 / 截图浮窗缩略图）存进目标目录：
// 有真实路径就复制进去，没路径（file-promise）就把字节直接写进去。仿终端那套口径。
async function dropFilesInto(fileList, dir) {
  if (!window.fanboxDrop || !dir) { toast('该环境不支持拖入保存', true); return; }
  const files = [...(fileList || [])];
  if (!files.length) return;
  let saved = 0, lastPath = null;
  for (const f of files) {
    const src = window.fanboxDrop.pathForFile(f);
    let r;
    if (src) r = await window.fanboxDrop.copyInto(src, dir).catch(() => null);
    else r = await window.fanboxDrop.saveInto(dir, f.name, await f.arrayBuffer()).catch(() => null);
    if (r && r.ok) { saved++; lastPath = r.path; }
  }
  if (!saved) { toast('存入失败', true); return; }
  const where = dir === state.cwd ? '' : '「' + baseOf(dir) + '」';
  toast(saved === 1 ? `已存入${where} ${baseOf(lastPath)}` : `已存入${where} ${saved} 个文件`);
  if (dir === state.cwd && !state.recentMode) { await refresh(); if (lastPath) applySelection(lastPath); }
}
// 拖入 app 内/外部的图片（微信收到的图、预览里的图等都是 <img>，拖动带的是图片 URL 而非系统文件）：
// 取 URL → fetch 出字节 → 存进目标目录。只收图片，非图片忽略。
async function dropUrlInto(url, dir) {
  if (!window.fanboxDrop || !dir) { toast('该环境不支持拖入保存', true); return; }
  url = (String(url || '').split(/[\r\n]/).find((l) => l && !l.trim().startsWith('#')) || '').trim(); // uri-list 可能多行/含 # 注释
  if (!url) return;
  let blob;
  try { const r = await fetch(url); if (!r.ok) throw 0; blob = await r.blob(); }
  catch { toast('读不到拖入的图片', true); return; }
  if (!/^image\//.test(blob.type)) { toast('目前只支持拖入图片', true); return; }
  const e = ((blob.type.split('/')[1] || 'png').toLowerCase().replace('jpeg', 'jpg').replace(/[^a-z0-9]/g, '')) || 'png';
  let name = '';
  try { name = baseOf(decodeURIComponent(new URL(url, location.href).pathname)); } catch { /* blob:/data: 无 pathname */ }
  if (!name || !/\.[a-z0-9]+$/i.test(name)) name = `image-${Date.now()}.${e}`;
  const r = await window.fanboxDrop.saveInto(dir, name, await blob.arrayBuffer()).catch(() => null);
  if (!r || !r.ok) { toast('存入失败', true); return; }
  const where = dir === state.cwd ? '' : '「' + baseOf(dir) + '」';
  toast(`已存入${where} ${baseOf(r.path)}`);
  if (dir === state.cwd && !state.recentMode) { await refresh(); if (r.path) applySelection(r.path); }
}
// 让任意元素可拖拽出一个路径（侧栏目录/收藏 → 终端）
function makeDraggablePath(el, p) {
  el.draggable = true;
  el.addEventListener('dragstart', (ev) => {
    ev.dataTransfer.setData('text/plain', p);
    ev.dataTransfer.setData('application/x-fanbox-path', p);
    ev.dataTransfer.effectAllowed = 'copy';
  });
}
// 只切换选中态的 class，绝不重建整个网格（重建会把所有缩略图重新解码 → 点击卡顿元凶）
function applySelection(path) {
  const area = $('#file-area');
  const prev = area.querySelector('.item.selected, .row.selected');
  if (prev) prev.classList.remove('selected');
  state.selected = path;
  if (path) { const el = area.querySelector(`[data-path="${CSS.escape(path)}"]`); if (el) el.classList.add('selected'); }
}
function onItemClick(e) {
  if (follow.on) setFileFollow(false, '手动接管，文件跟随已停'); // 目录分支由 navigate 内统一处理，这里管点文件
  if (e.isDir) { state.selected = e.path; navigate(e.path); return; }
  applySelection(e.path);
  openPreview(e);
  recordRecent(e.path);
}
function onItemOpen(e) {
  if (e.isDir) return navigate(e.path);
  // 文本/代码、图片、视频双击 =「正经看这文件」→ 全屏预览；pdf/压缩包/二进制仍交系统默认 App 打开。
  // 单击已经预览过同一文件，这里只负责放大，避免重复加载编辑器。
  const k = e.kind || kindFromName(e.name);
  if (k === 'text' || k === 'image' || k === 'video') {
    if (state.selected !== e.path) { applySelection(e.path); openPreview(e); recordRecent(e.path); }
    setPreviewMax(true);
  } else { openWith(e.path, 'default'); }
}

// ---------- 主区键盘导航 ----------
function highlightCursor() {
  const area = $('#file-area');
  area.querySelectorAll('.cursor').forEach((x) => x.classList.remove('cursor'));
  if (state.cursor < 0) return;
  const el = area.querySelector(`[data-idx="${state.cursor}"]`);
  if (el) { el.classList.add('cursor'); el.scrollIntoView({ block: 'nearest' }); }
}
function moveCursor(d) {
  if (!state.visible.length) return;
  if (state.cursor < 0) state.cursor = 0;
  else state.cursor = Math.min(state.visible.length - 1, Math.max(0, state.cursor + d));
  highlightCursor();
}
function cursorEnter(editor) {
  const e = state.visible[state.cursor];
  if (!e) return;
  if (follow.on) setFileFollow(false, '手动接管，文件跟随已停');
  if (editor && !e.isDir) { openWith(e.path, 'editor'); return; }
  if (e.isDir) { state.selected = e.path; navigate(e.path); }
  else { applySelection(e.path); openPreview(e); recordRecent(e.path); }
}

// ---------- 预览 ----------
async function openPreview(e) {
  if (!await guardDirty()) return;
  mona.disposeIfAny(); crepe.disposeIfAny(); imgEditState = null; // 离开编辑态时回收编辑器（连带 worker），避免泄漏
  const wasHidden = $('#preview').classList.contains('hidden');
  // ==== 二开: cockpit ==== 右侧预览归属当前活跃终端 tab（切换 tab 恢复除外）；每次新开预览默认悬浮不 pin
  if (cockpitOn() && !cockpitPreview._switching) {
    const cur = term.sessions.find((x) => x.id === term.active);
    const keepDock = !wasHidden && !!(cur && cur.cockpitFile && cur.cockpitFile.path === e.path && cur.cockpitFile._docked);
    if (cur) cur.cockpitFile = { ...e, _docked: keepDock };
    cockpitPreview._transientDocked = keepDock;
    cockpitPreview._shownPath = e.path;
    term.persistTabs();
  }
  showPreviewPanel();
  state.selected = e.path;
  $('#preview-title').textContent = e.name;
  const body = $('#preview-body');
  body.innerHTML = '<div class="cmdk-loading">加载中…</div>';
  renderPreviewActions(e);
  renderPreviewFoot(e);
  const k = e.kind;
  if (k === 'image') {
    // 预览用中等缩略图（秒开）。heic/heif/tiff 浏览器无法直接渲染原图；Windows 明确提示并用本机应用打开
    const exi = (e.name.split('.').pop() || '').toLowerCase();
    if (isWinPlatform() && (exi === 'heic' || exi === 'heif')) {
      body.innerHTML = `<div class="empty-state"><div class="big">${iconSvg(e, 48)}</div>Windows 暂不支持原地预览 HEIC 图片<br><br><button class="ghost-btn" id="heic-open-btn">用本机应用打开</button></div>`;
      const btn = body.querySelector('#heic-open-btn');
      if (btn) btn.onclick = () => openFromPreview(e.path);
    } else {
      const nativeImg = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif'].includes(exi);
      const fallback = nativeImg ? `/api/raw?path=${encodeURIComponent(e.path)}&v=${e.mtime || 0}` : `/api/thumb?path=${encodeURIComponent(e.path)}&w=1600&v=${e.mtime || 0}`;
      body.innerHTML = `<img class="pv-img" src="/api/thumb?path=${encodeURIComponent(e.path)}&w=1000&v=${e.mtime || 0}" title="点击放大" onerror="this.onerror=null;this.src='${fallback}'">`;
      body.querySelector('.pv-img').onclick = () => lightbox(e.path, nativeImg, e.mtime);
    }
  } else if (k === 'video') {
    body.innerHTML = `<video controls src="/api/raw?path=${encodeURIComponent(e.path)}"></video>`;
  } else if (k === 'audio') {
    body.innerHTML = `<div class="preview-meta"><span>${fmtSize(e.size)}</span></div><audio controls src="/api/raw?path=${encodeURIComponent(e.path)}"></audio>`;
  } else if (k === 'pdf') {
    body.innerHTML = `<iframe class="iframe-preview" src="/api/raw?path=${encodeURIComponent(e.path)}"></iframe>`;
  } else if (k === 'text') {
    // 代码/文本「预览即编辑」：像 md 一样默认进可编辑态，不用再点编辑按钮。
    // html 例外（给人看的是渲染形态）、csv/tsv 例外（表格视图更有用）→ 仍走只读渲染。
    if (isHtmlName(e.name) || /\.(csv|tsv)$/i.test(e.name)) {
      renderTextPreview(await api('/api/read?path=' + encodeURIComponent(e.path)));
    } else {
      return enterEditMode(e); // md/代码/纯文本：打开即可编辑、自动保存守卫
    }
  } else if (k === 'archive') {
    const d = await api('/api/archive?path=' + encodeURIComponent(e.path));
    if (!d.ok) {
      body.innerHTML = `<div class="empty-state"><div class="big">${iconSvg(e, 48)}</div>${escapeHtml(d.error || '无法读取')}<br><br>${fmtSize(e.size)}</div>`;
    } else {
      const rows = d.entries.map((en) =>
        `<div class="arch-row${en.name.endsWith('/') ? ' is-dir' : ''}"><span class="arch-name">${escapeHtml(en.name)}</span><span class="arch-size">${en.size != null ? fmtSize(en.size) : ''}</span></div>`).join('');
      body.innerHTML = `<div class="preview-meta"><span>${fmtSize(e.size)}</span><span>${d.entries.length}${d.truncated ? '+' : ''} 项</span></div><div class="arch-list">${rows}</div>`;
    }
  } else if (k === 'office') {
    // ==== 二开: office —— Office 三件套原地预览 ====
    await renderOfficePreview(e);
  } else {
    body.innerHTML = `<div class="empty-state"><div class="big">${iconSvg(e, 48)}</div>这个文件类型无法预览<br><br>${fmtSize(e.size)}</div>`;
  }
}
function renderTextPreview(data) {
  const body = $('#preview-body');
  const meta = `<div class="preview-meta"><span>${data.ext || 'txt'}</span><span>${fmtSize(data.size)}</span><span>${fmtTime(data.mtime)}</span></div>`;
  const ex = (data.ext || '').toLowerCase();
  if ((ex === 'md' || ex === 'markdown') && !window.__noMarked && window.marked) {
    body.innerHTML = meta;
    body.appendChild(mdReadBody(data.content || '', data.path));
  } else if (ex === 'csv' || ex === 'tsv') {
    body.innerHTML = meta + csvTable(data.content || '', ex === 'tsv' ? '\t' : ',');
  } else if (ex === 'html' || ex === 'htm') {
    renderHtmlPreview(data, meta);
  } else {
    const pre = document.createElement('pre');
    const code = document.createElement('code');
    if (ex) code.className = 'language-' + ex;
    code.textContent = data.content || '';
    pre.appendChild(code);
    body.innerHTML = meta;
    body.appendChild(pre);
    if (window.hljs && !window.__noHljs) { try { window.hljs.highlightElement(code); } catch {} }
  }
}
// md 只读阅读体：渲染好的文章本体（代码高亮 + 本地图片能显出来），编辑器和跟随共用。
// srcPath 用来把 `![](./图/封面.png)` 这类相对/本地绝对路径接到 /api/raw，不然本地配图一律裂图。
function mdReadBody(md, srcPath) {
  const div = document.createElement('div');
  div.className = 'md-body';
  div.innerHTML = mdHtml(md || '');
  fixLocalImages(div, srcPath, displayImgWidth()); // 三个调用点都是「给人看」，一律走缩略图；导出走 typeset 那条，不经这里
  if (window.hljs && !window.__noHljs) div.querySelectorAll('pre code').forEach((b) => { try { window.hljs.highlightElement(b); } catch { /* */ } });
  return div;
}
// 把 md 里指向本机文件的图片接到本机端点；外链 http(s)/data/blob 不动。
// dispW 给了就按那个宽度走缩略图（屏幕上看的场合：阅读态、跟随、编辑器兜底）；
// 不给就出原图（排版导出、复制到公众号——那些是要发出去的成品，不能拿缩略图糊弄）。
function fixLocalImages(root, srcPath, dispW) {
  if (!srcPath) return;
  const base = dirOf(srcPath);
  root.querySelectorAll('img').forEach((im) => {
    const raw = im.getAttribute('src') || '';
    if (!raw || /^(https?:|data:|blob:|\/api\/|\/fs\/)/i.test(raw)) return;
    let rel = raw.split('#')[0].split('?')[0];
    try { rel = decodeURIComponent(rel); } catch { /* 本来就没编码 */ }
    const abs = isAbsPath(rel) ? normPath(rel) : normPath(base + '/' + rel);
    im.setAttribute('src', dispW && canThumb(abs) ? thumbUrl(abs, dispW) : '/api/raw?path=' + encodeURIComponent(abs));
  });
}
// ==== 二开: win-agy —— 剥离 Windows 扩展长路径前缀（\\?\C:\... / \\?\UNC\... / \\.\C:\...）====
function stripWinExtPrefix(p) {
  const s = String(p || '');
  if (/^\\\\\?\\UNC[\\/]/i.test(s)) return '\\\\' + s.slice(8);
  if (/^\\\\[?.]\\[A-Za-z]:/.test(s)) return s.slice(4);
  return s;
}
// ==== /二开: win-agy ====
// 折掉路径里的 ./ 和 ../，让相对图片路径能拼成真实绝对路径（兼容 Windows 盘符与 UNC）
function normPath(p) {
  let s = stripWinExtPrefix(p);
  if (!s) return '';
  if (s.startsWith('\\\\') || s.startsWith('//')) {
    const parts = s.replace(/^(\\\\|\/\/)/, '').split(/[\\/]+/);
    const host = parts.shift() || '', share = parts.shift() || '';
    const out = [];
    for (const seg of parts) {
      if (!seg || seg === '.') continue;
      if (seg === '..') out.pop();
      else out.push(seg);
    }
    return '\\\\' + host + '\\' + share + (out.length ? '\\' + out.join('\\') : '\\');
  }
  if (/^\/[A-Za-z]:[\\/]/.test(s)) s = s.slice(1);
  if (/^[A-Za-z]:/.test(s)) {
    const drive = s.slice(0, 2).toUpperCase();
    const out = [];
    for (const seg of s.slice(2).split(/[\\/]+/)) {
      if (!seg || seg === '.') continue;
      if (seg === '..') out.pop();
      else out.push(seg);
    }
    return drive + '\\' + out.join('\\');
  }
  const out = [];
  for (const seg of s.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return '/' + out.join('/');
}
function csvTable(text, delim) {
  const rows = text.split('\n').filter((r) => r.trim()).slice(0, 500).map((r) => r.split(delim));
  if (!rows.length) return '<div class="empty-state">空表格</div>';
  let h = '<div class="csv-wrap"><table class="csv-table"><thead><tr>';
  rows[0].forEach((c) => { h += `<th>${escapeHtml(c)}</th>`; });
  h += '</tr></thead><tbody>';
  for (let i = 1; i < rows.length; i++) {
    h += '<tr>';
    rows[i].forEach((c) => { h += `<td>${escapeHtml(c)}</td>`; });
    h += '</tr>';
  }
  h += '</tbody></table></div>';
  return h;
}
// 把绝对路径编码成 /fs/ 端点 URL，逐段 encode 以保留目录层级（相对引用按段解析）。
// 指向「预览专用端口」(主端口+1)：那个源只出文件、不含 /api，且与 App 跨源——
// 配合 iframe 的 allow-same-origin，页面能完整交互又碰不到 App 本体（防接管/删文件）。
function fsUrl(p, mtime) {
  const segs = toFsUrlPath(p) + '?v=' + (mtime || 0);
  const base = (location.protocol === 'http:' && location.port)
    ? `${location.protocol}//${location.hostname}:${Number(location.port) + 1}` : '';
  return base + segs;
}
function renderHtmlPreview(data, meta) {
  const body = $('#preview-body');
  // 用 html-preview-host 把 meta、工具栏、iframe 包成 flex 列：
  // iframe 占满剩余高度，避免 100% 高度叠加兄弟元素导致父容器也出现滚动条，
  // 从而让 iframe 自己稳定处理页面内滚动。
  // 头部不再放 meta/「查看源码」/「浏览器打开」：顶栏的编辑（笔）= 看源码、打开 = 浏览器打开，已经够了
  body.innerHTML =
    `<div class="html-preview-host">
      <div class="iframe-wrap"><iframe class="iframe-preview" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals" scrolling="yes" src="${fsUrl(data.path, data.mtime)}"></iframe></div>
    </div>`;
  // 桌面 Chromium 的 iframe 不认 viewport meta，定宽桌面页在窄预览框里只露左上角。
  // /fs/ 注入的测宽脚本会把页面自然宽度 postMessage 过来：超出容器就整页等比缩到适配宽度。
  const wrap = body.querySelector('.iframe-wrap');
  const frame = wrap.firstElementChild;
  let natW = 0;
  // 定宽桌面页超出预览框就整页等比缩到适配宽度；放得下就保持原样
  const applyFit = () => {
    const cw = wrap.clientWidth;
    if (!natW || natW <= cw + 8 || !cw) { frame.removeAttribute('style'); return; }
    const k = cw / natW;
    frame.style.cssText = `width:${natW}px;height:${Math.round(wrap.clientHeight / k)}px;transform:scale(${k});transform-origin:0 0;`;
  };
  const onMsg = (ev) => {
    if (!frame.isConnected || ev.source !== frame.contentWindow) return;
    const w = ev.data && ev.data.fanboxPreviewWidth;
    if (typeof w === 'number' && w > 0 && w !== natW) { natW = w; applyFit(); }
  };
  // 上一个 HTML 预览的监听先拆掉（切文件时旧 iframe 已 detach，监听只剩泄漏）
  if (renderHtmlPreview._cleanup) renderHtmlPreview._cleanup();
  window.addEventListener('message', onMsg);
  const ro = new ResizeObserver(applyFit);
  ro.observe(wrap);
  renderHtmlPreview._cleanup = () => { window.removeEventListener('message', onMsg); ro.disconnect(); renderHtmlPreview._cleanup = null; };
}
// 查看改动：HEAD 版本 vs 工作区当前内容，用 Monaco 只读 DiffEditor 并排渲染
async function showDiff(e) {
  if (follow.on) setFileFollow(false, '手动接管，文件跟随已停');
  const data = await api('/api/git-file?path=' + encodeURIComponent(e.path));
  if (!data.isRepo && !data.shadow) { toast('该文件不在 git 仓库里，也还没有回合存档（跑过 agent 就有了）', true); return; }
  if (!data.diffable) { toast('该类型不支持 diff', true); return; }
  if (!data.isNew && (data.original || '') === (data.modified || '')) { toast(data.shadow ? '与上一回合存档无差异' : '与 HEAD 无差异'); return; }
  if (!await mona.load()) { toast('编辑器未就绪', true); return; }
  if (!await guardDirty()) return;
  mona.disposeIfAny(); crepe.disposeIfAny(); imgEditState = null;
  showPreviewPanel();
  applySelection(e.path);
  $('#preview-title').textContent = (data.isNew ? '新增 · ' : '改动 · ') + e.name;
  renderPreviewActions(e);
  renderPreviewFoot(e);
  const body = $('#preview-body');
  body.innerHTML =
    `<div class="editor-bar"><span class="editor-hint">${data.isNew ? (data.shadow ? '新文件（上一回合存档时还没有）' : '新文件（HEAD 中不存在）') : (data.shadow ? `左：回合存档（${fmtTime(data.baseTs)}）　·　右：当前` : '左：HEAD　·　右：当前工作区')} · 只读</span><button id="diff-close" class="ghost-btn">返回预览</button></div>` +
    `<div id="ed-host" class="mona-host"></div>`;
  mona.openDiff($('#ed-host'), data.original, data.modified, (e.name.split('.').pop() || '').toLowerCase());
  $('#diff-close').onclick = () => openPreview(e);
}
function renderPreviewActions(e) {
  const box = $('#preview-actions');
  box.innerHTML = '';
  const clip = window.fanboxClipboard;
  // 图标为主、文字精简：主操作「打开」留字，其余只留图标 + tooltip
  const acts = [
    // ==== 二开: cockpit 预览单次固定并排/浮层切换（默认浮层覆盖零重绘，仅当次打开生效，关闭即复位）====
    ...(cockpitOn() ? [{ id: 'preview-dockbtn', icon: ic('dockcol', 'currentColor', 15), cls: cockpitPreviewDocked() ? 'on' : '', title: cockpitPreviewDocked() ? '取消固定（切回浮层覆盖，不挤终端）' : '单次固定并排（关闭预览后自动恢复浮层）', fn: () => toggleCockpitPreviewDock() }] : []),
    { id: 'preview-maxbtn', icon: ic(previewMax ? 'minimize' : 'maximize', 'currentColor', 15), title: previewMax ? '退出全屏' : '全屏放大', fn: () => setPreviewMax() },
    // ==== 二开: 预览区调本机默认应用/编辑器打开文件成功后自动收起右侧预览 ====
    { icon: ic('link', 'currentColor', 14), label: '打开', title: '默认应用打开', cls: 'primary', fn: () => openFromPreview(e.path, 'default') },
    ...(e.kind === 'text' && !isMdName(e.name) ? [{ icon: ic('edit3', 'currentColor', 15), title: '编辑文本', fn: () => enterEditMode(e) }] : []), // md 预览即编辑，无需入口
    ...(e.kind === 'text' ? [{ icon: ic('gitbranch', 'currentColor', 15), title: '查看改动（HEAD vs 当前）', fn: () => showDiff(e) }] : []),
    ...(e.kind === 'image' ? [{ icon: ic('edit3', 'currentColor', 15), title: '编辑图片', fn: () => enterImageEdit(e) }] : []),
    { icon: ic('term', 'currentColor', 15), title: '在编辑器打开', fn: () => openFromPreview(e.path, 'editor') },
    { icon: ic('folder', 'currentColor', 15), title: '在访达显示', fn: () => openWith(e.path, 'reveal') },
    ...(e.kind === 'image' && clip ? [{ icon: ic('image', 'currentColor', 15), title: '复制图片（可粘贴到其它应用）', fn: () => copyImage(e.path) }] : []),
    ...(clip ? [{ icon: ic('copy', 'currentColor', 15), title: '复制文件（访达里可粘贴）', fn: () => copyFile(e.path) }] : []),
    { icon: ic('clip', 'currentColor', 15), title: '复制路径', fn: () => copyPath(e.path) },
  ];
  acts.forEach((a) => {
    const b = document.createElement('button');
    if (a.id) b.id = a.id;
    b.className = (a.cls || '') + (a.label ? '' : ' icon-only');
    // 有可见文字的按钮不需气泡；纯图标按钮用 data-tip 即时气泡（不再用慢吞吞的原生 title）
    if (!a.label && a.title) b.dataset.tip = a.title;
    b.innerHTML = a.label ? `${a.icon}<span>${a.label}</span>` : a.icon;
    b.onclick = a.fn;
    box.appendChild(b);
  });
}
// 预览底部：大小 · 创建 · 修改
function fmtDateTime(ms) {
  if (!ms) return '—';
  const d = new Date(ms); const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function renderPreviewFoot(e) {
  const f = $('#preview-foot');
  if (!f) return;
  if (!e || e.isDir) { f.innerHTML = ''; return; }
  f.innerHTML = `<span title="大小">${e.size ? fmtSize(e.size) : '0 B'}</span><span title="创建时间">创建 ${fmtDateTime(e.btime)}</span><span title="修改时间">改 ${fmtDateTime(e.mtime)}</span>`;
}
async function copyImage(p) { const r = await window.fanboxClipboard.copyImage(p); toast(r.ok ? '已复制图片，可粘贴到其它应用' : '复制图片失败：' + (r.error || ''), !r.ok); }
async function copyFile(p) { const r = await window.fanboxClipboard.copyFile(p); toast(r.ok ? '已复制文件，可在访达里粘贴' : '复制文件失败', !r.ok); }
async function closePreview() {
  if (!await guardDirty()) return;
  mona.disposeIfAny(); crepe.disposeIfAny(); imgEditState = null;
  if (previewMax) setPreviewMax(false);
  const tb = document.getElementById('term-body');
  const wasDocked = cockpitOn() && tb && !tb.classList.contains('pv-overlay');
  const isOverlay = cockpitOn() && !wasDocked; // ==== 二开: 浮层抽屉关预览不动终端宽度，跳过布局动画与 SIGWINCH ====
  if (!isOverlay) animateLayout();
  $('#preview').classList.add('hidden');
  $('#preview-resizer').classList.add('hidden');
  $('#preview-body').innerHTML = ''; // ==== 二开: 关预览即清 DOM，防止旧预览节点/样式残留 ====
  $('#preview-title').textContent = '';
  $('#preview-actions').innerHTML = '';
  $('#preview-foot').innerHTML = '';
  applySelection(null);
  // ==== 二开: cockpit ==== 关闭右侧预览只解绑当前活跃 tab，并销毁当次 pin 状态恢复默认浮层
  if (cockpitOn()) {
    const cur = term.sessions.find((x) => x.id === term.active);
    if (cur) cur.cockpitFile = null;
    cockpitPreview._transientDocked = false;
    cockpitPreview._shownPath = '';
    if (tb) tb.classList.add('pv-overlay');
    term.persistTabs();
  }
  if (!isOverlay) term.fitActive();
}
function lightbox(path, nativeImg, mtime) {
  // heic/heif/tiff 无法渲染原图，放大也用大尺寸缩略图
  if (nativeImg === undefined) { const ex = (path.split('.').pop() || '').toLowerCase(); nativeImg = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif'].includes(ex); }
  const src = nativeImg ? `/api/raw?path=${encodeURIComponent(path)}&v=${mtime || 0}` : `/api/thumb?path=${encodeURIComponent(path)}&w=1600&v=${mtime || 0}`;
  const ov = document.createElement('div');
  ov.className = 'lightbox';
  ov.innerHTML = `<img src="${src}"><div class="lb-hint">点击空白处关闭 · 滚轮缩放</div>`;
  let scale = 1;
  const img = ov.querySelector('img');
  ov.onclick = (ev) => { if (ev.target === ov) ov.remove(); };
  ov.onwheel = (ev) => { ev.preventDefault(); scale = Math.min(8, Math.max(0.2, scale - ev.deltaY * 0.002)); img.style.transform = `scale(${scale})`; };
  document.body.appendChild(ov);
}
// 布局：侧栏(可折叠) + 主区；折叠时侧栏 display:none 退出栅格，故改单列 1fr 让主区铺满
function applyLayout() {
  $('#app').style.gridTemplateColumns = state.sidebarCollapsed ? '1fr' : `${state.sidebarW}px 1fr`;
  document.documentElement.style.setProperty('--sidebar-w', state.sidebarW + 'px'); // 供拖拽条 fixed 定位
}
// WOW3：把选中的文字做成一个残影「甩」进终端，落地时终端闪一下——交互本身就是惊喜
function flingToTerminal(text, fromRect) {
  const panel = $('#terminal-panel');
  const hostEl = (cockpitOn() && $('#xterm-host')) || panel; // ==== 二开: cockpit ==== 残影飞入左侧终端而非整块面板
  const tRect = (panel && !panel.classList.contains('hidden')) ? hostEl.getBoundingClientRect() : null;
  const ghost = document.createElement('div');
  ghost.className = 'fling-ghost';
  ghost.textContent = text.length > 42 ? text.slice(0, 42) + '…' : text;
  const sx = fromRect.left, sy = fromRect.top;
  ghost.style.left = sx + 'px'; ghost.style.top = sy + 'px';
  document.body.appendChild(ghost);
  const tx = tRect ? (tRect.left + tRect.width / 2 - 60) : window.innerWidth - 120;
  const ty = tRect ? (tRect.top + tRect.height / 2) : window.innerHeight - 80;
  requestAnimationFrame(() => {
    ghost.style.transform = `translate(${tx - sx}px, ${ty - sy}px) scale(0.25) rotate(7deg)`;
    ghost.style.opacity = '0';
  });
  ghost.addEventListener('transitionend', () => ghost.remove(), { once: true });
  setTimeout(() => ghost.remove(), 800); // 兜底清理
  if (panel && tRect) { panel.classList.remove('term-catch'); void panel.offsetWidth; panel.classList.add('term-catch'); setTimeout(() => panel.classList.remove('term-catch'), 520); }
}
// 在预览里选中文字 → 浮现「发到终端」按钮，一键把这段作为上下文喂给 agent（md/代码/文本预览生效）
function bindSelectionToTerminal() {
  const body = $('#preview-body');
  if (!body) return;
  let btn = null;
  const hide = () => { if (btn) { btn.remove(); btn = null; } };
  const show = () => {
    const sel = window.getSelection();
    const text = sel && sel.toString().trim();
    if (!text || !term.available()) { hide(); return; }
    const node = sel.anchorNode;
    const host = node && (node.nodeType === 3 ? node.parentNode : node);
    if (!host || !body.contains(host)) { hide(); return; } // 选区必须落在预览正文里
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    if (!rect || (!rect.width && !rect.height)) { hide(); return; }
    if (!btn) { btn = document.createElement('button'); btn.className = 'sel-send'; document.body.appendChild(btn); }
    btn.innerHTML = `${ic('term', 'currentColor', 13)} 发到终端`;
    const top = Math.min(window.innerHeight - 44, rect.bottom + 8);
    btn.style.top = top + 'px';
    btn.style.left = Math.max(8, Math.min(window.innerWidth - 130, rect.left)) + 'px';
    btn.onmousedown = (ev) => ev.preventDefault(); // 别让点击清掉选区
    btn.onclick = () => { const r = btn.getBoundingClientRect(); flingToTerminal(text, r); term.sendContext(text, state.selected); hide(); toast('已甩进终端，补一句要求再回车'); };
  };
  body.addEventListener('mouseup', () => setTimeout(show, 10));
  body.addEventListener('scroll', hide, true);
  document.addEventListener('mousedown', (ev) => { if (btn && ev.target !== btn && !btn.contains(ev.target)) hide(); });
}
// 给「无可见文字」的图标按钮挂即时气泡标签：把原生 title 转成 data-tip（CSS 气泡），移除 title 防双重提示
function enableTooltips(scope) {
  (scope || document).querySelectorAll('[title]').forEach((el) => {
    const label = el.getAttribute('title');
    if (!label) return;
    if (el.textContent.replace(/\s/g, '').length > 2) return; // 有明确文字标签的按钮就不加气泡
    el.dataset.tip = label;
    el.removeAttribute('title');
  });
}
// 侧边栏右缘拖拽改宽度（折叠态不可拖）
function bindSidebarResizer() {
  const handle = $('#sidebar-resizer');
  if (!handle) return;
  let dragging = false, raf = null, target = null;
  const apply = () => { raf = null; if (target == null) return; state.sidebarW = target; target = null; applyLayout(); if (typeof term !== 'undefined') term.fitActive(); };
  handle.addEventListener('mousedown', (e) => {
    if (state.sidebarCollapsed) return;
    dragging = true; e.preventDefault();
    handle.classList.add('dragging');
    document.body.style.userSelect = 'none'; document.body.style.cursor = 'col-resize';
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    target = Math.round(Math.min(420, Math.max(190, e.clientX)));
    if (!raf) raf = requestAnimationFrame(apply);
  });
  window.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false; handle.classList.remove('dragging');
    document.body.style.userSelect = ''; document.body.style.cursor = '';
    if (raf) { cancelAnimationFrame(raf); raf = null; }
    apply();
    localStorage.setItem('fb_sidebar_w', state.sidebarW);
  });
}
// 预览尺寸随 dock 翻转：终端在右→预览在下方用高度，否则用宽度
function applyPreviewSize() {
  const pv = $('#preview');
  if (!pv || pv.classList.contains('hidden')) return;
  // ==== 二开: cockpit ==== 驾驶舱下预览默认悬浮抽屉（--cockpit-pvw），并排模式走 flexBasis
  if (cockpitOn()) {
    const tb = document.getElementById('term-body') || $('#terminal-panel');
    if (tb) tb.classList.toggle('pv-overlay', !cockpitPreviewDocked());
    const r = tb && tb.getBoundingClientRect();
    const saved = Number(localStorage.getItem('fb_cockpit_pvw')) || 0;
    let w = saved || (r && r.width ? Math.round(r.width * 0.46) : 520);
    if (r && r.width > 520) w = Math.min(r.width - 240, Math.max(260, w));
    if (tb) tb.style.setProperty('--cockpit-pvw', w + 'px');
    pv.style.flexBasis = w + 'px';
    return;
  }
  const isRight = term.dock === 'right';
  let basis = isRight ? state.previewH : state.previewW; // 0 = 还没手动拖过
  if (!basis) { // 首次：文件列表:预览 = 1:2，预览占 2/3
    const fm = $('#filemgmt');
    const r = fm && fm.getBoundingClientRect();
    const span = r ? (isRight ? r.height : r.width) : 0;
    basis = span ? Math.round(span * 2 / 3) : (isRight ? 340 : 480);
  }
  pv.style.flexBasis = basis + 'px';
}
// 离散布局切换时短暂开启过渡（拖拽时不开，保证跟手）
function animateLayout() {
  const mb = $('#main-body'); if (!mb) return;
  mb.classList.add('lay-anim');
  clearTimeout(animateLayout._t);
  animateLayout._t = setTimeout(() => mb.classList.remove('lay-anim'), 280);
}
// 极端态特例：只在「文件区被完全盖住」时出手——终端铺满 → 还原；拖成全铺 → 退出并把终端回到 1:2 默认。
// 不做任何「最小尺寸」挤压，普通分栏比例一律不碰（这才是删掉 ensureFileAreaSize 之后要留的唯一兜底）。
function restoreFileAreaIfHidden() {
  const panel = $('#terminal-panel');
  if (!panel || panel.classList.contains('hidden')) return;
  if (term.maximized) term.toggleMax(false); // 铺满：还原即可，终端保留原尺寸
  const mb = $('#main-body');
  if (mb && mb.classList.contains('fm-squeezed')) { // 拖成全铺：文件区被压没，退出并给终端一个 2/3 的默认尺寸
    mb.classList.remove('fm-squeezed');
    localStorage.setItem('fb_term_squeeze', '0');
    const r = mb.getBoundingClientRect();
    if (term.dock === 'bottom') {
      const h = r.height ? Math.round(r.height * 2 / 3) : 280;
      panel.style.height = h + 'px'; localStorage.setItem('fb_term_h', h);
    } else {
      const w = r.width ? Math.round(r.width * 2 / 3) : 480;
      panel.style.width = w + 'px'; localStorage.setItem('fb_term_w', w);
    }
    animateLayout(); term.fitActive();
  }
}
function showPreviewPanel() {
  const pv = $('#preview');
  const wasHidden = pv.classList.contains('hidden');
  const tb = document.getElementById('term-body');
  const wasDocked = cockpitOn() && !!(tb && !tb.classList.contains('pv-overlay'));
  if (wasHidden && cockpitOn() && !cockpitPreview._switching) setCockpitPreviewDocked(false); // ==== 二开: 每次打开右侧预览默认悬浮不 pin ====
  pv.classList.remove('hidden');
  $('#preview-resizer').classList.remove('hidden');
  if (wasHidden && !cockpitPreviewOverlay()) animateLayout(); // ==== 二开: 浮层抽屉开预览不触发布局过渡 ====
  applyPreviewSize();
  if (cockpitOn() && wasDocked !== cockpitPreviewDocked()) term.fitActive(); // ==== 二开: 并排↔浮层状态切换时同步重算终端列宽 ====
}
// 预览全屏：让 #preview 铺满整个窗口（盖住文件区/终端/侧边栏）。md 全屏下仍是所见即所得，可继续编辑。
let previewMax = false;
function setPreviewMax(on) {
  previewMax = on === undefined ? !previewMax : !!on;
  $('#preview').classList.toggle('is-max', previewMax);
  document.documentElement.classList.toggle('preview-maxed', previewMax); // 全屏期间关掉顶栏 drag 区，否则它会吞预览按钮的点击
  // 全屏时藏掉左上角红黄绿系统按钮（和右侧自家关闭图标太像），退出再显回来
  try { window.fanboxWin?.trafficLights(!previewMax); } catch { /* 浏览器版无此桥 */ }
  const b = $('#preview-maxbtn');
  if (b) { b.innerHTML = ic(previewMax ? 'minimize' : 'maximize', 'currentColor', 15); b.dataset.tip = previewMax ? '退出全屏' : '全屏放大'; }
}
function applyPreviewWidth() { applyPreviewSize(); } // 兼容旧调用名
function toggleSidebar(force) {
  // 关/开侧栏前记下终端占主区的比例（仅左右分栏时）：腾出/收回的宽度按比例分给「文件区+预览」和终端，
  // 而不是全甩给左侧文件区
  const panel = $('#terminal-panel');
  const scaleTerm = panel && !panel.classList.contains('hidden') && term.dock === 'right' && !term.maximized;
  let frac = 0, oldMw = 0;
  if (scaleTerm) {
    oldMw = $('#main-body').getBoundingClientRect().width;
    if (oldMw > 0) frac = panel.getBoundingClientRect().width / oldMw;
  }
  state.sidebarCollapsed = force === undefined ? !state.sidebarCollapsed : force;
  localStorage.setItem('fb_sidebar_collapsed', state.sidebarCollapsed ? '1' : '0');
  $('#app').classList.toggle('sidebar-collapsed', state.sidebarCollapsed);
  $('#btn-sidebar')?.classList.toggle('on', state.sidebarCollapsed);
  applyLayout();
  if (scaleTerm && frac > 0) {
    const newMw = oldMw + (state.sidebarCollapsed ? state.sidebarW : -state.sidebarW); // 主区列 ±侧栏宽
    const tw = Math.max(280, Math.min(newMw - 480, Math.round(newMw * frac))); // 终端/文件区各留最小宽
    panel.style.width = tw + 'px';
    localStorage.setItem('fb_term_w', tw);
    term.fitActive();
  }
}

// ---------- 图片基础编辑（canvas：标注/打码/转格式/缩放/压缩，原生保存）----------
let imgEditState = null;
async function enterImageEdit(e) {
  if (follow.on) setFileFollow(false, '手动接管，文件跟随已停'); // 编辑时绝不能被跟随抢屏
  if (!await guardDirty()) return;
  recordRecent(e.path);
  mona.disposeIfAny(); crepe.disposeIfAny();
  showPreviewPanel();
  applySelection(e.path);
  $('#preview-title').textContent = '编辑 · ' + e.name;
  $('#preview-actions').innerHTML = '';
  renderPreviewFoot(null);
  const body = $('#preview-body');
  body.innerHTML = '<div class="cmdk-loading">加载图片…</div>';
  const img = new Image();
  img.onload = () => {
    // 大图 OOM 守卫：canvas 按 RGBA 估算，超 60MP（~240MB）拒绝编辑，回退预览
    if (img.naturalWidth * img.naturalHeight > 60e6) { toast('图片过大（>60MP），暂不支持编辑，请先压缩', true); openPreview(e); return; }
    buildImageEditor(e, img);
  };
  img.onerror = () => { toast('图片加载失败', true); openPreview(e); };
  img.src = '/api/raw?path=' + encodeURIComponent(e.path) + '&v=' + (e.mtime || 0);
}
function ieSnapshot(st) { const c = document.createElement('canvas'); c.width = st.canvas.width; c.height = st.canvas.height; c.getContext('2d').drawImage(st.canvas, 0, 0); return c; }
function iePos(st, ev) { const r = st.canvas.getBoundingClientRect(); return { x: (ev.clientX - r.left) * (st.canvas.width / r.width), y: (ev.clientY - r.top) * (st.canvas.height / r.height) }; }
function ieDrawShape(st, x0, y0, x1, y1) {
  const c = st.ctx; c.save();
  c.strokeStyle = st.color; c.fillStyle = st.color; c.lineWidth = st.size; c.lineCap = 'round'; c.lineJoin = 'round';
  if (st.tool === 'rect') c.strokeRect(x0, y0, x1 - x0, y1 - y0);
  else if (st.tool === 'line' || st.tool === 'arrow') {
    c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke();
    if (st.tool === 'arrow') { const a = Math.atan2(y1 - y0, x1 - x0), h = Math.max(12, st.size * 3.2); c.beginPath(); c.moveTo(x1, y1); c.lineTo(x1 - h * Math.cos(a - 0.4), y1 - h * Math.sin(a - 0.4)); c.lineTo(x1 - h * Math.cos(a + 0.4), y1 - h * Math.sin(a + 0.4)); c.closePath(); c.fill(); }
  }
  c.restore();
}
function iePixelate(st, x0, y0, x1, y1) {
  const x = Math.max(0, Math.min(x0, x1)), y = Math.max(0, Math.min(y0, y1));
  const w = Math.min(st.canvas.width - x, Math.abs(x1 - x0)), h = Math.min(st.canvas.height - y, Math.abs(y1 - y0));
  if (w < 2 || h < 2) return;
  const block = Math.max(6, Math.round(Math.min(w, h) / 12));
  const c = st.ctx, data = c.getImageData(x, y, w, h), d = data.data;
  for (let by = 0; by < h; by += block) for (let bx = 0; bx < w; bx += block) {
    let r = 0, g = 0, b = 0, n = 0;
    for (let yy = by; yy < Math.min(by + block, h); yy++) for (let xx = bx; xx < Math.min(bx + block, w); xx++) { const i = (yy * w + xx) * 4; r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
    r = r / n; g = g / n; b = b / n;
    for (let yy = by; yy < Math.min(by + block, h); yy++) for (let xx = bx; xx < Math.min(bx + block, w); xx++) { const i = (yy * w + xx) * 4; d[i] = r; d[i + 1] = g; d[i + 2] = b; }
  }
  c.putImageData(data, x, y);
}
function ieToolBtn(tool, title, inner, active) {
  return `<button data-tool="${tool}" title="${title}"${active ? ' class="active"' : ''}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${inner}</svg></button>`;
}
function buildImageEditor(e, img) {
  const origExt = (e.name.split('.').pop() || 'png').toLowerCase();
  const body = $('#preview-body');
  body.innerHTML =
    `<div class="imgedit-tools">
      <div class="ie-seg" id="ie-tools">
        ${ieToolBtn('pen', '自由画笔', '<path d="M3 21c0-3 2-5 5-6 2-.7 3-2 3.5-4M21 3c-1 4-3 7-6 9"/><path d="M11 11l2 2"/>', true)}
        ${ieToolBtn('rect', '矩形框', '<rect x="4" y="6" width="16" height="12" rx="1.5"/>')}
        ${ieToolBtn('line', '直线', '<line x1="5" y1="19" x2="19" y2="5"/>')}
        ${ieToolBtn('arrow', '箭头', '<line x1="5" y1="19" x2="18" y2="6"/><polyline points="10.5 6 18 6 18 13.5"/>')}
        ${ieToolBtn('text', '文字', '<polyline points="5 7 5 5 19 5 19 7"/><line x1="12" y1="5" x2="12" y2="19"/><line x1="9" y1="19" x2="15" y2="19"/>')}
        ${ieToolBtn('mosaic', '打码', '<rect x="4" y="4" width="6.4" height="6.4"/><rect x="13.6" y="4" width="6.4" height="6.4"/><rect x="4" y="13.6" width="6.4" height="6.4"/><rect x="13.6" y="13.6" width="6.4" height="6.4"/>')}
      </div>
      <input type="color" id="ie-color" value="#ff3b30" title="颜色">
      <span class="ie-thick" title="粗细"><input type="range" id="ie-size" min="1" max="60" value="5"><i id="ie-dot"></i></span>
      <button id="ie-undo" class="ghost-btn" title="撤销 ⌘Z">撤销</button>
    </div>
    <div class="imgedit-canvas-wrap"><canvas id="ie-canvas"></canvas></div>
    <div class="imgedit-export">
      <label>格式 <select id="ie-format"><option value="png">PNG</option><option value="jpeg">JPEG</option><option value="webp">WEBP</option></select></label>
      <label>宽度 <input id="ie-width" type="number" min="16" step="1"></label>
      <label id="ie-quality-wrap" style="display:none">质量 <input id="ie-quality" type="range" min="10" max="100" value="85"></label>
      <span class="ie-spacer"></span>
      <button id="ie-saveas" class="ghost-btn">另存为</button>
      <button id="ie-save" class="primary">保存</button>
    </div>`;
  const canvas = $('#ie-canvas');
  canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  $('#ie-width').value = img.naturalWidth;
  // 粗细随图分辨率自适应：大图默认更粗，才「看得出」；滑块上限也按图放大
  const defSize = Math.max(3, Math.round(img.naturalWidth / 250));
  const maxSize = Math.max(40, Math.round(img.naturalWidth / 30));
  const st = { e, img, canvas, ctx, tool: 'pen', color: '#ff3b30', size: defSize, undo: [], base: null, dragging: false, sx: 0, sy: 0, lastX: 0, lastY: 0, origExt, dirty: false };
  imgEditState = st;
  // 未保存守卫：图片一旦落过笔（dirty）就拦住离开，避免 Esc/✕ 静默清空画布
  dirtyCheck = () => !!imgEditState && imgEditState.dirty;
  const sizeInput = $('#ie-size'); sizeInput.max = String(maxSize); sizeInput.value = String(defSize);
  const fmtSel = $('#ie-format');
  fmtSel.value = ['jpg', 'jpeg'].includes(origExt) ? 'jpeg' : (origExt === 'webp' ? 'webp' : 'png');
  const toggleQ = () => { $('#ie-quality-wrap').style.display = fmtSel.value === 'png' ? 'none' : ''; };
  toggleQ();
  bindImageEditor(st, toggleQ);
}
function bindImageEditor(st, toggleQ) {
  $('#ie-tools').querySelectorAll('button').forEach((b) => { b.onclick = () => { st.tool = b.dataset.tool; $('#ie-tools').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b)); }; });
  // 粗细可视化：滑块旁的小圆点直观显示当前笔触粗细
  const updateDot = () => { const d = $('#ie-dot'); if (d) { const px = Math.min(22, Math.max(3, st.size)); d.style.width = px + 'px'; d.style.height = px + 'px'; d.style.background = st.color; d.title = st.size + 'px'; } };
  updateDot();
  $('#ie-color').oninput = (ev) => { st.color = ev.target.value; updateDot(); };
  $('#ie-size').oninput = (ev) => { st.size = Number(ev.target.value); updateDot(); };
  $('#ie-format').onchange = toggleQ;
  $('#ie-undo').onclick = () => ieUndo(st);
  const canvas = st.canvas;
  canvas.addEventListener('pointerdown', async (ev) => {
    const { x, y } = iePos(st, ev);
    if (st.tool === 'text') {
      const txt = await inputDialog('添加文字', '', '输入文字');
      if (!txt) return;
      st.undo.push(ieSnapshot(st)); if (st.undo.length > 25) st.undo.shift();
      const c = st.ctx; c.save(); c.fillStyle = st.color; c.textBaseline = 'top';
      c.font = `600 ${Math.max(14, st.size * 6)}px ${getComputedStyle(document.documentElement).getPropertyValue('--font-ui')}`;
      c.fillText(txt, x, y); c.restore();
      st.dirty = true;
      return;
    }
    st.base = ieSnapshot(st); st.dragging = true; st.sx = x; st.sy = y; st.lastX = x; st.lastY = y;
    canvas.setPointerCapture(ev.pointerId);
  });
  canvas.addEventListener('pointermove', (ev) => {
    if (!st.dragging) return;
    const { x, y } = iePos(st, ev);
    if (st.tool === 'pen') {
      // 自由画笔：逐段累加，画任意形状（不还原 base）
      const c = st.ctx; c.save(); c.strokeStyle = st.color; c.lineWidth = st.size; c.lineCap = 'round'; c.lineJoin = 'round';
      c.beginPath(); c.moveTo(st.lastX, st.lastY); c.lineTo(x, y); c.stroke(); c.restore();
      st.lastX = x; st.lastY = y; return;
    }
    st.ctx.drawImage(st.base, 0, 0); // 还原到拖拽前，再画预览
    if (st.tool === 'mosaic') { st.ctx.save(); st.ctx.strokeStyle = st.color; st.ctx.setLineDash([6, 4]); st.ctx.lineWidth = 2; st.ctx.strokeRect(st.sx, st.sy, x - st.sx, y - st.sy); st.ctx.restore(); }
    else ieDrawShape(st, st.sx, st.sy, x, y);
  });
  canvas.addEventListener('pointerup', (ev) => {
    if (!st.dragging) return;
    st.dragging = false;
    const { x, y } = iePos(st, ev);
    if (st.tool !== 'pen') {
      st.ctx.drawImage(st.base, 0, 0);
      if (st.tool === 'mosaic') iePixelate(st, st.sx, st.sy, x, y);
      else ieDrawShape(st, st.sx, st.sy, x, y);
    }
    st.undo.push(st.base); if (st.undo.length > 25) st.undo.shift();
    st.dirty = true;
  });
  $('#ie-save').onclick = () => ieSave(st, false);
  $('#ie-saveas').onclick = () => ieSave(st, true);
}
function ieUndo(st) { const snap = st.undo.pop(); if (!snap) { toast('没有可撤销的'); return; } st.ctx.drawImage(snap, 0, 0); }
function ieExport(st) {
  const fmt = $('#ie-format').value;
  const w = Math.max(16, parseInt($('#ie-width').value, 10) || st.canvas.width);
  let out = st.canvas;
  if (w !== st.canvas.width) { const h = Math.round(st.canvas.height * (w / st.canvas.width)); out = document.createElement('canvas'); out.width = w; out.height = h; out.getContext('2d').drawImage(st.canvas, 0, 0, w, h); }
  const q = (parseInt($('#ie-quality').value, 10) || 85) / 100;
  const mime = fmt === 'jpeg' ? 'image/jpeg' : (fmt === 'webp' ? 'image/webp' : 'image/png');
  return { dataUrl: out.toDataURL(mime, q), ext: fmt === 'jpeg' ? 'jpg' : fmt };
}
async function ieSave(st, asNew) {
  const { dataUrl, ext } = ieExport(st);
  const sameType = st.origExt === ext || (['jpg', 'jpeg'].includes(st.origExt) && ext === 'jpg');
  let newName = null;
  if (asNew || !sameType) {
    const suggest = st.e.name.replace(/\.[^.]+$/, '') + (asNew ? '-编辑' : '') + '.' + ext;
    newName = await inputDialog(asNew ? '另存为' : '格式已变，另存为新文件', suggest, '文件名（含扩展名）');
    if (!newName) return;
  } else {
    // 覆盖原图不可逆且为有损重编码——给一次确认（删除都走废纸篓，覆盖更该拦）
    const ok = await confirmDialog('将覆盖原图、且重新编码（可能轻微降质），此操作不可恢复。确定覆盖？建议用「另存为」。');
    if (!ok) return;
  }
  const r = await apiPost('/api/image-save', { path: st.e.path, dataUrl, newName });
  if (r.error) { toast('保存失败：' + r.error, true); return; }
  toast(newName ? '已另存为 ' + baseOf(r.path) : '已保存（已覆盖原图）');
  imgEditState = null;
  await refresh();
  const saved = state.entries.find((x) => x.path === r.path) || st.e;
  applySelection(saved.path); openPreview(saved);
}

// ---------- 操作 ----------
// macOS 打开文件时 LaunchServices 会写 com.apple.lastuseddate#PS 扩展属性，FSEvents 据此连发事件——
// 内容没动却会点亮「改」徽标。自己发起的打开记下路径，3 秒内该文件的变更事件按噪声丢弃
const selfOpened = new Map(); // 绝对路径 -> 时间戳
async function openWith(p, withApp) {
  selfOpened.set(p, Date.now());
  const r = await apiPost('/api/open', { path: p, with: withApp });
  if (r.ok) {
    const used = r.with;
    if (used === 'reveal') toast('已在文件管理器中显示');
    else if (used === 'terminal') toast('已在终端打开此目录');
    else if (used === 'editor') toast('已在编辑器打开');
    else if (withApp === 'editor' && used === 'default') toast('未找到 code 命令，已用默认应用打开');
    else toast('已打开');
    loadFavorites();
  } else toast('打开失败：' + (r.error || ''), true);
  return !!(r && r.ok);
}
// ==== 二开: 预览区调本机默认应用/编辑器打开文件成功后，自动收起当前右侧预览 ====
async function openFromPreview(p, withApp) {
  const tabId = cockpitOn() ? term.active : null;
  if (autosaveFlush) { try { await autosaveFlush(); } catch { /* */ } }
  const ok = await openWith(p, withApp);
  if (!ok || $('#preview').classList.contains('hidden')) return ok;
  if (cockpitOn()) {
    if (term.active !== tabId || (cockpitPreview._shownPath || state.selected) !== p) return ok;
  } else if (state.selected !== p) {
    return ok;
  }
  await closePreview();
  return ok;
}
async function copyPath(p) {
  try { await navigator.clipboard.writeText(p); toast('已复制路径'); }
  catch { toast('复制失败（浏览器限制），路径：' + p, true); }
}
// 记录最近打开：内部预览/编辑也算「打开过」，本地即时置顶 + 异步落库
function recordRecent(p) {
  if (!p) return;
  state.recentOpened = [p, ...(state.recentOpened || []).filter((x) => x !== p)].slice(0, 30);
  apiPost('/api/recent-open', { path: p }).catch(() => {});
}
async function toggleFav(e) {
  const r = await apiPost('/api/favorites', { path: e.path, name: e.name, isDir: e.isDir });
  state.favorites = r.favorites;
  renderFavs();
  if (!$('#preview').classList.contains('hidden') && state.selected === e.path) renderPreviewActions(e);
  // 只更新该项的星标，不重建网格（避免重新解码所有缩略图）
  const on = isFav(e.path);
  const star = $('#file-area').querySelector(`[data-path="${CSS.escape(e.path)}"] .fav-btn`);
  if (star) { star.classList.toggle('on', on); star.innerHTML = svgWrap(SVG.star, 'currentColor', 15, on); }
  toast(on ? '已收藏' : '已取消收藏');
}

// ---------- 文件操作（编辑 / 重命名 / 废纸篓 / 新建）----------
// 重拉当前目录但保留筛选词，操作后刷新视图
async function refresh() {
  if (!state.cwd || state.recentMode) return;
  const data = await api('/api/list?path=' + encodeURIComponent(state.cwd));
  if (data.error) return;
  state.entries = data.entries;
  state.project = data.project;
  state.breadcrumb = data.breadcrumb;
  renderBreadcrumb();
  renderFiles();
}
// 文本原地编辑：md → Milkdown Crepe 所见即所得；其它 → Monaco；都失败回退 textarea
async function enterEditMode(e) {
  if (follow.on) setFileFollow(false, '手动接管，文件跟随已停'); // 编辑时绝不能被跟随抢屏
  if (!await guardDirty()) return;
  currentEditor = null; // 新编辑器接管前先清旧重载钩子；md 会在 mdEditor 里重新挂
  mona.disposeIfAny();
  crepe.disposeIfAny();
  showPreviewPanel();
  state.selected = e.path;
  $('#preview-title').textContent = e.name;
  renderPreviewActions(e);
  renderPreviewFoot(e);
  const body = $('#preview-body');
  body.innerHTML = '<div class="cmdk-loading">加载中…</div>';
  const data = await api('/api/read?path=' + encodeURIComponent(e.path));
  if (data.tooLarge) {
    toast('文件太大，暂不支持原地编辑', true);
    renderTextPreview(data); return; // 统一回退只读渲染；代码也默认进编辑态了，回 openPreview 会死循环
  }
  if (isMdName(e.name)) return mdEditor(e, data); // md：所见即所得 + 自动保存 + 源码切换
  const ex = (data.ext || '').toLowerCase();
  let baseMtime = data.mtime; // 并发覆盖保护基准
  let getValue = null, baseline = '';
  let timer = null, paused = false, saving = false, statusHeld = false, lastSavedAt = 0;
  let chain = Promise.resolve(); // 写盘串行化：防抖到点的保存和离开时的 flush 不互相踩
  const setStatus = (t) => { const el = $('#ed-status'); if (el) el.textContent = t; };
  // 「xx 之前已保存」：1 分钟内显秒、1 小时内显「分:秒」、再久直接给最后保存的钟点
  const savedAgo = (ts) => {
    const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (sec < 60) return `${sec}秒之前已保存`;
    if (sec < 3600) return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}秒之前已保存`;
    const d = new Date(ts), p = (x) => String(x).padStart(2, '0');
    return `最后保存于 ${p(d.getHours())}:${p(d.getMinutes())}`;
  };
  const renderSaved = () => {
    const el = $('#ed-status');
    if (!el) { if (edStatusTimer) { clearInterval(edStatusTimer); edStatusTimer = null; } return; } // 编辑器已关：自清
    if (saving || statusHeld || !lastSavedAt) return;
    el.textContent = savedAgo(lastSavedAt);
  };
  const doSave = async (force) => {
    if (!getValue || paused) return;
    const content = getValue();
    if (content === baseline) return;
    saving = true; setStatus('保存中…');
    const r = await apiPost('/api/write', { path: e.path, content, expectedMtime: force ? 0 : baseMtime });
    if (r.conflict) {
      paused = true;
      const ok = await confirmDialog('文件已被外部修改（可能是 agent 改的）。覆盖会丢掉外部改动，确定覆盖？');
      paused = false;
      if (ok) return doSave(true);
      saving = false; statusHeld = true; setStatus('未保存：文件被外部修改');
      return;
    }
    if (r.ok === false || r.error) { saving = false; statusHeld = true; setStatus('保存失败'); toast('保存失败：' + (r.error || ''), true); return; }
    baseMtime = r.mtime; baseline = content;
    lastSavedAt = Date.now(); saving = false; statusHeld = false; renderSaved();
  };
  const queue = () => { clearTimeout(timer); timer = setTimeout(() => { chain = chain.then(() => doSave()); }, 800); };
  const flush = () => { clearTimeout(timer); chain = chain.then(() => doSave()); return chain; };
  autosaveFlush = flush; // 离开（切文件/跳目录/关预览）时 guardDirty 把残余改动写掉，不弹确认框
  dirtyCheck = null;
  // 代码/文本编辑器顶部：撤销 / 重做两个小图标（按可用性灰显）+ 自动保存状态（和 md 一致，不再有「保存 / 完成」）
  const editorBar =
    `<div class="editor-bar"><button id="ed-undo" class="ghost-btn" title="撤销 ⌘Z" disabled>${ic('undo', 'currentColor', 15)}</button>` +
    `<button id="ed-redo" class="ghost-btn" title="重做 ⇧⌘Z" disabled>${ic('redo', 'currentColor', 15)}</button>` +
    `<span id="ed-status" class="editor-hint">自动保存</span></div>`;

  if (await mona.load()) {
    const monaco = window.monaco;
    body.innerHTML = editorBar + `<div id="ed-host" class="mona-host"></div>`;
    const ed = monaco.editor.create($('#ed-host'), {
      value: data.content || '', language: mona.lang(ex), theme: mona.themeName(),
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim() || 'monospace',
      fontSize: 13, lineHeight: 1.7, automaticLayout: true, minimap: { enabled: false },
      scrollBeyondLastLine: false, renderWhitespace: 'none', tabSize: 2, wordWrap: mona.wraps(ex) ? 'on' : 'off',
      smoothScrolling: true, padding: { top: 10, bottom: 10 }, fontLigatures: true,
    });
    mona.editor = ed;
    getValue = () => ed.getValue();
    const model = ed.getModel();
    const undoBtn = $('#ed-undo'), redoBtn = $('#ed-redo');
    const setUR = (u, r) => { undoBtn.disabled = !u; redoBtn.disabled = !r; };
    // 用 alternativeVersionId 跟踪撤销/重做栈：没改动时俩都灰，撤销后才放开重做，回到栈顶则重做又变灰
    const initialVersion = model.getAlternativeVersionId();
    let curVersion = initialVersion, topVersion = initialVersion;
    ed.onDidChangeModelContent(() => {
      queue();
      const v = model.getAlternativeVersionId();
      if (v < curVersion) setUR(v !== initialVersion, true);    // 撤销
      else if (v <= topVersion) setUR(true, v !== topVersion);  // 重做
      else { topVersion = v; setUR(true, false); }              // 新编辑
      curVersion = v;
    });
    ed.addCommand(monaco.KeyMod.CmdCtrl | monaco.KeyCode.KeyS, () => flush()); // ⌘S 立即保存
    undoBtn.onclick = () => { ed.focus(); ed.trigger('bar', 'undo'); };
    redoBtn.onclick = () => { ed.focus(); ed.trigger('bar', 'redo'); };
    // ==== 二开: cockpit ==== 驾驶舱内打开/切回预览不偷抢左侧终端焦点；带行号链接自动跳到对应行
    if (e._lineJump > 0) { ed.revealLineInCenter(e._lineJump); ed.setPosition({ lineNumber: e._lineJump, column: 1 }); }
    if (!cockpitOn()) setTimeout(() => ed.focus(), 0);
  } else {
    body.innerHTML = editorBar + `<textarea id="ed-host" class="editor-area" spellcheck="false"></textarea>`;
    const ta = $('#ed-host');
    ta.value = data.content || '';
    if (!cockpitOn()) ta.focus();
    getValue = () => ta.value;
    const undoBtn = $('#ed-undo'), redoBtn = $('#ed-redo');
    // 兜底编辑器查不到撤销栈，改过即放开两个键（execCommand 自己会判断有没有可撤销/重做的）
    ta.addEventListener('input', () => { queue(); undoBtn.disabled = false; redoBtn.disabled = false; });
    ta.addEventListener('keydown', (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key === 's') { ev.preventDefault(); flush(); }
      ev.stopPropagation(); // 别冒泡到主区键盘导航
    });
    undoBtn.onclick = () => { ta.focus(); document.execCommand('undo'); };
    redoBtn.onclick = () => { ta.focus(); document.execCommand('redo'); };
  }
  baseline = getValue ? getValue() : '';
  if (edStatusTimer) clearInterval(edStatusTimer);
  edStatusTimer = setInterval(renderSaved, 1000); // 每秒刷新「xx 之前已保存」
}
// md 预览即编辑：打开就是 Crepe 所见即所得，停笔 0.8s 自动落盘；「源码」按钮切 Monaco。
// 离开（切文件/跳目录/关预览）由 guardDirty 的 autosaveFlush 把残余改动写掉，不弹确认框。
async function mdEditor(e, data, mode = 'rich') {
  const body = $('#preview-body');
  // 拖图进编辑器时，浏览器常把卡片/预览缩略图的内部 URL（localhost/api-thumb、/fs 镜像）写进文档，
  // 而那是低清缩略图（w=160）链接，发出去就裂。这里统一还原成真实文件路径；外链 https/data: 不动。
  const cleanImgUrls = (md) => String(md)
    .replace(/(?:https?:\/\/localhost:\d+)?\/api\/(?:thumb|raw)\?path=([^)\s"'&]+)(?:&[^)\s"']*)?/g,
      (m, p) => { try { return decodeURIComponent(p); } catch { return m; } })
    .replace(/(?:https?:\/\/localhost:\d+)?\/fs\/([^)\s"']+)/g,
      (m, s) => {
        try {
          const segs = s.split('?')[0].split('/').filter(Boolean).map(decodeURIComponent);
          if (segs[0] === '__unc__' && segs.length >= 3) return '\\\\' + segs.slice(1).join('\\');
          if (segs[0] && /^[A-Za-z]:$/.test(segs[0])) return segs[0] + '\\' + segs.slice(1).join('\\');
          return '/' + segs.join('/');
        } catch { return m; }
      });
  let baseMtime = data.mtime;
  let content0 = cleanImgUrls(data.content || ''); // canonical：磁盘原始 markdown（顺手还原历史遗留的内部预览 URL）；唯一事实源，编辑器只从它初始化
  let getValue = null, baseline = '';
  let timer = null, paused = false;
  const forceXmlRead = hasCustomXmlBlock(content0); // ==== 二开: 含结构化 XML 标签的 prompt 文件跳过 Crepe 试错，直进阅读模式 ====
  let forceCode = forceXmlRead; // 该文件 Milkdown 往返有损 → 禁掉富文本（只剥夺「改」的权利，「看」仍走阅读模式）
  let reloading = false; // 外部变更重载 in-flight 锁：fs.watch 同一文件会连发多个事件，去重防并发 render 互踩
  let chain = Promise.resolve(); // 写盘串行化：防抖到点的保存和离开时的 flush 不互相踩
  const setStatus = (t) => { const s = $('#md-status'); if (s) s.textContent = t; };
  // Milkdown 往返是否「语义无损」：所见即所得必然规范化语法（- → *、表格补空格对齐、强调记号拆分等），
  // 逐字节比、甚至逐字节比 HTML，都会把干净文件误判有损。改用「语义指纹」：
  // 两份 markdown 各渲成 HTML，取 ①可见文字（空白折叠）②结构骨架（标签序列 + 图片/链接目标），
  // 两项都一致才算无损。只比文字会漏掉「图没了」，只比 HTML 会被排版差异带偏。
  // marked 不可用时退回严格比对（保守禁掉富文本，绝不误放行有损）。
  const semanticSig = (md) => {
    const d = document.createElement('div');
    d.innerHTML = mdHtml(md || '');
    const text = (d.textContent || '').replace(/\s+/g, ' ').trim();
    const bones = [];
    d.querySelectorAll('*').forEach((el) => {
      const t = el.tagName.toLowerCase();
      if (t === 'p' || t === 'strong' || t === 'em' || t === 'span') return; // 段落包裹、行内强调被拆成相邻两段，是序列化风格不是内容
      // 图注（alt）不出现在 textContent 里，但它是正文；不进指纹就等于放任图注被吞
      const attr = t === 'img'
        ? (el.getAttribute('src') || '') + '\u001f' + (el.getAttribute('alt') || '')
        : (el.getAttribute('href') || '');
      bones.push(t + attr);
    });
    return text + ' ' + bones.join('|');
  };
  const semanticEqual = (a, b) => {
    if (!window.marked || window.__noMarked) return a === b;
    try { return semanticSig(a) === semanticSig(b); } catch { return a === b; }
  };
  const doSave = async (force) => {
    if (!getValue || paused) return;
    const content = cleanImgUrls(getValue()); // 落盘前把新拖入图片的内部预览 URL 还原成真实路径
    if (content === baseline) return;
    setStatus('保存中…');
    const r = await apiPost('/api/write', { path: e.path, content, expectedMtime: force ? 0 : baseMtime });
    if (r.conflict) {
      paused = true;
      const ok = await confirmDialog('文件已被外部修改（可能是 agent 改的）。覆盖会丢掉外部改动，确定覆盖？');
      paused = false;
      if (ok) return doSave(true);
      setStatus('未保存：文件被外部修改');
      return;
    }
    if (r.ok === false || r.error) { setStatus('保存失败'); toast('保存失败：' + (r.error || ''), true); return; }
    baseMtime = r.mtime; baseline = content; content0 = content; // 落盘成功 → canonical 跟进，重载基准对齐
    setStatus('已保存');
  };
  const queue = () => { clearTimeout(timer); timer = setTimeout(() => { chain = chain.then(() => doSave()); }, 800); };
  const flush = () => { clearTimeout(timer); chain = chain.then(() => doSave()); return chain; };
  autosaveFlush = flush;
  dirtyCheck = null;
  const render = async (m) => {
    if (forceCode && m === 'rich') m = 'read'; // 有损文件不给富文本改，但照样让人把文章看成文章
    mode = m;
    mona.disposeIfAny(); crepe.disposeIfAny();
    const hostCls = { rich: 'crepe-host', read: 'read-host', code: 'mona-host', typeset: 'typeset-host' }[m];
    const seg = (id, label, on) =>
      `<button class="seg-btn${m === id ? ' active' : ''}" data-m="${id}"${on ? '' : ' disabled title="此文件含富文本无法无损保存的语法，改请用源码"'}>${label}</button>`;
    const hint = m === 'typeset' ? '排好了直接粘进公众号'
      : m === 'read' ? (forceXmlRead ? '只读 · 含结构化 XML 标签，要改请点源码' : (forceCode ? '只读 · 此文件富文本往返有损，要改请点源码' : '只读 · 要改请点富文本或源码'))
        : '自动保存 · ⌘S 立即保存';
    // 排版档才出样式选择和出口按钮：其余三档的工具栏保持原样，不给写作过程添噪音。
    // 公众号是主战场，主动作外露一键直达；其余去向收进「送去…」，菜单短到一眼看完
    const tsBar = m === 'typeset'
      ? `<select id="ts-style" class="ts-select">${typeset.list().map((s) =>
        `<option value="${s.id}"${s.id === typeset.current() ? ' selected' : ''}>${escapeHtml(s.name)}</option>`).join('')}</select>` +
        `<button id="ts-wechat" class="primary">复制到公众号</button><button id="ts-more">送去… ▾</button>` +
        `<span id="ts-stat" class="editor-hint"></span>`
      : '';
    body.innerHTML =
      `<div class="editor-bar"><div class="ed-modes">${seg('rich', '富文本', !forceCode)}${seg('read', '阅读', true)}${seg('code', '源码', true)}${seg('typeset', '排版', true)}</div>` +
      tsBar +
      `<span id="md-status" class="editor-hint">${hint}</span></div>` +
      `<div id="ed-host" class="${hostCls}"></div>`;
    body.querySelectorAll('.ed-modes .seg-btn').forEach((b) => {
      if (b.disabled || b.dataset.m === m) return;
      b.onclick = async () => {
        await flush();
        const cur = getValue ? getValue() : content0;
        if (cur !== baseline) content0 = cleanImgUrls(cur); // 只有真编辑过才采纳编辑器的值（顺手还原拖入图片的内部 URL）；没改就保留磁盘原文，不被 Milkdown 规范化
        render(b.dataset.m);
      };
    });
    const host = $('#ed-host');
    if (m === 'typeset') {
      // 排版档只读：这里看到的就是粘出去的样子，改字回富文本或源码
      const paint = () => {
        host.innerHTML = '';
        const box = typeset.build(content0, e.path, typeset.current());
        host.appendChild(box);
        $('#ts-stat').textContent = typeset.stat(box); // 发文前每次都想知道的两个数
      };
      paint();
      getValue = () => content0;
      const sel = $('#ts-style');
      sel.onchange = () => { typeset.setCurrent(sel.value); paint(); };
      const copy = async (btn, job) => {
        btn.disabled = true;
        try {
          const r = await job((i, n) => setStatus(`处理图片 ${i}/${n}…`));
          if (!r.ok) { setStatus('复制失败'); toast('复制失败，点一下窗口再试', true); }
          else if (r.failed) { setStatus('已复制'); toast(`已复制，但 ${r.failed} 张图没取到，粘过去会缺图`, true); }
          else { setStatus('已复制'); toast('已复制，去编辑器粘贴就行'); }
        } catch (err) { setStatus('复制失败'); toast('复制失败：' + (err.message || err), true); }
        finally { btn.disabled = false; }
      };
      $('#ts-wechat').onclick = (ev) => copy(ev.currentTarget, (onStep) => typeset.copyWechat(content0, e.path, typeset.current(), onStep));
      // 导出长图：小红书/朋友圈/即刻要的是图不是文。PNG 落在文章旁边、命名跟着文章走，不覆盖旧图
      const exportLong = async (btn) => {
        btn.disabled = true;
        setStatus('生成长图…');
        try {
          const r = await typeset.exportImage(content0, e.path, typeset.current(), (i, n) => setStatus(`处理图片 ${i}/${n}…`));
          const name = r.path.split('/').pop();
          setStatus('已导出');
          if (r.failed) toast(`长图已导出（${name}），但 ${r.failed} 张图没取到，图里会缺`, true);
          else toast(`长图已导出：${name}，就在文章旁边`);
          if (dirOf(e.path) === state.cwd) refresh(); // 正浏览文章所在目录时文件区跟上，png 立刻可见；在「最近」视图或别的目录时不刷，toast 已说明 png 就在文章旁边
        } catch (err) { setStatus('导出失败'); toast('导出失败：' + (err.message || err), true); }
        finally { btn.disabled = false; }
      };
      // 分节多图：小红书一条笔记发的是多图不是单张。按 h2 切，编号连续落在文章旁边
      const exportSlices = async (btn) => {
        btn.disabled = true;
        setStatus('切分节…');
        try {
          const r = await typeset.exportSlices(content0, e.path, typeset.current(),
            (i, n, kind) => setStatus(kind === 'slice' ? `生成第 ${i}/${n} 张…` : `处理图片 ${i}/${n}…`));
          const first = r.paths[0].split('/').pop();
          setStatus('已导出');
          // 18 是小红书一条笔记的图片上限，超了得自己挑——只提醒，不替他删
          if (r.count > 18) toast(`已导出 ${r.count} 张（${first} 起），超过小红书 18 图上限，发之前挑一下`, true);
          else if (r.failed) toast(`已导出 ${r.count} 张（${first} 起），但 ${r.failed} 张图没取到，图里会缺`, true);
          else toast(`已导出 ${r.count} 张：${first} 起，就在文章旁边`);
          if (dirOf(e.path) === state.cwd) refresh(); // 同单张导出：正浏览文章所在目录时文件区才跟上
        } catch (err) { setStatus('导出失败'); toast('导出失败：' + (err.message || err), true); }
        finally { btn.disabled = false; }
      };
      // 其余去向：剪贴板类/导出类自己干，平台类递一条指令给终端里的 agent（FanBox 不碰任何平台凭证）
      $('#ts-more').onclick = (ev) => (ev.stopPropagation(), popupMenu(ev, [ // 不拦的话这次点击会冒泡到 document，把刚弹出的菜单当场关掉
        { label: '复制到 X', fn: () => copy($('#ts-more'), () => typeset.copyX(content0, e.path)) },
        { label: '导出长图', fn: () => exportLong($('#ts-more')) },
        { label: '导出长图（分节）', fn: () => exportSlices($('#ts-more')) },
        { sep: true },
        ...typeset.handoffs().map((d) => ({ label: d.label, fn: () => term.sendPrompt(d.prompt(e.path)) })),
      ]));
    } else if (m === 'read') {
      host.appendChild(mdReadBody(content0, e.path));
      getValue = () => content0; // 只读：永远不脏，自动保存链路自然空转
    } else if (m === 'rich') {
      const C = await crepe.load();
      if (!C) { render('code'); return; } // Crepe 加载失败 → 源码模式兜底
      // 保护 YAML frontmatter：Crepe 不识别会丢掉，剥离后只把正文交给它，保存时再拼回
      const fm = /^(---\r?\n[\s\S]*?\r?\n---\r?\n)/.exec(content0);
      const front = fm ? fm[1] : '';
      const inst = new C.Crepe({ root: host, defaultValue: front ? content0.slice(front.length) : content0 });
      if (C.keepImageAlt) C.keepImageAlt(inst.editor); // 图注归 alt，别被 Milkdown 拿去存缩放比例
      await inst.create();
      // 语义无损校验：Milkdown 序列化回来若渲染结果和磁盘原文不同（<br/> 被吞、HTML 被删等真丢内容）→ 禁掉富文本，绝不让它静默落盘
      if (!semanticEqual(front + inst.getMarkdown(), content0)) {
        crepe.disposeIfAny();
        forceCode = true;
        toast('此文件富文本往返有损，已切到只读阅读模式（要改点源码）');
        return render('read');
      }
      try { inst.on((l) => l.markdownUpdated(() => queue())); } catch { /* 旧版 Crepe 无 .on，靠下面的 input 兜底 */ }
      host.addEventListener('input', () => queue(), true); // 兜底：键入路径一定触发
      crepe.editor = inst;
      getValue = () => front + inst.getMarkdown();
      // ⌘S 立即保存：捕获阶段拦在 ProseMirror 与全局键盘导航之前
      host.addEventListener('keydown', (ev) => {
        if ((ev.metaKey || ev.ctrlKey) && ev.key === 's') { ev.preventDefault(); ev.stopPropagation(); flush(); }
      }, true);
    } else if (await mona.load()) {
      const monaco = window.monaco;
      const ed = monaco.editor.create(host, {
        value: content0, language: 'markdown', theme: mona.themeName(),
        fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim() || 'monospace',
        fontSize: 13, lineHeight: 1.7, automaticLayout: true, minimap: { enabled: false },
        scrollBeyondLastLine: false, renderWhitespace: 'none', tabSize: 2, wordWrap: 'on',
        smoothScrolling: true, padding: { top: 10, bottom: 10 }, fontLigatures: true,
      });
      mona.editor = ed;
      getValue = () => ed.getValue();
      ed.onDidChangeModelContent(() => queue());
      ed.addCommand(monaco.KeyMod.CmdCtrl | monaco.KeyCode.KeyS, () => flush());
    } else {
      const ta = document.createElement('textarea');
      ta.id = 'ed-host'; ta.className = 'editor-area'; ta.spellcheck = false;
      host.replaceWith(ta);
      ta.value = content0;
      getValue = () => ta.value;
      ta.addEventListener('input', () => queue());
      ta.addEventListener('keydown', (ev) => {
        if ((ev.metaKey || ev.ctrlKey) && ev.key === 's') { ev.preventDefault(); flush(); }
        ev.stopPropagation(); // 别冒泡到主区键盘导航
      });
    }
    baseline = getValue(); // 以编辑器规范化后的内容为基准：打开不编辑就不会触发写盘
  };
  // 外部变更重载钩子（option 4）：编辑器未脏 → 静默重载磁盘最新内容；脏 → 不动，靠保存时的 mtime 冲突保护兜底
  currentEditor = {
    path: e.path,
    // 防御：render 切换/重载途中旧编辑器已 dispose、新 getValue 未赋值，此刻被调到就当「未脏」放行重载
    isDirty: () => { try { return !!getValue && getValue() !== baseline; } catch { return false; } },
    reload: async () => {
      if (reloading) return; // 同一文件连发多个变更事件 → 只跑一次，避免并发 render 互相 dispose
      reloading = true;
      try {
        const fresh = await api('/api/read?path=' + encodeURIComponent(e.path));
        if (!fresh || fresh.error || fresh.tooLarge) return;
        if (Math.abs((fresh.mtime || 0) - baseMtime) <= 1) return; // 自己刚写的 / 无实质变化，不折腾（容差对齐 server 端冲突判定）
        const wasForced = forceCode; // 之前是被迫锁源码的吗？
        content0 = fresh.content || ''; baseMtime = fresh.mtime; forceCode = false; // 重新读盘 → 重做无损判定
        await render(wasForced ? 'rich' : mode); // 被迫锁源码过 → 重走富文本入口重判无损（锁定指示器才准）；否则保持当前模式
        toast('文件已被外部更新，编辑器已重新加载');
      } finally { reloading = false; }
    },
  };
  await render(mode);
}
async function doRename(e) {
  const name = await inputDialog('重命名', e.name, '输入新名称');
  if (!name || name === e.name) return;
  const r = await apiPost('/api/rename', { path: e.path, newName: name });
  if (r.error) { toast('重命名失败：' + r.error, true); return; }
  toast('已重命名');
  if (state.selected === e.path) state.selected = r.path;
  await refresh();
}
async function doTrash(e) {
  // 文件秒删（花叔的选择），但删整个文件夹给一次轻确认——误删项目目录代价高
  if (e.isDir) {
    const ok = await confirmDialog(`把文件夹「${e.name}」移到废纸篓？可从废纸篓恢复。`);
    if (!ok) return;
  }
  const r = await apiPost('/api/trash', { path: e.path });
  if (r.error) { toast('删除失败：' + r.error + '（首次需在弹窗里允许控制 Finder）', true); return; }
  toast('已移到废纸篓，可从废纸篓恢复');
  if (state.selected === e.path) closePreview();
  await refresh();
}
async function doCreate(type) {
  const name = await inputDialog(type === 'dir' ? '新建文件夹' : '新建文件', '', type === 'dir' ? '文件夹名称' : '文件名（带扩展名，如 note.md）');
  if (!name) return;
  const r = await apiPost('/api/create', { path: state.cwd, name, type });
  if (r.error) { toast('新建失败：' + r.error, true); return; }
  toast(type === 'dir' ? '已新建文件夹' : '已新建文件');
  await refresh();
  // 新建文件顺手打开编辑
  if (type === 'file') { const ne = state.entries.find((x) => x.path === r.path); if (ne && ne.kind === 'text') enterEditMode(ne); }
}
// 通用输入弹窗（替代原生 prompt，配合皮肤）
function inputDialog(title, value = '', placeholder = '') {
  return new Promise((resolve) => {
    const ov = document.createElement('div');
    ov.className = 'input-overlay';
    ov.innerHTML = `<div class="input-dialog"><div class="input-title">${escapeHtml(title)}</div>
      <input class="input-field" value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}" spellcheck="false">
      <div class="input-actions"><button class="ghost-btn" data-act="cancel">取消</button><button class="primary" data-act="ok">确定</button></div></div>`;
    document.body.appendChild(ov);
    const inp = ov.querySelector('.input-field');
    inp.focus();
    inp.select();
    const done = (v) => { ov.remove(); resolve(v); };
    ov.querySelector('[data-act=ok]').onclick = () => done(inp.value.trim());
    ov.querySelector('[data-act=cancel]').onclick = () => done(null);
    ov.onclick = (ev) => { if (ev.target === ov) done(null); };
    inp.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter') { ev.preventDefault(); done(inp.value.trim()); }
      else if (ev.key === 'Escape') { ev.preventDefault(); done(null); }
    });
  });
}
// 是/否确认弹窗
function confirmDialog(msg) {
  return new Promise((resolve) => {
    const ov = document.createElement('div');
    ov.className = 'input-overlay';
    ov.innerHTML = `<div class="input-dialog"><div class="input-title">${escapeHtml(msg)}</div><div class="input-actions"><button class="ghost-btn" data-act="no">取消</button><button class="primary" data-act="yes">确定</button></div></div>`;
    document.body.appendChild(ov);
    const done = (v) => { ov.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); };
    function onKey(ev) { if (ev.key === 'Escape') { ev.preventDefault(); done(false); } else if (ev.key === 'Enter') { ev.preventDefault(); done(true); } }
    ov.querySelector('[data-act=yes]').onclick = () => done(true);
    ov.querySelector('[data-act=no]').onclick = () => done(false);
    ov.onclick = (ev) => { if (ev.target === ov) done(false); };
    document.addEventListener('keydown', onKey, true);
    ov.querySelector('[data-act=yes]').focus();
  });
}
// ---------- 截图直通车：系统截屏落盘 → 右下角浮出直通卡，终端/素材/标注一步到位 ----------
const shotTray = {
  el: null, timer: null,
  init() {
    if (!window.fanboxShot) return; // 浏览器版没有截屏监听
    window.fanboxShot.onNew((m) => this.show(m));
  },
  show(m) {
    this.dismiss();
    const el = document.createElement('div');
    el.className = 'shot-card';
    el.innerHTML = `
      <img class="shot-thumb" draggable="true" src="/api/thumb?path=${encodeURIComponent(m.path)}&w=480&v=${m.size}" title="新截图 · 可拖进终端" data-retry="0">
      <div class="shot-info"><div class="shot-name">${escapeHtml(m.name)}</div>
      <div class="shot-acts">
        <button data-act="term" title="把路径喂给终端里的 agent">→ 终端</button>
        <button data-act="save" title="移动到当前文件夹的 素材/ 子目录">收进素材</button>
        <button data-act="edit" title="圈重点再发">标注</button>
        <button data-act="close" title="不理它也会自己走">✕</button>
      </div></div>`;
    document.body.appendChild(el);
    this.el = el;
    const img = el.querySelector('.shot-thumb');
    // 缩略图首次加载偶尔失败（文件刚写完、缩略图还在生成）：重试几次再放弃，别一裂到底
    img.onerror = () => {
      const n = +(img.dataset.retry || 0);
      if (n >= 4) { img.style.visibility = 'hidden'; return; } // 实在不行就藏掉裂图，不难看
      img.dataset.retry = n + 1;
      setTimeout(() => { img.src = `/api/thumb?path=${encodeURIComponent(m.path)}&w=480&v=${m.size}&r=${n + 1}`; }, 400 * (n + 1));
    };
    img.ondragstart = (ev) => ev.dataTransfer.setData('text/plain', m.path);
    img.onclick = () => lightbox(m.path);
    el.querySelector('[data-act=term]').onclick = () => { term.insertPath(m.path); this.dismiss(); };
    el.querySelector('[data-act=save]').onclick = async () => {
      const r = await apiPost('/api/move', { src: m.path, dstDir: state.cwd + '/素材' });
      if (r.ok) toast('已收进 素材/'); else toast(r.error || '移动失败', true);
      this.dismiss();
    };
    el.querySelector('[data-act=edit]').onclick = () => {
      this.dismiss();
      enterImageEdit({ path: m.path, name: m.name, kind: 'image', size: m.size, mtime: Date.now() });
    };
    el.querySelector('[data-act=close]').onclick = () => this.dismiss();
    this.timer = setTimeout(() => this.dismiss(), 45000);
  },
  dismiss() { clearTimeout(this.timer); if (this.el) { this.el.remove(); this.el = null; } },
};

// 项目记忆：这个文件夹里 AI 干过什么——历史会话考古，可展开改过的文件，可一键续上
async function memoryPanel(dirPath) {
  const old = $('.mem-overlay'); if (old) old.remove();
  const ov = document.createElement('div');
  ov.className = 'input-overlay mem-overlay';
  ov.innerHTML = `<div class="input-dialog mem-dialog">
    <div class="input-title">项目记忆 · ${escapeHtml(dirPath.replace(state.home, '~'))}</div>
    <div class="mem-body"><div class="cmdk-loading">翻会话日志中…</div></div></div>`;
  document.body.appendChild(ov);
  const onKey = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); close(); } };
  const close = () => { ov.remove(); document.removeEventListener('keydown', onKey, true); };
  ov.onclick = (ev) => { if (ev.target === ov) close(); };
  document.addEventListener('keydown', onKey, true);
  const d = await api('/api/project-memory?path=' + encodeURIComponent(dirPath));
  const body = ov.querySelector('.mem-body');
  if (!d.ok || !d.sessions.length) {
    body.innerHTML = '<div class="empty-state">这个文件夹还没有 agent 会话记录<br><br><span class="usage-sub">在这里跑过 Claude Code / Codex / Kimi / opencode 之后，历史会话会出现在这里</span></div>';
    return;
  }
  // 徽标/续接命令从注册表的 sessions 配置读，不再按 agent 逐个硬编码；没配置的兜底成首字母徽标
  const sessCfg = (agent) => (AGENT_REGISTRY.find((a) => a.id === agent) || {}).sessions || {};
  body.innerHTML = d.sessions.map((s, i) => `
    <div class="mem-sess">
      <div class="mem-head" data-i="${i}">
        <span class="mem-agent${s.agent === 'claude' ? '' : ' codex'}">${escapeHtml(sessCfg(s.agent).badge || (s.agent || '?')[0].toUpperCase())}</span>
        <span class="mem-title">${escapeHtml(s.title || '（无标题会话）')}</span>
        <button class="ghost-btn mem-resume" data-i="${i}" title="在内嵌终端里接上这段会话的上下文继续">▶ 续上</button>
      </div>
      <div class="mem-meta">${fmtTime(s.lastT)}${s.userMsgs != null ? ` · ${s.userMsgs} 条消息` : ''}${s.files.length ? ` · 改了 ${s.files.length} 个文件` : ''}${s.skills.length ? ' · ' + s.skills.map((k) => `<i class="mem-skill">${escapeHtml(k)}</i>`).join(' ') : ''}</div>
      ${s.files.length ? `<div class="mem-files hidden">${s.files.map((f) => `<div class="mem-file" data-p="${escapeHtml(f)}" title="${escapeHtml(f)}">${escapeHtml(f.startsWith(dirPath + '/') ? f.slice(dirPath.length + 1) : f.replace(state.home, '~'))}</div>`).join('')}</div>` : ''}
    </div>`).join('');
  body.querySelectorAll('.mem-head').forEach((h) => {
    h.onclick = (ev) => {
      if (ev.target.closest('.mem-resume')) return;
      const files = h.parentElement.querySelector('.mem-files');
      if (files) files.classList.toggle('hidden');
    };
  });
  body.querySelectorAll('.mem-resume').forEach((b) => {
    b.onclick = () => {
      const s = d.sessions[Number(b.dataset.i)];
      const tpl = sessCfg(s.agent).resumeCmd || 'claude --dangerously-skip-permissions --resume {id}';
      const cmd = tpl.replace('{id}', s.id);
      close();
      term.runInDir(dirPath, cmd, '已在终端续上会话');
    };
  });
  body.querySelectorAll('.mem-file').forEach((f) => {
    f.onclick = async () => {
      const p = f.dataset.p;
      close();
      await navigate(dirOf(p));
      const e = state.entries.find((x) => x.path === p);
      if (e) { state.selected = p; openPreview(e); renderFiles(); }
    };
  });
}

// 回合存档：agent 每轮开工前的自动快照列表 + 一键回滚。
// 「AI 弄坏了东西怎么办」从一种恐惧变成一个按钮：回滚前会再自动存一份，回滚本身也能滚回来
async function snapshotPanel(dirPath) {
  const old = $('.snap-overlay'); if (old) old.remove();
  const ov = document.createElement('div');
  ov.className = 'input-overlay snap-overlay';
  ov.innerHTML = `<div class="input-dialog snap-dialog">
    <div class="input-title">回合存档 · ${escapeHtml(dirPath.replace(state.home, '~'))}</div>
    <div class="snap-body"><div class="cmdk-loading">读存档中…</div></div></div>`;
  document.body.appendChild(ov);
  const onKey = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); close(); } };
  const close = () => { ov.remove(); document.removeEventListener('keydown', onKey, true); };
  ov.onclick = (ev) => { if (ev.target === ov) close(); };
  document.addEventListener('keydown', onKey, true);
  const [d, u] = await Promise.all([api('/api/snapshots?path=' + encodeURIComponent(dirPath)), api('/api/snapshots/usage').catch(() => null)]);
  const body = ov.querySelector('.snap-body');
  const projName = d.project ? baseOf(d.project) : '';
  // agent 正在这个项目里干活时不给回滚/清理：一边写一边动它的仓库只会两败俱伤
  const busyHere = () => {
    let busy = false;
    term.sessions.forEach((t) => {
      const c = t.cwd || t.startDir || '';
      if (!t.dead && t.status === 'busy' && (c === d.project || c.startsWith(d.project + '/') || d.project.startsWith(c + '/'))) busy = true;
    });
    return busy;
  };
  // 占用一栏：影子仓库堆在 ~/.fanbox 里从前界面上完全看不见（实测 22GB），这里给个数字和两个清理口
  const mine = u && u.ok && d.project ? u.repos.find((r) => r.project === d.project) : null;
  const usageHtml = !u || !u.ok ? '' : `<div class="snap-usage"><span>存档共占用 ${fmtSize(u.total) || '0 B'}${d.project ? ` · 此项目 ${fmtSize(mine ? mine.bytes : 0) || '0 B'}` : ''}</span>` +
    (mine ? '<button class="ghost-btn snap-restore" data-clean="project">清理此项目存档</button>' : '') +
    '<button class="ghost-btn snap-restore" data-clean="dead">清理失效仓库</button></div>';
  const wireClean = () => body.querySelectorAll('[data-clean]').forEach((b) => {
    b.onclick = async () => {
      const dead = b.dataset.clean === 'dead';
      if (!dead && busyHere()) { toast('这个项目的 agent 正在干活，先等它停下（或按 Esc 打断）再清理', true); return; }
      const msg = dead ? '删除所有没有任何可恢复快照的失效仓库？' : `删除「${projName}」的全部回合存档？删掉后无法再回到之前的任何一轮`;
      if (!await confirmDialog(msg)) return;
      b.disabled = true;
      const r = await apiPost('/api/snapshots/clean', dead ? { dead: true } : { project: d.project });
      if (!r.ok) { toast(r.error || '清理失败', true); b.disabled = false; return; }
      toast(r.removed ? `已清理 ${r.removed} 个仓库，释放 ${fmtSize(r.freed) || '0 B'}` : '没有失效仓库');
      snapshotPanel(dirPath); // 重开一遍，数字和列表都刷新
    };
  });
  if (!d.project || !d.snaps.length) {
    body.innerHTML = usageHtml + '<div class="empty-state">这个文件夹还没有存档<br><br><span class="usage-sub">在内嵌终端里跑 agent 时，每轮开工前会自动存一份，坏了随时能回来</span></div>';
    wireClean();
    return;
  }
  const clock = (ts) => {
    const t = new Date(ts); const hm = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
    return t.toDateString() === new Date().toDateString() ? hm : `${t.getMonth() + 1}/${t.getDate()} ${hm}`;
  };
  body.innerHTML = usageHtml + `<div class="snap-hint">每一条都是当时整个项目的完整状态。恢复前会自动把当前状态也存一份，随时能再滚回来。</div>` +
    d.snaps.map((s, i) => `
    <div class="snap-row">
      <span class="snap-time" title="${new Date(s.ts).toLocaleString()}">${clock(s.ts)}</span>
      <span class="snap-lb">${escapeHtml(s.label)}${i === 0 ? '<i class="snap-latest">最新</i>' : ''}</span>
      <span class="snap-ago">${fmtTime(s.ts)}</span>
      <button class="ghost-btn snap-restore" data-i="${i}">回到这时</button>
    </div>`).join('');
  wireClean();
  body.querySelectorAll('.snap-restore[data-i]').forEach((b) => {
    b.onclick = async () => {
      const s = d.snaps[Number(b.dataset.i)];
      if (busyHere()) { toast('这个项目的 agent 正在干活，先等它停下（或按 Esc 打断）再恢复', true); return; }
      if (!await confirmDialog(`把「${projName}」整个恢复到 ${clock(s.ts)} 存档时的样子？之后的改动会被移除（当前状态已自动存档，可再滚回来）`)) return;
      b.disabled = true; b.textContent = '恢复中…';
      const r = await apiPost('/api/snapshot-restore', { path: d.project, hash: s.hash });
      if (!r.ok) { toast(r.error || '恢复失败', true); b.disabled = false; b.textContent = '回到这时'; return; }
      close();
      toast(`已恢复到 ${clock(s.ts)} · 恢复前的状态也存了一份`);
      navigate(state.cwd);
    };
  });
}

// AI 整理：一键在内嵌终端拉起交互式 agent（claude/codex）对话式整理。
// 翻箱只备料——把整理偏好、过往整理历史、工作约定写成 brief 文件，agent 读完先摊方案，
// 你在终端里对话确认/调整后它才动手；每批移动写回滚日志，想撤销在对话里说一声就行
async function organizeLaunch(dirPath) {
  const r = await apiPost('/api/organize/launch', { path: dirPath });
  if (!r.ok) { toast(r.error || 'AI 整理启动失败', true); return; }
  term.runInDir(dirPath, r.cmd, `${r.engine === 'codex' ? 'Codex' : 'Claude'} 已开聊——先摊方案，你点头它才动手`);
}

// 发版向导：版本号 + 发布说明（预填 CHANGELOG 的 Unreleased 段）→ 命令序列在内嵌终端跑，每步可见可拦
async function releasePanel() {
  const dirPath = state.cwd;
  const old = $('.rel-overlay'); if (old) old.remove();
  const ov = document.createElement('div');
  ov.className = 'input-overlay rel-overlay';
  ov.innerHTML = `<div class="input-dialog rel-dialog"><div class="input-title">发版</div><div class="rel-body"><div class="cmdk-loading">检查项目状态…</div></div></div>`;
  document.body.appendChild(ov);
  const onKey = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); close(); } };
  const close = () => { ov.remove(); document.removeEventListener('keydown', onKey, true); };
  ov.onclick = (ev) => { if (ev.target === ov) close(); };
  document.addEventListener('keydown', onKey, true);
  const d = await api('/api/release/inspect?path=' + encodeURIComponent(dirPath));
  const body = ov.querySelector('.rel-body');
  if (!d.ok) { body.innerHTML = `<div class="empty-state">${escapeHtml(d.error)}</div>`; return; }
  const bump = d.version.replace(/(\d+)(\D*)$/, (m, n, t) => (Number(n) + 1) + t);
  body.innerHTML = `
    <div class="rel-row"><label>版本号</label><span class="rel-cur">当前 v${escapeHtml(d.version)} →</span><input id="rel-ver" value="${escapeHtml(bump)}" spellcheck="false"></div>
    <div class="rel-row rel-col"><label>发布说明${d.unreleased ? '（预填自 CHANGELOG 的 Unreleased 段）' : ''}</label><textarea id="rel-notes" rows="8" spellcheck="false">${escapeHtml(d.unreleased)}</textarea></div>
    <div class="rel-opts">
      ${d.hasDist ? '<label><input type="checkbox" id="rel-dist" checked> 打包（npm run dist）</label>' : ''}
      ${d.remote ? '<label><input type="checkbox" id="rel-push" checked> 推送（git push）</label>' : ''}
      ${d.gh && d.remote ? '<label><input type="checkbox" id="rel-gh" checked> GitHub Release' + (d.hasDist ? '（附 dmg）' : '') + '</label>' : ''}
    </div>
    ${d.dirty ? '<div class="rel-hint">工作区有未提交改动，会一并进这次发版 commit</div>' : ''}
    ${!d.isRepo ? '<div class="rel-hint">这里不是 git 仓库，只能改版本号</div>' : ''}
    <div class="input-actions"><button class="ghost-btn" id="rel-cancel">取消</button><button class="primary" id="rel-go">在终端开跑</button></div>`;
  $('#rel-cancel').onclick = close;
  $('#rel-go').onclick = async () => {
    const version = $('#rel-ver').value.trim();
    if (!/^\d+\.\d+\.\d+/.test(version)) { toast('版本号要 x.y.z 格式', true); return; }
    $('#rel-go').disabled = true;
    const r = await apiPost('/api/release/prepare', {
      path: dirPath, version,
      notes: $('#rel-notes').value,
      doDist: !!($('#rel-dist') && $('#rel-dist').checked),
      doPush: !!($('#rel-push') && $('#rel-push').checked),
      doRelease: !!($('#rel-gh') && $('#rel-gh').checked),
    });
    if (!r.ok) { toast(r.error || '准备失败', true); $('#rel-go').disabled = false; return; }
    close();
    term.runInDir(dirPath, r.cmd, `v${version} 发版序列已在终端开跑`);
  };
}

// 磁盘占用透视：du 口径的真实占用条形榜，目录行可下钻
async function diskPanel(dirPath) {
  const old = $('.disk-overlay'); if (old) old.remove();
  const ov = document.createElement('div');
  ov.className = 'input-overlay disk-overlay';
  ov.innerHTML = `<div class="input-dialog disk-dialog">
    <div class="input-title disk-title"></div>
    <div class="disk-body"><div class="cmdk-loading">计算中…（大目录会慢几秒）</div></div></div>`;
  document.body.appendChild(ov);
  const onKey = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); close(); } };
  const close = () => { ov.remove(); document.removeEventListener('keydown', onKey, true); };
  ov.onclick = (ev) => { if (ev.target === ov) close(); };
  document.addEventListener('keydown', onKey, true);
  const load = async (p) => {
    ov.querySelector('.disk-title').textContent = '磁盘占用 · ' + p.replace(state.home, '~');
    const body = ov.querySelector('.disk-body');
    body.innerHTML = '<div class="cmdk-loading">计算中…（大目录会慢几秒）</div>';
    const d = await api('/api/du?path=' + encodeURIComponent(p));
    if (!d.ok) { body.innerHTML = `<div class="empty-state">${escapeHtml(d.error || '读取失败')}</div>`; return; }
    const max = d.items.length ? d.items[0].size : 1;
    const up = p !== '/' ? `<div class="disk-row disk-up" data-dir="${escapeHtml(dirOf(p))}"><span class="disk-name">↑ 上一级</span></div>` : '';
    body.innerHTML = `<div class="disk-total">共 ${fmtSize(d.total)}${d.more ? ` · 只显示前 ${d.items.length} 项` : ''}</div>` + up +
      d.items.map((it) => `<div class="disk-row${it.isDir ? ' is-dir' : ''}" data-dir="${it.isDir ? escapeHtml(p + '/' + it.name) : ''}">
        <i class="disk-bar" style="width:${Math.max(1, Math.round(it.size / max * 100))}%"></i>
        <span class="disk-name">${it.isDir ? '📁 ' : ''}${escapeHtml(it.name)}</span><span class="disk-size">${fmtSize(it.size)}</span></div>`).join('');
    body.querySelectorAll('.disk-row[data-dir]').forEach((r) => {
      if (r.dataset.dir) r.onclick = () => load(r.dataset.dir);
    });
  };
  load(dirPath);
}

// 右键上下文菜单
function closeContextMenu() { const m = $('#context-menu'); if (m) m.remove(); }
function showContextMenu(ev, e) {
  ev.preventDefault();
  closeContextMenu();
  const items = [];
  if (e.isDir) items.push({ label: '打开', fn: () => navigate(e.path) });
  else items.push({ label: '预览', fn: () => { state.selected = e.path; openPreview(e); renderFiles(); } });
  if (e.isDir) items.push({ label: 'AI 整理…', fn: () => organizeLaunch(e.path) });
  if (e.isDir) items.push({ label: '磁盘占用透视', fn: () => diskPanel(e.path) });
  if (e.isDir) items.push({ label: '在终端打开', fn: () => term.openInDir(e.path) });
  else items.push({ label: '在所在目录开终端', fn: () => term.openInDir(dirOf(e.path)) });
  if (e.kind === 'text') items.push({ label: '编辑文本', fn: () => enterEditMode(e) });
  if (e.kind === 'image') items.push({ label: '编辑图片', fn: () => enterImageEdit(e) });
  items.push({ label: '在编辑器打开', fn: () => openWith(e.path, 'editor') });
  items.push({ label: '在 Finder 显示', fn: () => openWith(e.path, 'reveal') });
  items.push({ label: '复制路径', fn: () => copyPath(e.path) });
  items.push({ sep: true });
  items.push({ label: isFav(e.path) ? '取消收藏' : '收藏', fn: () => toggleFav(e) });
  items.push({ label: '重命名…', fn: () => doRename(e) });
  items.push({ label: '移到废纸篓', danger: true, fn: () => doTrash(e) });
  popupMenu(ev, items);
}
// 在鼠标位置弹一个菜单（右键菜单与空白处双击菜单共用）
function popupMenu(ev, items) {
  closeContextMenu();
  const menu = document.createElement('div');
  menu.id = 'context-menu';
  menu.className = 'context-menu';
  items.forEach((it) => {
    if (it.sep) { const s = document.createElement('div'); s.className = 'ctx-sep'; menu.appendChild(s); return; }
    const b = document.createElement('div');
    b.className = 'ctx-item' + (it.danger ? ' danger' : '');
    if (it.icon) {
      const im = document.createElement('img');
      im.className = 'ctx-ic';
      im.src = it.icon;
      im.alt = '';
      im.draggable = false;
      b.appendChild(im);
    }
    const sp = document.createElement('span');
    sp.textContent = it.label;
    b.appendChild(sp);
    if (it.sub) {
      const sub = document.createElement('span');
      sub.className = 'ctx-sub';
      sub.textContent = it.sub;
      b.appendChild(sub);
    }
    b.onclick = () => { closeContextMenu(); it.fn(); };
    menu.appendChild(b);
  });
  document.body.appendChild(menu);
  const mw = menu.offsetWidth, mh = menu.offsetHeight;
  menu.style.left = Math.min(ev.clientX, window.innerWidth - mw - 8) + 'px';
  menu.style.top = Math.min(ev.clientY, window.innerHeight - mh - 8) + 'px';
}

// ---------- 侧边栏 ----------
// 侧栏目录树：目录项带展开箭头，点箭头逐级懒加载子目录（只列文件夹），点行本身仍是跳转
// ==== 二开: 快速入口双引擎动作 —— 悬停提供「新建文件夹（一步直达开反重力/GPT）」与「在此启动」，与下方 Agent 项目的 ＋ 彻底区分 ====
function openAgentLaunchMenu(ev, dirPath) {
  if (isAgyOnly()) {
    popupMenu(ev, [
      { label: '反重力', sub: 'Antigravity', icon: SESS_AGENTS.agy.icon, fn: () => launchNewSession(dirPath, 'agy') },
      { label: 'GPT', sub: 'Codex CLI', icon: SESS_AGENTS.codex.icon, fn: () => launchNewSession(dirPath, 'codex') },
    ]);
    return;
  }
  popupMenu(ev, [
    { label: '新建 Claude Code 会话', icon: SESS_AGENTS.claude.icon, fn: () => launchNewSession(dirPath, 'claude') },
    { label: '新建反重力 (Antigravity) 会话', icon: SESS_AGENTS.agy.icon, fn: () => launchNewSession(dirPath, 'agy') },
    { label: '新建 Devin 会话', icon: SESS_AGENTS.devin.icon, fn: () => launchNewSession(dirPath, 'devin') },
    { label: '新建 GPT (Codex) 会话', icon: SESS_AGENTS.codex.icon, fn: () => launchNewSession(dirPath, 'codex') },
  ]);
}

function newFolderLaunchDialog(parentDir, parentName, onCreated) {
  const ov = document.createElement('div');
  ov.className = 'input-overlay';
  const sep = state.sep || (isWinPlatform() ? '\\' : '/');
  const cleanParent = String(parentDir || '').replace(/[\\/]+$/, '');
  ov.innerHTML = `<div class="input-dialog newdir-dialog">
    <div class="input-title">在「${escapeHtml(parentName || baseOf(parentDir) || parentDir)}」新建文件夹</div>
    <input class="input-field" value="" placeholder="输入新文件夹名称，例如：春季招生方案" spellcheck="false">
    <div class="newdir-path-hint"></div>
    <div class="input-actions newdir-actions">
      <button class="ghost-btn" data-act="cancel">取消</button>
      <div class="newdir-actions-right">
        <button class="ghost-btn" data-act="create">仅创建</button>
        <button class="primary" data-act="agy"><img src="${SESS_AGENTS.agy.icon}" alt="">创建并开反重力</button>
        <button class="btn-gpt" data-act="codex"><img src="${SESS_AGENTS.codex.icon}" alt="">创建并开 GPT</button>
      </div>
    </div>
  </div>`;
  document.body.appendChild(ov);
  const inp = ov.querySelector('.input-field');
  const hint = ov.querySelector('.newdir-path-hint');
  const updateHint = () => {
    const v = inp.value.trim();
    hint.textContent = v ? `将创建：${cleanParent}${sep}${v}` : `目标父目录：${parentDir}`;
  };
  updateHint();
  inp.addEventListener('input', updateHint);
  inp.focus();

  let busy = false;
  const close = () => ov.remove();
  const submit = async (launchAgent) => {
    if (busy) return;
    const folderName = inp.value.trim();
    if (!folderName) { toast('请先输入文件夹名称', true); inp.focus(); return; }
    if (/[\\/:*?"<>|]/.test(folderName) || folderName === '.' || folderName === '..') {
      toast('文件夹名不能包含 / \\ : * ? " < > |', true);
      inp.focus();
      return;
    }
    busy = true;
    try {
      const res = await apiPost('/api/create', { path: parentDir, name: folderName, type: 'dir' });
      if (!res || !res.ok || !res.path) {
        toast('创建失败：' + ((res && res.error) || '未知错误'), true);
        busy = false;
        inp.focus();
        return;
      }
      close();
      if (typeof onCreated === 'function') await onCreated(res.path);
      if (launchAgent) {
        await launchNewSession(res.path, launchAgent);
      } else {
        toast(`已新建文件夹「${folderName}」`);
      }
    } catch (e) {
      toast('创建失败：' + ((e && e.message) || '请求异常'), true);
      busy = false;
      inp.focus();
    }
  };
  ov.querySelector('[data-act=cancel]').onclick = close;
  ov.querySelector('[data-act=create]').onclick = () => submit('');
  ov.querySelector('[data-act=agy]').onclick = () => submit('agy');
  ov.querySelector('[data-act=codex]').onclick = () => submit('codex');
  ov.onclick = (ev) => { if (ev.target === ov) close(); };
  inp.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    if (ev.key === 'Escape') { ev.preventDefault(); close(); }
    else if (ev.key === 'Enter') { ev.preventDefault(); submit(''); }
  });
}

async function expandNavSub(li, dirPath, twirl) {
  const old = li.nextElementSibling;
  if (old && old.classList.contains('nav-sub')) old.remove();
  twirl.textContent = '▾';
  const ul = document.createElement('ul');
  ul.className = 'nav-list nav-sub';
  li.after(ul);
  try {
    const data = await api('/api/list?path=' + encodeURIComponent(dirPath));
    const dirs = (data.entries || []).filter((e) => e.isDir && !e.hidden);
    if (!dirs.length) { ul.innerHTML = '<div class="nav-empty">没有子文件夹</div>'; return; }
    dirs.forEach((e) => ul.appendChild(navDirLi(e.name, e.path)));
  } catch { ul.remove(); twirl.textContent = '▸'; }
}

const NAV_NEWDIR_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 10v6"/><path d="M9 13h6"/><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>';
const NAV_LAUNCH_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>';

function navDirLi(name, p) {
  const li = document.createElement('li');
  li.dataset.path = p;
  const twirl = document.createElement('span');
  twirl.className = 'twirl';
  twirl.textContent = '▸';
  twirl.title = '展开子文件夹';
  twirl.onclick = (ev) => { ev.stopPropagation(); toggleNavSub(li, p, twirl); };
  const ico = document.createElement('span');
  ico.className = 'ico';
  ico.innerHTML = svgWrap(SVG.folder, 'currentColor', 16, true);
  const label = document.createElement('span');
  label.className = 'label';
  label.textContent = name;
  label.title = p;
  const acts = document.createElement('span');
  acts.className = 'nav-dir-acts';
  const btnNew = document.createElement('span');
  btnNew.className = 'nav-dir-btn nav-dir-new';
  btnNew.innerHTML = NAV_NEWDIR_SVG;
  btnNew.title = `在「${name}」下新建文件夹（可一步直达开反重力 / GPT）`;
  btnNew.onclick = (ev) => {
    ev.stopPropagation();
    newFolderLaunchDialog(p, name, () => expandNavSub(li, p, twirl));
  };
  const btnLaunch = document.createElement('span');
  btnLaunch.className = 'nav-dir-btn nav-dir-launch';
  btnLaunch.innerHTML = NAV_LAUNCH_SVG;
  btnLaunch.title = `在「${name}」启动反重力 / GPT`;
  btnLaunch.onclick = (ev) => {
    ev.stopPropagation();
    openAgentLaunchMenu(ev, p);
  };
  acts.append(btnNew, btnLaunch);
  li.append(twirl, ico, label, acts);
  li.onclick = () => navigate(p);
  li.oncontextmenu = (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    popupMenu(ev, [
      { label: '新建子文件夹…', fn: () => newFolderLaunchDialog(p, name, () => expandNavSub(li, p, twirl)) },
      { sep: true },
      { label: '在此打开反重力', sub: 'Antigravity', icon: SESS_AGENTS.agy.icon, fn: () => launchNewSession(p, 'agy') },
      { label: '在此打开 GPT', sub: 'Codex CLI', icon: SESS_AGENTS.codex.icon, fn: () => launchNewSession(p, 'codex') },
      { sep: true },
      { label: isWinPlatform() ? '在资源管理器中显示' : '在 Finder 显示', fn: () => openWith(p, 'reveal') },
      { label: '复制路径', fn: () => copyPath(p) },
    ]);
  };
  makeDraggablePath(li, p);
  return li;
}
async function toggleNavSub(li, dirPath, twirl) {
  const old = li.nextElementSibling;
  if (old && old.classList.contains('nav-sub')) { old.remove(); twirl.textContent = '▸'; return; }
  await expandNavSub(li, dirPath, twirl);
}
// ==== /二开 ====
async function loadRoots() {
  const data = await api('/api/roots');
  state.home = data.home;
  state.platform = data.platform;
  state.sep = data.sep || '/';
  if (typeof data.agyOnly === 'boolean') state.agyOnly = data.agyOnly;
  applyPlatformClasses();
  const ul = $('#roots-list');
  ul.innerHTML = '';
  data.roots.forEach((r) => ul.appendChild(navDirLi(r.name, r.path)));
}
function renderRootsActive() {
  // 快速入口 / 收藏 / agent 项目 三个列表统一高亮「当前所在目录」，让用户清楚自己点开/身处哪一项
  ['#roots-list', '#favs-list', '#agent-projects-list'].forEach((sel) => {
    const ul = $(sel); if (!ul) return;
    ul.querySelectorAll('li').forEach((li) => li.classList.toggle('active', li.dataset.path === state.cwd));
  });
}
async function loadFavorites() {
  const data = await api('/api/favorites');
  state.favorites = data.favorites || [];
  state.recentOpened = data.recentOpened || [];
  renderFavs();
}
function renderFavs() {
  const ul = $('#favs-list');
  ul.innerHTML = '';
  if (!state.favorites.length) { ul.innerHTML = '<div class="nav-empty">悬停文件点 ☆ 即可收藏</div>'; return; }
  state.favorites.forEach((f) => {
    let li;
    if (f.isDir) {
      li = navDirLi(f.name, f.path);
    } else {
      li = document.createElement('li');
      li.innerHTML = `<span class="ico">${svgWrap(SVG.file, 'currentColor', 16)}</span><span class="label" title="${escapeHtml(f.path)}">${escapeHtml(f.name)}</span>`;
      li.onclick = () => navigate(dirOf(f.path)).then(() => { const e = state.entries.find((x) => x.path === f.path); if (e) { state.selected = f.path; openPreview(e); renderFiles(); } });
      makeDraggablePath(li, f.path);
    }
    const un = document.createElement('span');
    un.className = 'unfav';
    un.title = '移除';
    un.textContent = '✕';
    un.onclick = (ev) => { ev.stopPropagation(); toggleFav(f); };
    li.appendChild(un);
    ul.appendChild(li);
  });
  renderRootsActive(); // 重渲后补一次高亮，让「当前所在的收藏」保持选中态
}
// Agent 项目：最近被 Claude Code / Codex 处理过的项目文件夹，从两者的本机会话日志扫出来
function agoShort(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 2) return '刚刚';
  if (m < 60) return m + ' 分';
  if (m < 1440) return Math.round(m / 60) + ' 时';
  return Math.round(m / 1440) + ' 天';
}
// ==== 二开: cockpit —— Agent 项目 → Claude Code + Antigravity + Devin + Codex session 列表 ====
// 侧栏在同一项目目录树下混排 Claude Code、Antigravity、Devin 与 Codex 会话（按最后活跃降序），靠官方小图标区分引擎。
// 点击 session：已开 tab → 切过去；没开 → 按会话所属引擎在项目目录新开 tab 自动续接（命令模板存 config.json）。
const SESS_AGENTS = {
  claude: { label: 'Claude Code', short: 'Claude', icon: '/assets/agents/claude.svg' },
  agy: { label: 'Antigravity', short: '反重力', icon: '/assets/agents/agy.svg' },
  devin: { label: 'Devin CLI', short: 'Devin', icon: '/assets/agents/devin.svg' },
  codex: { label: 'GPT (Codex)', short: 'GPT', icon: '/assets/agents/codex-badge.svg' },
};
const sessAgentMeta = (agent) => SESS_AGENTS[agent] || SESS_AGENTS.claude;

const sessUI = {
  resumeCmd: 'claudex -r {id}',
  newCmd: 'claudex',
  agyResumeCmd: 'agy --conversation {id}',
  agyNewCmd: 'agy',
  devinResumeCmd: 'devin -r {id}',
  devinNewCmd: 'devin',
  codexResumeCmd: 'codex resume {id}',
  codexNewCmd: 'codex',
  projects: [],
  showAll: new Set(),    // 点过「还有 N 个」的项目
  expanded: new Set(),   // 手动展开了会话列表的项目（重启默认全部收起）
  MAX: 5,                // 默认最多露出的 session 数
  // 置顶集合存 localStorage（不走服务端 config：改动即刷新生效，无需重启 App）
  pinned: new Set(JSON.parse(localStorage.getItem('fb_sess_pinned') || '[]')),
  savePinned() { localStorage.setItem('fb_sess_pinned', JSON.stringify([...this.pinned])); },
};
// session 的展示名：自定义名 > 首条消息摘要 > 兜底
const sessDisplayName = (s) => s.name || s.title || '（无标题会话）';
// 统一构建续接命令（侧栏点击续接 + 重启自动恢复共用同一出口）：
// 若会话记录了上次使用的模型且模板未硬编码 --model，则单引号安全包裹追加 --model（防 zsh 将 [1m] 或括号当通配符/语法报错）
function buildSessionResumeCmd(agent, sid, model) {
  const tpl = agent === 'agy' ? sessUI.agyResumeCmd : (agent === 'devin' ? sessUI.devinResumeCmd : (agent === 'codex' ? sessUI.codexResumeCmd : sessUI.resumeCmd));
  let cmd = tpl.replace('{id}', sid);
  if (model && !/(?:^|\s)--model(?:\s|=)/.test(cmd)) {
    const qm = isWinPlatform() ? `'${String(model).replace(/'/g, "''")}'` : `'${String(model).replace(/'/g, `'\\''`)}'`;
    cmd += ` --model ${qm}`;
  }
  return cmd;
}
// 挂了 agent 会话的 tab，标题、引擎标识与最后使用的模型跟随会话（截短防挤爆 tab 栏）；改名/收养/自动命名/切模型后调用
function syncSessTabTitles() {
  const byId = new Map();
  sessUI.projects.forEach((p) => p.sessions.forEach((s) => byId.set(s.id, s)));
  let changed = false, metaUpdated = false;
  term.sessions.forEach((t) => {
    if (t.dead || !t.claudeSessionId) return;
    const s = byId.get(t.claudeSessionId);
    if (!s) return;
    if (s.agent && t.sessionAgent !== s.agent) { t.sessionAgent = s.agent; changed = true; }
    const rm = s.resumeModel !== undefined ? (s.resumeModel || '') : (s.model || '');
    if (t.sessionModel !== rm) { t.sessionModel = rm; metaUpdated = true; }
    const want = sessDisplayName(s).slice(0, 14);
    if (t.title !== want) { t.title = want; changed = true; }
  });
  if (changed) term.renderTabs();
  else if (metaUpdated) term.persistTabs();
}

function sessionOpenIds() {
  const ids = new Set();
  term.sessions.forEach((s) => { if (!s.dead && s.claudeSessionId) ids.add(s.claudeSessionId); });
  return ids;
}

// 只翻新 open/closed 高亮，不重建 DOM（renderTabs 每次都路过这里，必须廉价）。
// 打开 = 服务端进程探活（覆盖 iTerm/Warp/系统终端）∪ FanBox 自己的活 tab（新开瞬间注册表还没落盘，先亮起来）
function refreshSessionOpenState() {
  const fbOpen = sessionOpenIds();
  document.querySelectorAll('#agent-projects-list .sess-li').forEach((li) => {
    const on = li.dataset.open === '1' || fbOpen.has(li.dataset.sid);
    li.classList.toggle('sess-open', on);
    li.classList.toggle('sess-closed', !on);
    li.querySelector('.sess-dot').classList.toggle('st-off', !on); // 闭合会话：中性灰点，无状态
  });
}

async function loadAgentProjects() {
  let data;
  try { data = await api('/api/agent-sessions'); } catch { return; }
  if (!data.ok) return;
  sessUI.resumeCmd = data.resumeCmd || sessUI.resumeCmd;
  sessUI.newCmd = data.newCmd || sessUI.newCmd;
  sessUI.agyResumeCmd = data.agyResumeCmd || sessUI.agyResumeCmd;
  sessUI.agyNewCmd = data.agyNewCmd || sessUI.agyNewCmd;
  sessUI.devinResumeCmd = data.devinResumeCmd || sessUI.devinResumeCmd;
  sessUI.devinNewCmd = data.devinNewCmd || sessUI.devinNewCmd;
  sessUI.codexResumeCmd = data.codexResumeCmd || sessUI.codexResumeCmd;
  sessUI.codexNewCmd = data.codexNewCmd || sessUI.codexNewCmd;
  sessUI.projects = data.projects || [];
  // 置顶的排到各自项目最前（组内仍按 lastT 降序——服务端已排好，stable sort 保序）
  sessUI.projects.forEach((p) => p.sessions.sort((a, b) => (sessUI.pinned.has(b.id) ? 1 : 0) - (sessUI.pinned.has(a.id) ? 1 : 0)));
  if (loadAgentProjects._seeded) {
    sessUI.projects.forEach((p) => p.sessions.forEach((s) => {
      if (s.agent === 'agy' || s.agent === 'codex') handleAgyAuthoritativeStatus(s.id, s.open ? s.status : null, s);
    }));
  } else {
    loadAgentProjects._seeded = true;
    sessUI.projects.forEach((p) => p.sessions.forEach((s) => {
      if ((s.agent === 'agy' || s.agent === 'codex') && s.open && s.status) agyAuthStatusMap.set(s.id, s.status);
    }));
  }
  adoptLiveSessions();
  adoptByHost(); // 异步不 await：手动/还原 tab 靠注册表反查补标记，认上后自己刷标题
  checkSessionTabsAlive(); // 异步不 await：结果出来自己补高亮
  syncSessTabTitles(); // tab 标题跟随会话名（含 AI 自动命名的更新）
  // 数据没变就不动 DOM，免得定时刷新抹掉用户的展开状态
  const sig = JSON.stringify(sessUI.projects) + [...sessUI.pinned].join();
  if (sig !== loadAgentProjects._sig) {
    loadAgentProjects._sig = sig;
    renderSessionNav();
    term.renderTabs(); // tab 圆点的四态色与侧栏同源，状态变了一起重画
  }
  refreshSessionOpenState();
}

function renderSessionNav() {
  const ul = $('#agent-projects-list');
  ul.innerHTML = '';
  if (!sessUI.projects.length) { ul.innerHTML = isAgyOnly() ? '<div class="nav-empty">用反重力 (Antigravity) 或 GPT (Codex) 跑过的项目会出现在这里</div>' : '<div class="nav-empty">用 Claude Code、Antigravity、Devin 或 Codex 跑过的项目会出现在这里</div>'; return; }
  sessUI.projects.forEach((pj) => {
    const li = document.createElement('li');
    li.className = 'proj-li';
    li.dataset.path = pj.path;
    const collapsed = !sessUI.expanded.has(pj.path);
    const twirl = document.createElement('span');
    twirl.className = 'twirl';
    twirl.textContent = collapsed ? '▸' : '▾';
    twirl.title = collapsed ? '展开会话列表' : '收起会话列表';
    twirl.onclick = (ev) => {
      ev.stopPropagation();
      if (collapsed) sessUI.expanded.add(pj.path); else sessUI.expanded.delete(pj.path);
      renderSessionNav();
      refreshSessionOpenState();
    };
    const ico = document.createElement('span');
    ico.className = 'ico';
    ico.innerHTML = svgWrap(SVG.folder, 'currentColor', 16, true);
    const label = document.createElement('span');
    label.className = 'label';
    label.textContent = pj.name;
    label.title = `${pj.path}\n${agoShort(pj.lastActive)}前活跃 · 单击把「＋ 终端」的落点切到这里`;
    const when = document.createElement('span');
    when.className = 'when';
    when.title = `${pj.sessions.length} 个会话`;
    when.append(String(pj.sessions.length));
    const add = document.createElement('span');
    add.className = 'proj-add';
    add.textContent = '＋';
    add.title = isAgyOnly() ? `在 ${pj.name} 新建会话（反重力 / GPT）` : `在 ${pj.name} 新建会话（Claude Code / 反重力 / Devin / GPT）`;
    add.onclick = (ev) => {
      ev.stopPropagation();
      openAgentLaunchMenu(ev, pj.path);
    };
    li.append(twirl, ico, label, when, add);
    li.onclick = () => navigate(pj.path); // 选中项目：⌘K / ＋ 终端 都落在这个目录
    makeDraggablePath(li, pj.path);
    ul.appendChild(li);
    if (collapsed) return;
    const sub = document.createElement('ul');
    sub.className = 'nav-list nav-sub sess-list';
    const showAll = sessUI.showAll.has(pj.path);
    (showAll ? pj.sessions : pj.sessions.slice(0, sessUI.MAX)).forEach((s) => sub.appendChild(sessLi(pj, s)));
    if (pj.sessions.length > sessUI.MAX) {
      const more = document.createElement('li');
      more.className = 'sess-more';
      more.textContent = showAll ? '收起' : `还有 ${pj.sessions.length - sessUI.MAX} 个…`;
      more.onclick = () => {
        if (showAll) sessUI.showAll.delete(pj.path); else sessUI.showAll.add(pj.path);
        renderSessionNav();
        refreshSessionOpenState();
      };
      sub.appendChild(more);
    }
    ul.appendChild(sub);
  });
  renderRootsActive(); // 重渲后补一次高亮，让「当前所在的 agent 项目」保持选中态
}

// 四态圆点：进行中(蓝/呼吸) · 等待确认(橙) · 后台运行(紫) · 执行完成(绿)。
// 状态由服务端读会话数据判定，与终端宿主无关——在 iTerm/Terminal 里跑的会话照样显示状态
const SESS_STATUS = {
  running: { label: '进行中', cls: 'st-running' },
  waiting: { label: '等待确认', cls: 'st-waiting' },
  background: { label: '后台运行', cls: 'st-background' },
  done: { label: '执行完成', cls: 'st-done' },
};
function sessLi(pj, s) {
  const agent = s.agent || 'claude';
  const ag = sessAgentMeta(agent);
  const li = document.createElement('li');
  li.className = 'sess-li sess-closed';
  li.dataset.sid = s.id;
  li.dataset.agent = agent;
  li.dataset.open = s.open ? '1' : '0';
  // 状态只属于打开着的会话；闭合会话就是一枚中性灰点
  const stInfo = s.open && SESS_STATUS[s.status] ? SESS_STATUS[s.status] : null;
  const dot = document.createElement('span');
  dot.className = 'sess-dot' + (stInfo ? ' ' + stInfo.cls : ' st-off');
  dot.title = stInfo ? stInfo.label : '未打开';
  const agIcon = document.createElement('img');
  agIcon.className = 'sess-agent-ic';
  agIcon.src = ag.icon;
  agIcon.alt = ag.short;
  agIcon.draggable = false;
  const label = document.createElement('span');
  label.className = 'label';
  label.textContent = sessDisplayName(s);
  const pinned = sessUI.pinned.has(s.id);
  li.title = `[${ag.label}${s.model ? ' · ' + s.model : ''}] ${stInfo ? stInfo.label + ' · ' : ''}${s.title || '（无标题会话）'}\n${fmtTime(s.lastT)}${s.userMsgs ? ` · ${s.userMsgs} 条消息` : ''}\n单击：打开 / 切换到这个 ${ag.short} 会话`;
  const more = document.createElement('span');
  more.className = 'sess-edit';
  more.textContent = '⋯';
  more.title = '重命名 / 置顶';
  more.onclick = (ev) => {
    ev.stopPropagation();
    popupMenu(ev, [
      { label: '重命名…', fn: () => renameSession(pj, s) },
      { label: pinned ? '取消置顶' : '置顶', fn: () => togglePinSession(s.id) },
    ]);
  };
  if (pinned) {
    const pin = document.createElement('span');
    pin.className = 'sess-pin';
    pin.textContent = '📌';
    pin.title = '已置顶';
    li.append(dot, agIcon, label, pin, more);
  } else {
    li.append(dot, agIcon, label, more);
  }
  li.onclick = () => openSession(pj.path, s.id, agent, s.resumeModel || '');
  return li;
}

// 置顶/取消置顶：存 localStorage，排序在 loadAgentProjects 里做（置顶组排最前，组内按活跃降序）
function togglePinSession(sessId) {
  if (sessUI.pinned.has(sessId)) sessUI.pinned.delete(sessId); else sessUI.pinned.add(sessId);
  sessUI.savePinned();
  sessUI.projects.forEach((p) => p.sessions.sort((a, b) => (sessUI.pinned.has(b.id) ? 1 : 0) - (sessUI.pinned.has(a.id) ? 1 : 0)));
  loadAgentProjects._sig = null;
  renderSessionNav();
  refreshSessionOpenState();
}

// 点击 session：已有活 tab → 切换；否则在项目目录开 tab、按会话所属引擎（claude / agy / devin / codex）自动跑续接命令。
// 不真的敲 `cd`——pty spawn 时 cwd 就是项目目录，效果等价且不脏 shell 历史。
// ==== 二开: win-agy —— 主进程原子占位防连点双开 + 探活四态拦截 ====
async function openSession(projPath, sessId, agent = 'claude', model = '') {
  if (!term.available()) { toast('内嵌终端不可用（网页版）——请用桌面 App 打开会话', true); return; }
  if (!model) {
    const hit = sessUI.projects.flatMap((p) => p.sessions).find((x) => x.id === sessId);
    if (hit && hit.resumeModel) model = hit.resumeModel;
  }
  // ① 前端自己标记过的 tab（点侧栏开出来的）
  const live = term.sessions.find((s) => !s.dead && s.claudeSessionId === sessId);
  if (live) {
    if ($('#terminal-panel').classList.contains('hidden')) term.open();
    term.activate(live.id);
    live.xterm.focus();
    return;
  }
  // ② 主进程原子占位（在首个 await 前防连点双击并发双开）
  let claimed = false;
  if (window.fanboxPty && typeof window.fanboxPty.claimOpen === 'function') {
    const c = await window.fanboxPty.claimOpen(sessId);
    if (c && !c.ok) {
      if (c.existingTabId) {
        const s = term.sessions.find((x) => !x.dead && x.id === c.existingTabId);
        if (s) {
          if ($('#terminal-panel').classList.contains('hidden')) term.open();
          term.activate(s.id);
          s.xterm.focus();
          return;
        }
      }
      toast('该会话正在打开中，请稍候…');
      return;
    }
    claimed = true;
  }
  const releaseClaim = () => {
    if (claimed && window.fanboxPty && typeof window.fanboxPty.releaseOpen === 'function') {
      window.fanboxPty.releaseOpen(sessId).catch(() => {});
      claimed = false;
    }
  };
  try {
    const h = await api('/api/session-host?id=' + encodeURIComponent(sessId) + '&agent=' + encodeURIComponent(agent));
    if (h && h.state === 'unknown') {
      releaseClaim();
      toast('会话存活状态探测失败，为防冲突暂不重复打开，请稍后重试', true);
      return;
    }
    if (h && (h.open || h.state === 'local' || h.state === 'external')) {
      if (h.termId && h.termId !== '__pending__') {
        const s = term.sessions.find((x) => !x.dead && x.id === h.termId);
        if (s) {
          s.claudeSessionId = sessId;
          s.sessionAgent = agent;
          if (model) s.sessionModel = model;
          s.claudeProj = projPath;
          if (h.pid) s.agyPid = h.pid;
          if (h.startTime) s.agyCreatedAt = h.startTime;
          if (window.fanboxPty && typeof window.fanboxPty.bindTab === 'function') {
            window.fanboxPty.bindTab({ tabId: s.id, sid: sessId, agent, source: 'lock', agyPid: h.pid || 0, agyCreatedAt: h.startTime || '' }).catch(() => {});
          }
          claimed = false;
          if ($('#terminal-panel').classList.contains('hidden')) term.open();
          term.activate(s.id);
          s.xterm.focus();
          syncSessTabTitles();
          term.renderTabs();
          refreshSessionOpenState();
          return;
        }
      }
      releaseClaim();
      if (h.state === 'local' && h.opening) {
        toast('该会话正在打开中，请稍候…');
        return;
      }
      const extHint = isWinPlatform() ? '外部终端（Windows Terminal / PowerShell 等）' : '别的终端（iTerm/Warp/Terminal 等）';
      toast(`这个 ${sessAgentMeta(agent).short} 会话正在${extHint}里运行——别双开，会冲突或写坏会话记录`, true);
      return;
    }
  } catch {
    if (isWinPlatform()) {
      releaseClaim();
      toast('无法确认会话是否已在外部打开，请稍后重试', true);
      return;
    }
  }
  let sess = null;
  try {
    sess = await term.openInDir(projPath, agent);
  } catch (err) {
    releaseClaim();
    toast('打开终端失败：' + ((err && err.message) || err || '未知错误'), true);
    return;
  }
  if (!sess || sess.dead) { releaseClaim(); return; }
  sess.claudeSessionId = sessId;
  sess.sessionAgent = agent;
  sess.sessionModel = model || '';
  sess.claudeProj = projPath;
  sess.sessSpawnT = Date.now();
  if (window.fanboxPty && typeof window.fanboxPty.bindTab === 'function') {
    window.fanboxPty.bindTab({ tabId: sess.id, sid: sessId, agent, source: 'explicit' }).catch(() => {});
    claimed = false;
  }
  term.input(sess.id, buildSessionResumeCmd(agent, sessId, model) + '\r');
  sess.xterm.focus();
  syncSessTabTitles();
  term.renderTabs();
  refreshSessionOpenState();
  scheduleSessRefresh();
}
// ==== /二开: win-agy ====

async function launchNewSession(projPath, agent = 'claude') {
  if (!term.available()) { toast('内嵌终端不可用（网页版）——请用桌面 App 开新会话', true); return; }
  const sess = await term.openInDir(projPath, agent);
  if (!sess || sess.dead) return;
  sess.claudeSessionId = null; // 等新 session 落盘后由 adoptLiveSessions / adoptByHost 认领
  sess.sessionAgent = agent;
  sess.claudeProj = projPath;
  sess.sessSpawnT = Date.now();
  const cmd = agent === 'agy' ? sessUI.agyNewCmd : (agent === 'devin' ? sessUI.devinNewCmd : (agent === 'codex' ? sessUI.codexNewCmd : sessUI.newCmd));
  term.input(sess.id, cmd + '\r');
  sess.xterm.focus();
  term.renderTabs();
  scheduleSessRefresh();
}

async function renameSession(pj, s) {
  const name = await inputDialog('重命名会话', s.name || s.title || '', '取个好认的名字（留空恢复默认标题）');
  if (name === null) return;
  const r = await apiPost('/api/session-name', { id: s.id, name });
  if (!r.ok) { toast(r.error || '改名失败', true); return; }
  // 弹窗期间列表可能已被定时刷新换成新数组——按 id 找「现在」的对象改，别改闭包里的孤儿
  const cur = sessUI.projects.flatMap((p) => p.sessions).find((x) => x.id === s.id);
  if (cur) cur.name = name;
  loadAgentProjects._sig = null; // 数据变了，强制重渲
  renderSessionNav();
  refreshSessionOpenState();
  syncSessTabTitles(); // 改名同步到 tab 标题
}

// resume 在部分版本会把续写落到「新 session id」的 jsonl（fork）；「＋ 新会话」的 tab 一开始也没有 id。
// 认领规则：仅认领当前真正打开（open=true）、本 tab 启动后仍在更新、同引擎且未被其它 tab 认领的会话；
// 已挂活会话（cur.open=true）的 tab 绝不换绑，防止死子代理/单次命令把运行中 tab 劫持走引发标题跳变与 WebGL 重建。
function adoptLiveSessions() {
  const byProj = new Map(sessUI.projects.map((p) => [p.path, p.sessions]));
  const byId = new Map();
  sessUI.projects.forEach((p) => p.sessions.forEach((s) => byId.set(s.id, s)));
  const claimed = sessionOpenIds();
  term.sessions.forEach((t) => {
    if (t.dead || !t.claudeProj) return;
    const list = byProj.get(t.claudeProj);
    if (!list) return;
    const cur = t.claudeSessionId ? byId.get(t.claudeSessionId) : null;
    if (t.claudeSessionId && (!cur || cur.open)) return; // 旧会话仍存活或不在当前列表时绝不盲目覆盖
    const cands = list.filter((x) => x.id !== t.claudeSessionId && x.open && (!t.sessionAgent || x.agent === t.sessionAgent) && !claimed.has(x.id) && x.lastT > (t.sessSpawnT || 0));
    if (!cands.length) return;
    if (isWinPlatform()) {
      // Windows 已有主进程锁+进程树精确绑定，仅在同项目单未绑 Tab 唯一命中时兜底，有歧义严禁猜绑
      const sameProjUnbound = term.sessions.filter((x) => !x.dead && x.claudeProj === t.claudeProj && !x.claudeSessionId);
      if (sameProjUnbound.length > 1 || cands.length > 1) return;
    }
    const cand = cands[0];
    if (!t.claudeSessionId || (cand.lastT > cur.lastT && cur.lastT < (t.sessSpawnT || 0) + 15000)) {
      t.claudeSessionId = cand.id;
      t.sessionAgent = cand.agent || t.sessionAgent || 'claude';
      t.sessionModel = cand.resumeModel || '';
      t._aliveMiss = 0;
      claimed.add(cand.id);
      term.persistTabs();
    }
  });
  syncSessTabTitles(); // 收养后 tab 标题跟上会话名
}

// ==== 二开: cockpit ==== 反向认领：手动敲 claudex / agy / devin / codex 或重启还原的 tab 没有 claudeSessionId 标记，
// 以及同 tab 内旧会话已退出/fork 后新起的活会话——统一用注册表/锁反查（/api/session-host 读 FANBOX_TERM_ID → tab id）
// 原地接力补标记，不经 sessionAgent=null 中间态，避免无故拆装 WebGL 与抖动行高。
async function adoptByHost() {
  if (adoptByHost._busy) return; // 15s 轮询防重入
  adoptByHost._busy = true;
  try {
    const srvOpen = new Set();
    sessUI.projects.forEach((p) => p.sessions.forEach((s) => { if (s.open) srvOpen.add(s.id); }));
    const isEligible = (t) => !t.dead && (!t.claudeSessionId || !srvOpen.has(t.claudeSessionId));
    if (!term.sessions.some(isEligible)) return; // 没有待认领或旧会话已离线的 tab
    const claimed = sessionOpenIds();
    let adopted = false;
    for (const p of sessUI.projects) {
      for (const s of p.sessions) {
        if (!s.open || claimed.has(s.id)) continue; // 只查「开着但没 tab 认」的会话，通常 0-1 个
        try {
          const h = await api('/api/session-host?id=' + encodeURIComponent(s.id) + '&agent=' + encodeURIComponent(s.agent || ''));
          if (!h || !h.open || !h.termId) continue; // termId=null → 跑在 iTerm/Warp 等外部宿主
          const t = term.sessions.find((x) => isEligible(x) && x.id === h.termId);
          if (!t) continue;
          if (t.claudeSessionId) {
            const oldH = await api('/api/session-host?id=' + encodeURIComponent(t.claudeSessionId) + '&agent=' + encodeURIComponent(t.sessionAgent || ''));
            if (oldH && oldH.ok && oldH.open) continue; // 原会话其实还活着，绝不顶掉
            claimed.delete(t.claudeSessionId);
          }
          t.claudeSessionId = s.id;
          t.sessionAgent = s.agent || 'claude';
          t.sessionModel = s.resumeModel || '';
          t.claudeProj = p.path;
          t._aliveMiss = 0;
          claimed.add(s.id);
          adopted = true;
        } catch { /* 单个查询失败下轮再试 */ }
      }
    }
    if (adopted) { syncSessTabTitles(); term.renderTabs(); refreshSessionOpenState(); term.persistTabs(); }
  } finally { adoptByHost._busy = false; }
}

// agent 退出 → 摘标签，session 变灰，标题与图标回落目录名。
// 不用 isPlainShell（node-pty 的 proc 读前台进程组长名——claudex 包装脚本不 exec 时组长是 zsh，
// claude 活着也返回 'zsh'，会把标签全误摘、标题闪回目录名）。改用注册表/presence 锁反查：
// /api/session-host 对 claude 走 sessions 注册表+ps、对 agy 走 presence 锁+lsof，进程死了就没了，权威。
async function checkSessionTabsAlive() {
  if (checkSessionTabsAlive._busy) return; // 防 15s/20s 双定时器重入并发轰炸 /api/session-host
  checkSessionTabsAlive._busy = true;
  let changed = false, adoptedInPlace = false;
  try {
    const claimed = sessionOpenIds();
    for (const t of term.sessions) {
      if (t.dead || !t.claudeSessionId) continue;
      if (Date.now() - (t.sessSpawnT || 0) < 15000) continue; // 刚开的 tab 给 15s 宽限（agent 可能还没起来）
      try {
        const h = await api('/api/session-host?id=' + encodeURIComponent(t.claudeSessionId) + '&agent=' + encodeURIComponent(t.sessionAgent || ''));
        if (h && h.state === 'unknown') continue; // 探活异常绝不当作关闭，防误摘标
        if (h && h.ok && h.open) { t._aliveMiss = 0; continue; }
        if (h && h.ok && !h.open) {
          // 连续两次探测均未存活才摘标，防止偶发 lsof/ps 抖动误清 sessionAgent 反复拆装 WebGL
          t._aliveMiss = (t._aliveMiss || 0) + 1;
          if (t._aliveMiss < 2) continue;
          t._aliveMiss = 0;
          // 摘标前先看同 tab 是否已有新活会话接力（如 resume fork / 重开），原地换绑免拆 WebGL
          let rebound = false;
          for (const p of sessUI.projects) {
            for (const s of p.sessions) {
              if (!s.open || claimed.has(s.id)) continue;
              const nh = await api('/api/session-host?id=' + encodeURIComponent(s.id) + '&agent=' + encodeURIComponent(s.agent || ''));
              if (nh && nh.open && nh.termId === t.id) {
                claimed.delete(t.claudeSessionId);
                t.claudeSessionId = s.id; t.sessionAgent = s.agent || 'claude'; t.sessionModel = s.resumeModel || ''; t.claudeProj = p.path;
                claimed.add(s.id); rebound = true; changed = true; adoptedInPlace = true; break;
              }
            }
            if (rebound) break;
          }
          if (rebound) continue;
          claimed.delete(t.claudeSessionId);
          t.claudeSessionId = null; t.sessionAgent = null; t.sessionModel = null; t.claudeProj = null; changed = true;
          t.title = baseOf(t.cwd || t.startDir || '') || 'shell';
        }
      } catch { /* 服务端没起来就当没变化 */ }
    }
  } finally { checkSessionTabsAlive._busy = false; }
  if (adoptedInPlace) { syncSessTabTitles(); term.persistTabs(); }
  if (changed) { refreshSessionOpenState(); term.renderTabs(); }
  // ==== 二开: tab-schedules ==== 周期同步活跃 agy 会话的运行中定时任务快照（抗 kill -9/意外退出）
  term.syncSessionSchedules();
}

// 开新会话/续会话后，新 jsonl 要几秒才落盘——追加两次延时刷新把它捞进列表
function scheduleSessRefresh() {
  [5000, 20000].forEach((ms) => setTimeout(() => loadAgentProjects(), ms));
}

// ---------- 最近修改 ----------
// 结果写进统一数据源 state.entries，交给 renderFiles 渲染——这样筛选 / 排序 / 隐藏开关
// 都能直接作用在最近列表上，不会把视图无声切回上一个目录
async function showRecent() {
  if (follow.on) setFileFollow(false, '手动接管，文件跟随已停');
  state.recentMode = true;
  state.cursor = -1;
  $('#file-area').innerHTML = '<div class="cmdk-loading">扫描最近修改的文件…</div>';
  renderBreadcrumb();
  const data = await api('/api/recent?root=' + encodeURIComponent(state.cwd || state.home));
  state.entries = (data.results || []).map((e) => ({ ...e, hidden: false }));
  state.recentTruncated = !!data.truncated;
  renderFiles();
}
function truncNote() {
  return `<div class="trunc-note">⚠ 文件太多，结果可能不完整。进入更具体的子目录可看到全部。</div>`;
}

// ---------- 命令面板 ----------
const cmdk = {
  results: [], active: 0, timer: null, scopeAll: true,
  open() {
    $('#cmdk').classList.remove('hidden');
    this.updateScopeLabel();
    const inp = $('#cmdk-input');
    inp.value = '';
    inp.focus();
    $('#cmdk-results').innerHTML = '<div class="cmdk-loading">输入开始搜索 · 文件名模糊匹配，「内容:」搜全文（含 PDF、截图里的文字）</div>';
    this.results = [];
    this.active = 0;
  },
  close() { $('#cmdk').classList.add('hidden'); },
  toggleScope() { this.scopeAll = !this.scopeAll; this.updateScopeLabel(); this.search($('#cmdk-input').value); },
  root() { return this.scopeAll ? state.home : (state.cwd || state.home); },
  updateScopeLabel() {
    $('#cmdk-scope').textContent = this.scopeAll ? '全机（主目录及以下）' : '当前目录 ' + tilde(state.cwd || state.home);
    $('#scope-toggle').textContent = this.scopeAll ? '⤢ 全机' : '▢ 当前目录';
    $('#scope-toggle').classList.toggle('on', this.scopeAll);
  },
  search(q) {
    clearTimeout(this.timer);
    if (!q.trim()) { $('#cmdk-results').innerHTML = '<div class="cmdk-loading">输入开始搜索</div>'; return; }
    const isContent = /^(内容[:：]|content:)/i.test(q);
    $('#cmdk-results').innerHTML = '<div class="cmdk-loading">搜索中…</div>';
    this.timer = setTimeout(async () => {
      const root = this.root();
      let data, term;
      if (isContent) {
        term = q.replace(/^(内容[:：]|content:)/i, '').trim();
        data = await api(`/api/content?q=${encodeURIComponent(term)}&root=${encodeURIComponent(root)}`);
        this.results = data.results.map((r) => ({ ...r, content: true }));
      } else {
        term = q.trim();
        data = await api(`/api/search?q=${encodeURIComponent(term)}&root=${encodeURIComponent(root)}`);
        this.results = data.results;
      }
      this.truncated = data.truncated;
      this.isContent = isContent;
      this.term = term;
      this.active = 0;
      this.renderResults();
    }, 150);
  },
  renderResults() {
    const ul = $('#cmdk-results');
    if (!this.results.length) { ul.innerHTML = '<div class="cmdk-loading">没有结果</div>'; return; }
    ul.innerHTML = '';
    this.results.forEach((r, i) => {
      const li = document.createElement('li');
      if (i === this.active) li.className = 'active';
      let hits = '';
      if (r.content && r.hits) hits = r.hits.map((h) => `<div class="r-hit">L${h.line}: ${hlTerm(h.text, this.term)}</div>`).join('');
      li.innerHTML = `<span class="r-icon">${iconSvg(r, 18)}</span>
        <div class="r-main">
          <div class="r-name">${this.isContent ? escapeHtml(r.name) : hlFuzzy(r.name, this.term)}</div>
          <div class="r-path">${escapeHtml(tilde(r.path))}</div>${hits}
        </div>`;
      li.onclick = () => this.choose(i, false);
      ul.appendChild(li);
    });
    if (this.truncated) ul.insertAdjacentHTML('beforeend', `<div class="cmdk-loading">⚠ 结果可能不完整，换更具体的关键词或缩小到当前目录</div>`);
    this.scrollActive();
  },
  move(d) { if (!this.results.length) return; this.active = (this.active + d + this.results.length) % this.results.length; this.renderResults(); },
  scrollActive() { const el = $('#cmdk-results').children[this.active]; if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' }); },
  choose(i, editor) {
    const r = this.results[i];
    if (!r) return;
    this.close();
    // ⌘↵ 对文件夹也走编辑器——找到项目名直接在 VS Code/编辑器整包打开（vibe coding 核心流）
    if (editor) { openWith(r.path, 'editor'); return; }
    if (r.isDir) { navigate(r.path); return; }
    recordRecent(r.path);
    navigate(dirOf(r.path)).then(() => {
      const entry = state.entries.find((e) => e.path === r.path) || { ...r };
      state.selected = r.path;
      openPreview(entry);
      renderFiles();
    });
  },
};
function hlFuzzy(name, q) {
  if (!q) return escapeHtml(name);
  const lower = name.toLowerCase(); const ql = q.toLowerCase();
  let qi = 0, out = '';
  for (let i = 0; i < name.length; i++) {
    if (qi < ql.length && lower[i] === ql[qi]) { out += `<mark>${escapeHtml(name[i])}</mark>`; qi++; }
    else out += escapeHtml(name[i]);
  }
  return out;
}
function hlTerm(text, term) {
  if (!term) return escapeHtml(text);
  const idx = text.toLowerCase().indexOf(term.toLowerCase());
  if (idx < 0) return escapeHtml(text);
  return escapeHtml(text.slice(0, idx)) + '<mark>' + escapeHtml(text.slice(idx, idx + term.length)) + '</mark>' + escapeHtml(text.slice(idx + term.length));
}

// ---------- 首次引导 ----------
function maybeShowGuide() {
  if (localStorage.getItem('fb_guided')) return;
  const ov = document.createElement('div');
  ov.className = 'guide-overlay';
  // ==== 二开: win-agy —— Windows 纯 agy 驾驶舱专属首次引导文案 ====
  const winAgy = isAgyOnly() && isWinPlatform();
  ov.innerHTML = winAgy
    ? `<div class="guide-card">
    <div class="guide-logo">${svgWrap(SVG.box, 'currentColor', 46, true)}</div>
    <h2>欢迎用 FanBox · Windows agy 驾驶舱</h2>
    <p>专为 Antigravity (agy) 打造的本地驾驶舱——管理多项目会话、实时状态灯与右侧文件预览：</p>
    <ul>
      <li><b>Ctrl+K</b> / <b>Ctrl+Shift+P</b> 多盘全局搜文件；<b>Ctrl+B</b> 折叠侧栏；<b>Ctrl+F</b> / <b>Ctrl+Shift+F</b> 终端检索</li>
      <li>侧栏项目悬停点 <b>＋</b> 一键开新 <code>agy</code> 会话（默认最高权限），点击历史会话自动续接并防双开</li>
      <li>点击终端里的路径或链接自动在右侧悬浮展开（Markdown / 代码 / Office / 图片 / HTML），划选文字可甩回终端</li>
      <li>支持 <b>Shift+Enter</b> / <b>Ctrl+Enter</b> 换行、粘贴截图与多文件、划词自动净化复制</li>
    </ul>
    <button id="guide-ok">开始使用</button>
  </div>`
    : `<div class="guide-card">
    <div class="guide-logo">${svgWrap(SVG.box, 'currentColor', 46, true)}</div>
    <h2>欢迎用 FanBox</h2>
    <p>vibe coding 的驾驶舱——找文件、跑 agent、看它改、随手改，都在一个窗口：</p>
    <ul>
      <li><b>⌘K</b> 全局搜文件和文件夹；<b>⌘↵</b> 把项目直接在编辑器整包打开；<code>内容:关键词</code> 搜文件里的字</li>
      <li>顶部 <b>终端</b> 按钮开内嵌终端跑 Claude Code 等 agent；<b>把文件/文件夹拖进终端</b> 即插入路径喂给它当上下文</li>
      <li><b>单击</b> 预览，<b>双击</b> 系统打开；预览里 <b>编辑</b> md 走所见即所得、<b>编辑图片</b> 可标注/打码/转格式</li>
      <li>agent 改了哪些文件，列表实时高亮「改·N」，不用切窗口盯着看</li>
    </ul>
    <button id="guide-ok">开始使用</button>
  </div>`;
  // ==== /二开: win-agy ====
  document.body.appendChild(ov);
  $('#guide-ok').onclick = () => { localStorage.setItem('fb_guided', '1'); ov.remove(); };
}

// ---------- 预览面板拖拽调宽 ----------
function bindResizer() {
  const handle = $('#preview-resizer');
  let dragging = false;
  handle.addEventListener('mousedown', (e) => {
    dragging = true; e.preventDefault(); handle.classList.add('dragging'); document.body.style.userSelect = 'none';
    if (cockpitOn()) document.body.style.cursor = 'col-resize';
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    // ==== 二开: cockpit ==== 驾驶舱下预览在 #term-body 右侧，横向拖拽调宽
    if (cockpitOn()) {
      const tb = (document.getElementById('term-body') || $('#terminal-panel')).getBoundingClientRect();
      const w = Math.round(Math.min(tb.width - 240, Math.max(260, tb.right - e.clientX)));
      localStorage.setItem('fb_cockpit_pvw', String(w));
      applyPreviewSize();
      return;
    }
    const fm = $('#filemgmt').getBoundingClientRect();
    if (term.dock === 'right') { // 预览在文件区下方 → 纵向拖
      state.previewH = Math.round(Math.min(fm.height - 120, Math.max(140, fm.bottom - e.clientY)));
    } else { // 预览在文件区右侧 → 横向拖
      state.previewW = Math.round(Math.min(fm.width - 220, Math.max(260, fm.right - e.clientX)));
    }
    applyPreviewSize();
  });
  window.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false; handle.classList.remove('dragging'); document.body.style.userSelect = ''; document.body.style.cursor = '';
    if (!cockpitOn()) {
      localStorage.setItem('fb_preview_w', state.previewW);
      localStorage.setItem('fb_preview_h', state.previewH || 340);
    }
  });
}

// 终端面板拖拽调整大小（底部拖高度 / 右侧拖宽度）
// 丝滑要点：mousemove 只记目标值，用 rAF 每帧最多应用一次（含一次 fit），不再每个事件都 fit 触发重排
function bindTerminalResizer() {
  const handle = $('#terminal-resizer');
  let dragging = false, raf = null, target = null, squeeze = false;
  const SNAP = 48; // 拖到离边缘 48px 内 → 吸附成全铺（fm-squeezed），不再留丑陋的残条
  const fitNow = () => { const s = term.sessions.find((x) => x.id === term.active); if (s && s.fit) { try { s.fit.fit(); } catch { /* */ } } };
  const apply = () => {
    raf = null;
    if (target == null) return;
    const panel = $('#terminal-panel');
    $('#main-body').classList.toggle('fm-squeezed', squeeze);
    if (term.dock === 'bottom') panel.style.height = target + 'px';
    else panel.style.width = target + 'px';
    target = null;
    fitNow();
  };
  handle.addEventListener('mousedown', (e) => {
    dragging = true; e.preventDefault();
    // 铺满态下抓分割条 = 想拖回分屏，直接退出铺满（不走 toggleMax，拖拽中不要过渡动画）
    if (term.maximized) {
      term.maximized = false;
      $('#main-body').classList.remove('term-max');
      const b = $('#term-max'); if (b) { b.classList.remove('on'); b.title = '终端铺满'; }
    }
    squeeze = $('#main-body').classList.contains('fm-squeezed');
    handle.classList.add('dragging');
    document.body.style.userSelect = 'none';
    document.body.style.cursor = term.dock === 'bottom' ? 'row-resize' : 'col-resize';
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const rect = $('#main-body').getBoundingClientRect();
    if (term.dock === 'bottom') {
      const raw = rect.bottom - e.clientY;
      squeeze = raw >= rect.height - SNAP;
      target = Math.round(Math.min(rect.height - 4, Math.max(60, raw)));
    } else {
      const raw = rect.right - e.clientX;
      squeeze = raw >= rect.width - SNAP;
      target = Math.round(Math.min(rect.width - 4, Math.max(140, raw)));
    }
    if (!raf) raf = requestAnimationFrame(apply);
  });
  window.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false; handle.classList.remove('dragging');
    document.body.style.userSelect = ''; document.body.style.cursor = '';
    if (raf) { cancelAnimationFrame(raf); raf = null; }
    apply(); fitNow();
    const panel = $('#terminal-panel');
    localStorage.setItem('fb_term_squeeze', squeeze ? '1' : '0');
    if (term.dock === 'bottom') localStorage.setItem('fb_term_h', parseInt(panel.style.height, 10) || 280);
    else localStorage.setItem('fb_term_w', parseInt(panel.style.width, 10) || 480);
  });
}

// ---------- 微信 ClawBot：终端内的 IM 界面（设计方向 A）。桌面输入直连本机 claude/codex，可选连手机微信遥控 ----------
const wechatView = {
  offMsg: null, offQr: null, offConn: null, offExpired: null, onKey: null, onDoc: null,
  target: 'codex', targets: [], connected: false, cwdName: '', menuOpen: false,
  connState: 'unknown',
  el() { return $('#wechat-view'); },
  shown() { const e = this.el(); return e && !e.classList.contains('hidden'); },
  toggle() { this.shown() ? this.close() : this.open(); },
  async open() {
    if (!window.fanboxWechat) { toast('微信连接需在 FanBox 桌面版使用', true); return; }
    if (!term.available()) { toast('需要桌面版的内嵌终端', true); return; }
    if ($('#terminal-panel').classList.contains('hidden')) term.open(); // 这界面活在终端里
    try { window.fanboxWechat.setCwd(state.cwd); } catch { /* */ }
    this.renderShell();
    this.el().classList.remove('hidden');
    this.onKey = (ev) => {
      if (ev.key !== 'Escape' || !this.shown()) return;
      if (this.menuOpen) { ev.preventDefault(); this.closeMenu(); return; }
      const scan = this.el().querySelector('#wx-scan');
      if (scan && !scan.classList.contains('hidden')) { ev.preventDefault(); this.teardownScan(); scan.classList.add('hidden'); return; }
      ev.preventDefault(); this.close();
    };
    document.addEventListener('keydown', this.onKey, true);
    this.offMsg = window.fanboxWechat.onMessage(() => this.loadChat());
    // 连接失效（轮询/探活发现 token 掉了）→ 立刻翻红 + 弹重连横幅，不让用户对着死连接干瞪眼
    this.offExpired = window.fanboxWechat.onExpired ? window.fanboxWechat.onExpired(() => this.setConn('expired')) : null;
    await this.detect();
  },
  close() {
    this.teardown();
    if (this.onKey) { document.removeEventListener('keydown', this.onKey, true); this.onKey = null; }
    if (this.onDoc) { document.removeEventListener('click', this.onDoc, true); this.onDoc = null; }
    const e = this.el(); if (e) { e.classList.add('hidden'); e.innerHTML = ''; }
  },
  teardown() {
    if (this.offMsg) { this.offMsg(); this.offMsg = null; }
    if (this.offExpired) { this.offExpired(); this.offExpired = null; }
    this.teardownScan();
    this.menuOpen = false;
  },
  teardownScan() {
    if (this.offQr) { this.offQr(); this.offQr = null; }
    if (this.offConn) { this.offConn(); this.offConn = null; }
    try { window.fanboxWechat && window.fanboxWechat.cancel(); } catch { /* */ }
  },
  renderShell() {
    const e = this.el();
    e.innerHTML = `<div class="wx-bar">
        <span class="wx-dot off" id="wx-dot"></span>
        <span class="wx-name">微信 ClawBot</span>
        <span class="wx-status" id="wx-status"></span>
        <span class="wx-spacer"></span>
        <span class="wx-brain" id="wx-brain">连到 Codex <span class="caret">▾</span></span>
        <button class="wx-x" id="wx-close" title="收起（回到终端）">✕</button>
        <div class="wx-menu hidden" id="wx-menu"></div>
      </div>
      <div class="wx-body">
        <div class="wx-reconnect hidden" id="wx-reconnect">
          <span class="wx-reconnect-msg" id="wx-reconnect-msg"></span>
          <span class="wx-spacer"></span>
          <button class="wx-reconnect-btn" id="wx-reconnect-btn">重新连接</button>
        </div>
        <div class="wx-ctx" id="wx-ctx">
          <div class="wx-meter" id="wx-meter" title="当前对话上下文用量：越满越贵越慢，满了会自动整理"><span class="wx-meter-fill" id="wx-meter-fill"></span></div>
          <span class="wx-meter-txt" id="wx-meter-txt"></span>
          <span class="wx-spacer"></span>
          <button class="wx-ctx-btn" id="wx-compact" title="整理对话：把要点存进记忆，换个轻量上下文接着聊">整理</button>
          <button class="wx-ctx-btn" id="wx-new" title="新对话：归档当前，开个全新的（靠长期记忆续）">新对话</button>
        </div>
        <div class="wx-chat" id="wx-chat"></div>
        <div class="wx-scan hidden" id="wx-scan"></div>
        <div class="wx-viewonly">仅查看手机微信与本机大脑的对话记录，回复请在手机微信进行</div>
      </div>`;
    e.querySelector('#wx-close').onclick = () => this.close();
    e.querySelector('#wx-brain').onclick = (ev) => { ev.stopPropagation(); this.toggleMenu(); };
    e.querySelector('#wx-compact').onclick = (ev) => this.runCtxAction(ev.currentTarget, '整理中…', () => window.fanboxWechat.compact(), '已整理上下文');
    e.querySelector('#wx-new').onclick = (ev) => this.runCtxAction(ev.currentTarget, '处理中…', () => window.fanboxWechat.newConversation(), '已开启新对话');
    e.querySelector('#wx-reconnect-btn').onclick = () => this.connectPhone();
    this.onDoc = (ev) => { if (this.menuOpen && !ev.target.closest('#wx-menu') && !ev.target.closest('#wx-brain')) this.closeMenu(); };
    document.addEventListener('click', this.onDoc, true);
  },
  async detect() {
    this.setConn('checking'); // 打开就给「检测中」即时反馈，别让用户盯着一个不知真假的绿点
    const env = await window.fanboxWechat.env().catch(() => ({}));
    this.targets = (env.targets && env.targets.length) ? env.targets : [{ id: 'codex', label: 'Codex', available: true }, { id: 'claude', label: 'Claude Code', available: true }];
    if (env.target) this.target = env.target;
    this.cwdName = env.cwdName || '';
    this.persona = env.persona || '';
    this.personaDefault = env.personaDefault || '';
    this.syncBar();
    await this.loadChat();
    // 主动探活，拿到权威状态（connected / expired / unreachable / disconnected）
    const r = window.fanboxWechat.check ? await window.fanboxWechat.check().catch(() => ({})) : {};
    this.setConn(r.state || (env.connected ? 'connected' : 'disconnected'));
  },
  label(id) { const t = this.targets.find((x) => x.id === id); return t ? t.label : (id === 'claude' ? 'Claude Code' : 'Codex'); },
  // 连接状态机：连接监测的唯一出口，统一刷点/状态文案/重连横幅/顶栏绿点
  setConn(state) { this.connState = state; this.connected = (state === 'connected'); this.applyConn(); },
  applyConn() {
    const e = this.el(); if (!e) return;
    const map = {
      checking: { cls: 'checking', text: '检测连接中…' },
      connected: { cls: '', text: '已连接' },
      expired: { cls: 'bad', text: '连接已失效' },
      unreachable: { cls: 'bad', text: '连接异常' },
      disconnected: { cls: 'off', text: '未连接' },
      unknown: { cls: 'off', text: '' },
    };
    const m = map[this.connState] || map.unknown;
    const dot = e.querySelector('#wx-dot'); if (dot) dot.className = ('wx-dot ' + m.cls).trim();
    const status = e.querySelector('#wx-status'); if (status) status.textContent = m.text;
    // 失效 / 未连 → 醒目重连横幅（直接弹二维码）；检测中 / 已连 / 临时异常不打扰
    const rc = e.querySelector('#wx-reconnect');
    if (rc) {
      const show = this.connState === 'expired' || this.connState === 'disconnected';
      rc.classList.toggle('hidden', !show);
      if (show) {
        const msg = rc.querySelector('#wx-reconnect-msg'); const btn = rc.querySelector('#wx-reconnect-btn');
        if (msg) msg.textContent = this.connState === 'expired' ? '微信连接已失效，需要重新扫码' : '还没连接手机微信';
        if (btn) btn.textContent = this.connState === 'expired' ? '重新连接' : '连接手机微信';
      }
    }
    this.syncDot(this.connState === 'connected');
  },
  syncBar() {
    const e = this.el(); if (!e) return;
    const brain = e.querySelector('#wx-brain'); if (brain) brain.innerHTML = `连到 ${escapeHtml(this.label(this.target))} <span class="caret">${this.menuOpen ? '▴' : '▾'}</span>`;
    this.applyConn();
  },
  toggleMenu() { this.menuOpen ? this.closeMenu() : this.openMenu(); },
  openMenu() {
    this.menuOpen = true;
    const e = this.el(); const menu = e.querySelector('#wx-menu');
    const item = (id) => {
      const t = this.targets.find((x) => x.id === id) || { available: true };
      const cur = id === this.target;
      return `<div class="wx-mi ${cur ? 'cur' : ''}" data-pick="${id}"${t.available ? '' : ' disabled'}>${escapeHtml(this.label(id))}${cur ? '<span class="ck">✓</span>' : ''}</div>`;
    };
    menu.innerHTML = item('claude') + item('codex') + `<div class="wx-sep"></div>` +
      `<div class="wx-mi" data-act="persona">自定义人格…</div>` +
      (this.connected ? `<div class="wx-mi danger" data-act="disc">断开手机微信</div>` : `<div class="wx-mi" data-act="conn">连接手机微信…</div>`);
    menu.querySelectorAll('[data-pick]').forEach((b) => { b.onclick = () => this.pickTarget(b.dataset.pick); });
    const conn = menu.querySelector('[data-act=conn]'); if (conn) conn.onclick = () => { this.closeMenu(); this.connectPhone(); };
    const disc = menu.querySelector('[data-act=disc]'); if (disc) disc.onclick = () => { this.closeMenu(); this.disconnectPhone(); };
    const pers = menu.querySelector('[data-act=persona]'); if (pers) pers.onclick = () => { this.closeMenu(); this.editPersona(); };
    menu.classList.remove('hidden');
    e.querySelector('#wx-brain').classList.add('open');
    this.syncBar();
  },
  closeMenu() {
    this.menuOpen = false; const e = this.el(); if (!e) return;
    const m = e.querySelector('#wx-menu'); if (m) m.classList.add('hidden');
    const b = e.querySelector('#wx-brain'); if (b) b.classList.remove('open');
    this.syncBar();
  },
  async pickTarget(id) {
    const t = this.targets.find((x) => x.id === id);
    if (t && !t.available) { toast(`本机未检测到 ${this.label(id)}`, true); return; }
    this.target = id; this.closeMenu();
    await window.fanboxWechat.setTarget(id).catch(() => {});
    this.syncBar(); this.loadChat();
  },
  async loadChat() {
    const e = this.el(); const chat = e && e.querySelector('#wx-chat'); if (!chat) return;
    const r = await window.fanboxWechat.conversation().catch(() => ({ messages: [] }));
    const msgs = r.messages || [];
    this.updateMeter(r.tokens, r.budget);
    if (!msgs.length) {
      chat.innerHTML = `<div class="wx-empty">还没有对话。<br>点右上「连到 ${escapeHtml(this.label(this.target))} ▾ → 连接手机微信」，<br>用手机微信遥控本机的 <b>${escapeHtml(this.label(this.target))}</b>，对话记录会显示在这里。</div>`;
      return;
    }
    chat.innerHTML = msgs.map((m) => this.bubble(m)).join('');
    chat.scrollTop = chat.scrollHeight;
  },
  // 上下文用量进度条：满了越贵越慢，≥80% 转红提醒（会自动整理）
  updateMeter(tokens, budget) {
    const e = this.el(); if (!e) return;
    tokens = tokens || 0; budget = budget || 120000;
    const pct = Math.min(100, Math.round((tokens / budget) * 100));
    const fill = e.querySelector('#wx-meter-fill'); const txt = e.querySelector('#wx-meter-txt');
    if (fill) { fill.style.width = pct + '%'; fill.classList.toggle('hot', pct >= 80); }
    if (txt) txt.textContent = tokens ? `${Math.round(tokens / 1000)}k / ${Math.round(budget / 1000)}k` : '';
  },
  // 整理/新对话共用：禁用按钮 + 改文案跑（flush 要一次模型调用，几秒），完事 toast + 刷新
  async runCtxAction(btn, busyText, fn, okText) {
    if (btn.disabled) return;
    const old = btn.textContent; btn.disabled = true; btn.textContent = busyText;
    try { await fn(); toast(okText); } catch { toast('操作失败', true); }
    btn.disabled = false; btn.textContent = old; this.loadChat();
  },
  bubble(m) {
    if (m.role === 'system') return `<div class="wx-sys">${escapeHtml(m.text)}</div>`; // 分隔线/系统提示居中
    const me = m.role === 'user';
    const av = me ? '花' : (this.target === 'claude' ? 'C' : 'CX');
    // bot 回复渲染 markdown（手机大脑常回 **加粗**/列表/`代码`）；user 保持纯文本转义
    const text = me ? escapeHtml(m.text) : this.mdBody(m.text);
    // 用户发来的图片：用 /api/raw 直接读本机收件箱里的原图，点击走全局 lightbox 放大
    const imgs = (m.images || []).map((p) =>
      `<img class="wx-img" src="/api/raw?path=${encodeURIComponent(p)}" loading="lazy" alt="图片" onclick="lightbox(this.dataset.path)" data-path="${escapeHtml(p)}">`
    ).join('');
    const body = imgs ? imgs + (m.text ? `<div class="wx-cap">${text}</div>` : '') : text;
    return `<div class="wx-row ${me ? 'me' : 'bot'}"><div class="wx-av ${me ? 'me' : 'bot'}">${av}</div><div class="wx-bub${me ? '' : ' md'}">${body}</div></div>`;
  },
  mdBody(text) {
    try { if (window.marked && !window.__noMarked) return mdHtml(String(text || ''), { breaks: true, gfm: true }); } catch { /* 退回纯文本 */ }
    return escapeHtml(text).replace(/\n/g, '<br>');
  },
  connectPhone() {
    const e = this.el(); const scan = e.querySelector('#wx-scan');
    scan.innerHTML = `<div class="wx-qr" id="wx-qr"><div class="wx-loading">生成二维码…</div></div>
      <div class="wx-scan-lead">用手机微信扫一扫</div>
      <div class="wx-scan-sub">连上后，微信就能遥控本机的 ${escapeHtml(this.label(this.target))} —— 看代码、跑测试、改 bug，回手机上一句话就行。</div>
      <div class="wx-scan-close" id="wx-scan-close">取消</div>`;
    scan.classList.remove('hidden');
    e.querySelector('#wx-scan-close').onclick = () => { this.teardownScan(); scan.classList.add('hidden'); };
    this.offQr = window.fanboxWechat.onQr((m) => {
      const qr = this.el() && this.el().querySelector('#wx-qr'); if (!qr) return;
      if (m.expired) { qr.innerHTML = `<div class="wx-loading">二维码过期，请重试</div>`; return; }
      qr.innerHTML = m.dataUrl ? `<img src="${m.dataUrl}" alt="二维码">` : `<div class="wx-loading">${escapeHtml(m.content || '二维码生成失败')}</div>`;
    });
    this.offConn = window.fanboxWechat.onConnected(async () => { this.teardownScan(); scan.classList.add('hidden'); this.setConn('connected'); await this.detect(); toast('微信已连接'); });
    window.fanboxWechat.login().then((r) => { if (r && !r.ok) { const qr = this.el() && this.el().querySelector('#wx-qr'); if (qr) qr.innerHTML = `<div class="wx-loading">${escapeHtml(r.error || '登录失败')}</div>`; } });
  },
  // 自定义微信 bot 人格：复用 scan 覆盖层做一个编辑面板
  editPersona() {
    const e = this.el(); const scan = e.querySelector('#wx-scan');
    scan.innerHTML = `<div class="wx-persona">
        <div class="wx-persona-title">微信 bot 人格</div>
        <div class="wx-persona-sub">这段会作为行为指令注入。手机上回复啰嗦时，让它更简洁。</div>
        <textarea class="wx-persona-ta" id="wx-persona-ta" rows="6" placeholder="例如：用中文、简洁、适合手机看…">${escapeHtml(this.persona || '')}</textarea>
        <div class="wx-persona-btns">
          <span class="wx-scan-close" id="wx-persona-reset">恢复默认</span>
          <span class="wx-spacer"></span>
          <span class="wx-scan-close" id="wx-persona-cancel">取消</span>
          <button class="wx-send" id="wx-persona-save">保存</button>
        </div>
      </div>`;
    scan.classList.remove('hidden');
    const ta = scan.querySelector('#wx-persona-ta');
    scan.querySelector('#wx-persona-reset').onclick = () => { ta.value = this.personaDefault || ''; };
    scan.querySelector('#wx-persona-cancel').onclick = () => { scan.classList.add('hidden'); };
    scan.querySelector('#wx-persona-save').onclick = async () => {
      const r = await window.fanboxWechat.setPersona(ta.value).catch(() => ({}));
      this.persona = (r && r.persona) || ta.value;
      scan.classList.add('hidden'); toast('人格已更新');
    };
  },
  async disconnectPhone() { await window.fanboxWechat.disconnect().catch(() => {}); this.setConn('disconnected'); toast('已断开手机微信'); },
  syncDot(on) { const d = $('#wechat-dot'); if (d) d.classList.toggle('hidden', !on); const btn = $('#term-wechat'); if (btn) btn.classList.toggle('on', on); },
};

// ---------- coding agent 启动按钮（#38：内置注册表 + 设置面板开关 + config 自定义） ----------
// 三层：① AGENT_REGISTRY 内置 11 个主流 agent（图标在 /assets/agents/）
//      ② 设置面板（⚙ 滑杆按钮）勾选启用哪些，存 config.json 的 enabledAgents，默认 claude + codex
//      ③ config.json 的 agents 数组做高级自定义：同 id 覆盖内置命令，新 id 追加按钮
// app: true 的是桌面应用（无终端 CLI 形态，官方确认），按钮改为 open -a 拉起，检测走 open -Ra
// sessions: 有会话适配器的 agent 声明续接方式——badge 是项目记忆面板的徽标，resumeCmd 里 {id} 占位符替换成会话 id；
//           没有 sessions 字段 = 该 agent 暂不支持会话回溯（服务端也没有对应适配器）
const AGENT_REGISTRY = [
  { id: 'claude', label: 'Claude Code', cmd: 'claude --dangerously-skip-permissions', bin: 'claude', install: 'npm install -g @anthropic-ai/claude-code', sessions: { badge: 'C', resumeCmd: 'claude --dangerously-skip-permissions --resume {id}' } },
  // ==== 二开: cockpit —— 内置 Google Antigravity (agy) 与 Devin CLI 启动与续接注册 ====
  { id: 'agy', label: 'Antigravity', cmd: 'agy', bin: 'agy', install: 'https://antigravity.google/cli', sessions: { badge: 'A', resumeCmd: 'agy --conversation {id}' } },
  { id: 'devin', label: 'Devin', cmd: 'devin', bin: 'devin', install: 'https://devin.ai/cli', sessions: { badge: 'D', resumeCmd: 'devin -r {id}' } },
  { id: 'codex', label: 'Codex', cmd: 'codex', bin: 'codex', install: 'npm install -g @openai/codex', sessions: { badge: '>_', resumeCmd: 'codex resume {id}' } },
  { id: 'hermes', label: 'Hermes Agent', cmd: 'hermes', bin: 'hermes', install: 'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash' },
  { id: 'openclaw', label: 'OpenClaw', cmd: 'openclaw', bin: 'openclaw', install: 'npm install -g openclaw' },
  { id: 'kimi', label: 'Kimi Code', cmd: 'kimi', bin: 'kimi', install: 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash', sessions: { badge: 'K', resumeCmd: 'kimi -S {id}' } },
  { id: 'zcode', label: 'ZCode', cmd: 'open -a ZCode', app: 'ZCode', install: 'https://zcode.z.ai （桌面应用，官网下载 dmg）' },
  { id: 'opencode', label: 'opencode', cmd: 'opencode', bin: 'opencode', install: 'curl -fsSL https://opencode.ai/install | bash', sessions: { badge: 'oc', resumeCmd: 'opencode -s {id}' } },
  { id: 'pi', label: 'pi', cmd: 'pi', bin: 'pi', install: 'curl -fsSL https://pi.dev/install.sh | sh' },
  { id: 'codebuddy', label: 'CodeBuddy', cmd: 'codebuddy', bin: 'codebuddy', install: 'npm install -g @tencent-ai/codebuddy-code' },
  { id: 'workbuddy', label: 'WorkBuddy', cmd: 'open -a WorkBuddy', app: 'WorkBuddy', install: 'https://codebuddy.cn/work （桌面应用，官网下载）' },
  { id: 'qoder', label: 'Qoder CLI', cmd: 'qodercli', bin: 'qodercli', install: 'curl -fsSL https://qoder.com/install | bash' },
];
const AGENT_DEFAULTS = ['claude', 'codex'];
const agentState = { enabled: null, custom: [] };
const agentIconCache = new Map();

async function agentIconHtml(id) {
  const key = String(id).replace(/[^\w-]/g, '');
  if (agentIconCache.has(key)) return agentIconCache.get(key);
  let html = '';
  try {
    const r = await fetch(`/assets/agents/${key}.svg`);
    if (r.ok) { const t = (await r.text()).trim(); if (t.startsWith('<svg') || t.startsWith('<?xml')) html = t; }
  } catch { /* 没图标走缩写兜底 */ }
  if (!html) {
    try {
      const r = await fetch(`/assets/agents/${key}.png`, { method: 'HEAD' });
      if (r.ok) html = `<img src="/assets/agents/${key}.png" alt="">`;
    } catch { /* 同上 */ }
  }
  agentIconCache.set(key, html);
  return html;
}

async function loadAgents() {
  try {
    const r = await api('/api/agents');
    agentState.enabled = Array.isArray(r.enabled) && r.enabled.length ? r.enabled : null;
    agentState.custom = Array.isArray(r.custom) ? r.custom : [];
  } catch { agentState.enabled = null; agentState.custom = []; }
}

// 生效的按钮清单：面板勾选管显隐；custom 同 id 只覆盖 label/cmd，不影响显隐；custom 新 id 恒显示追加在后
function activeAgents() {
  const on = new Set(agentState.enabled || AGENT_DEFAULTS);
  const byId = new Map(agentState.custom.filter((a) => a && a.id && typeof a.cmd === 'string' && a.cmd).map((a) => [String(a.id), a]));
  const list = [];
  for (const a of AGENT_REGISTRY) {
    const ov = byId.get(a.id); byId.delete(a.id);
    if (!on.has(a.id)) continue;
    list.push(ov ? { ...a, label: ov.label || a.label, cmd: ov.cmd } : a);
  }
  for (const [id, a] of byId) list.push({ id, label: a.label || id, cmd: a.cmd });
  return list;
}

async function renderAgentButtons() {
  const anchor = $('#agent-config');
  anchor.parentElement.querySelectorAll('button[data-agent]').forEach((b) => b.remove());
  for (const a of activeAgents()) {
    const b = document.createElement('button');
    b.className = 'agent-launch';
    b.dataset.agent = a.id;
    b.id = 'term-' + String(a.id).replace(/[^\w-]/g, '');
    b.title = a.app ? `打开 ${a.label} 桌面应用（该产品无终端 CLI 形态）` : `启动 ${a.label}：空闲终端就地启动，正跑着任务则新开标签`;
    b.innerHTML = (await agentIconHtml(a.id)) || `<span class="agent-abbr">${escapeHtml(String(a.label || a.id).slice(0, 2))}</span>`;
    b.onclick = () => { wechatView.close(); term.launchAgent(a.cmd); };
    anchor.parentElement.insertBefore(b, anchor);
  }
}

// 设置面板：勾选即生效；未安装的显示「未装」，点它复制安装命令
// ==== 二开: 终端字体本机可用探测（Canvas 度量对比，仅展示本机真实已安装字体，选中即生效）====
const TERM_FONT_GROUPS = [
  {
    label: '等宽编程字体',
    fonts: [
      { value: 'Cascadia Mono', label: 'Cascadia Mono' },
      { value: 'Cascadia Code', label: 'Cascadia Code' },
      { value: 'JetBrainsMono Nerd Font', label: 'JetBrainsMono Nerd Font' },
      { value: 'JetBrains Mono', label: 'JetBrains Mono' },
      { value: 'Sarasa Mono SC', label: '更纱黑体 (Sarasa Mono SC)' },
      { value: 'Maple Mono NF CN', label: 'Maple Mono NF CN' },
      { value: 'Maple Mono', label: 'Maple Mono' },
      { value: 'FiraCode Nerd Font', label: 'FiraCode Nerd Font' },
      { value: 'Fira Code', label: 'Fira Code' },
      { value: 'MesloLGS NF', label: 'MesloLGS NF' },
      { value: 'Hack Nerd Font', label: 'Hack Nerd Font' },
      { value: 'Hack', label: 'Hack' },
      { value: 'Source Code Pro', label: 'Source Code Pro' },
      { value: 'IBM Plex Mono', label: 'IBM Plex Mono' },
      { value: 'Iosevka', label: 'Iosevka' },
      { value: 'Ubuntu Mono', label: 'Ubuntu Mono' },
      { value: 'PT Mono', label: 'PT Mono' },
      { value: 'SF Mono', label: 'SF Mono' },
      { value: 'Menlo', label: 'Menlo' },
      { value: 'Monaco', label: 'Monaco' },
      { value: 'Consolas', label: 'Consolas' },
      { value: 'Lucida Console', label: 'Lucida Console' },
      { value: 'Lucida Sans Typewriter', label: 'Lucida Sans Typewriter' },
      { value: 'Courier New', label: 'Courier New' },
      { value: 'NSimSun', label: '新宋体 (NSimSun)' },
    ],
  },
  {
    label: '清晰中文 / 现代字体',
    fonts: [
      { value: 'Microsoft YaHei UI', label: '微软雅黑 UI (Microsoft YaHei UI)' },
      { value: 'Microsoft YaHei', label: '微软雅黑 (Microsoft YaHei)' },
      { value: 'Noto Sans SC', label: '思源黑体 (Noto Sans SC)' },
      { value: 'DengXian', label: '等线 (DengXian)' },
      { value: 'PingFang SC', label: '苹方 (PingFang SC)' },
      { value: 'Segoe UI', label: 'Segoe UI' },
    ],
  },
];
let _termFontCache = null;
function detectInstalledTermFonts() {
  if (_termFontCache) return _termFontCache;
  let ctx = null;
  try { ctx = document.createElement('canvas').getContext('2d'); } catch { /* */ }
  const isAvail = (name) => {
    if (!ctx) return true;
    const bases = ['monospace', 'sans-serif', 'serif'];
    const sample = 'mmmmmmmmmmlli10OQWM|中文测试';
    return bases.some((base) => {
      ctx.font = `72px ${base}`;
      const bw = ctx.measureText(sample).width;
      ctx.font = `72px "${name}", ${base}`;
      return Math.abs(ctx.measureText(sample).width - bw) > 0.1;
    });
  };
  const out = TERM_FONT_GROUPS.map((g) => ({
    label: g.label,
    fonts: g.fonts.filter((f) => isAvail(f.value)),
  })).filter((g) => g.fonts.length > 0);
  _termFontCache = out;
  return out;
}
function buildTermFontSelectHtml(curFontVal) {
  const groups = detectInstalledTermFonts();
  const known = new Set(groups.flatMap((g) => g.fonts.map((f) => f.value)));
  const cleanCur = String(curFontVal || '').trim();
  const hasCur = !cleanCur || known.has(cleanCur);
  let html = `<option value=""${!cleanCur ? ' selected' : ''}>皮肤默认</option>`;
  if (cleanCur && !hasCur) {
    html += `<option value="${escapeHtml(cleanCur)}" selected>${escapeHtml(cleanCur)}（当前）</option>`;
  }
  for (const g of groups) {
    html += `<optgroup label="${escapeHtml(g.label)}">`;
    for (const f of g.fonts) {
      html += `<option value="${escapeHtml(f.value)}"${cleanCur === f.value ? ' selected' : ''}>${escapeHtml(f.label)}</option>`;
    }
    html += '</optgroup>';
  }
  html += '<option value="__custom__">自定义字体…</option>';
  return html;
}

const agentsPop = {
  el: null, which: null,
  toggle() { if (this.el) this.close(); else this.open(); },
  close() { if (!this.el) return; this.el.remove(); this.el = null; document.removeEventListener('mousedown', this._out, true); },
  open() {
    const on = new Set(agentState.enabled || AGENT_DEFAULTS);
    const pop = document.createElement('div');
    pop.className = 'agents-pop';
    const agyOnly = isAgyOnly();
    const defFontName = isWinPlatform() ? 'Cascadia Mono' : 'PT Mono';
    const savedFont = localStorage.getItem('fb_term_font');
    const detectedSet = new Set(detectInstalledTermFonts().flatMap((g) => g.fonts.map((f) => f.value)));
    const curFontVal = savedFont === null ? (detectedSet.has(defFontName) ? defFontName : '') : savedFont;
    const curWeight = String(term.fontWeight());
    pop.innerHTML = `${agyOnly ? '' : `<div class="ap-head">一键启动的 coding agent</div>
      <div class="ap-list">${AGENT_REGISTRY.map((a) => `
        <label class="ap-row" data-id="${a.id}">
          <input type="checkbox" ${on.has(a.id) ? 'checked' : ''}>
          <span class="ap-ic" data-ic="${a.id}"></span>
          <span class="ap-name">${escapeHtml(a.label)}</span>
          <span class="ap-flag" data-flag="${a.id}"></span>
        </label>`).join('')}</div>`}
      <div class="ap-head${agyOnly ? '' : ' ap-sub'}">终端渲染</div>
      <label class="ap-row" data-webgl title="核显异常或长中文输出偶发乱码时可关掉：改用兼容渲染（DOM），立即生效">
        <input type="checkbox" ${(() => { try { return localStorage.getItem('fanbox.noWebgl') === '1' ? '' : 'checked'; } catch { return 'checked'; } })()}>
        <span class="ap-name">WebGL 加速渲染</span>
      </label>
      <div class="ap-row ap-font" title="下拉选择本机已安装字体，选中后立即对所有终端标签实时生效（可连续切换对比）">
        <span class="ap-name">字体</span>
        <select class="ap-font-family">${buildTermFontSelectHtml(curFontVal)}</select>
        <input type="number" class="ap-font-size" min="9" max="32" step="1" value="${term.fontSize()}"> px
      </div>
      <div class="ap-row ap-font" title="调节终端字重（默认 500；低 DPI 屏 500 更清晰，高分屏可改 400）">
        <span class="ap-name">字重</span>
        <select class="ap-font-weight">
          ${['300', '400', '500', '600', '700'].map((w) => `<option value="${w}"${curWeight === w ? ' selected' : ''}>${w}</option>`).join('')}
        </select>
      </div>
      <div class="ap-row ap-font ap-bg" title="终端垫一张背景图，上面盖半透明黑蒙版——文字看得清，皮肤也在。选图后拖滑杆调蒙版深浅；「清除」回纯色背景">
        <span class="ap-name">皮肤</span>
        <button class="ghost-btn ap-bg-pick">${term.bgImage() ? '换图' : '选图'}</button>
        <input type="range" class="ap-bg-mask" min="0" max="95" step="5" value="${term.bgMask()}" title="蒙版深浅">
        <button class="ghost-btn ap-bg-clear"${term.bgImage() ? '' : ' disabled'}>清除</button>
      </div>
      <div class="ap-row ap-font ap-scroll" title="滚轮一格滚多少行的倍率（1–15x）。改完对所有终端标签立即生效；按住 Alt 滚再快 5 倍">
        <span class="ap-name">滚速</span>
        <input type="range" class="ap-scroll-sens" min="1" max="15" step="1" value="${Number(localStorage.getItem('fb_term_scroll')) || 3}">
        <span class="ap-scroll-val">${Number(localStorage.getItem('fb_term_scroll')) || 3}x</span>
      </div>
      <label class="ap-row" data-clean-copy title="复制终端内容时自动清掉行尾填充空格、剥离 TUI 左边距（保留子级与代码相对缩进）并还原按屏宽硬切的折行；右键可选「复制原文」">
        <input type="checkbox" ${term.cleanCopyEnabled() ? 'checked' : ''}>
        <span class="ap-name">复制清理空格与折行</span>
      </label>
      <label class="ap-row" data-sb-guard title="agy 多行输入撑高覆写顶行时自动保护回滚历史，缩回/提交精准去重">
        <input type="checkbox" ${term.scrollbackGuardEnabled() ? 'checked' : ''}>
        <span class="ap-name">agy 多行防吞行守卫</span>
      </label>
      <div class="ap-head ap-sub">${agyOnly ? '维护与存档' : 'Agent 互控'}</div>
      ${agyOnly ? '' : `<div class="ap-row" title="装进 ~/.claude/skills 后，翻箱终端里的 claude 就能指挥兄弟窗口：新开窗口 / 读输出 / 发指令 / 等结果">
        <span class="ap-name">fanbox-agent skill</span>
        <span class="ap-flag" data-skill-flag="fanbox-agent"></span>
      </div>`}
      <div class="ap-row" data-snap-entry title="查看与清理 ~/.fanbox/snapshots 回合存档磁盘占用，或将当前项目回滚到之前某轮">
        <span class="ap-name">回合存档与空间清理</span>
        <span class="ap-flag" style="cursor:pointer">打开</span>
      </div>
      <div class="ap-foot">${agyOnly ? '反重力 + GPT 双引擎驾驶舱 · 设置即改即生效' : '勾选即生效 · 点「未装」复制安装命令<br>高级：~/.fanbox/config.json 的 agents 数组可自定义命令 / 加新 agent'}</div>`;
    document.body.appendChild(pop);
    const r = $('#agent-config').getBoundingClientRect();
    pop.style.top = Math.round(r.bottom + 6) + 'px';
    pop.style.right = Math.max(8, Math.round(window.innerWidth - r.right - 8)) + 'px';
    this.el = pop;
    if (!agyOnly) {
      AGENT_REGISTRY.forEach(async (a) => { const el = pop.querySelector(`[data-ic="${a.id}"]`); const ic = await agentIconHtml(a.id); if (el) el.innerHTML = ic || `<span class="agent-abbr">${escapeHtml(a.label.slice(0, 2))}</span>`; });
      this.markInstalled(pop);
      this.markSkill(pop);
    }
    // ==== 二开: cockpit ==== 驾驶舱藏了文件状态栏，在设置面板留一个回合存档清理入口
    const snapRow = pop.querySelector('[data-snap-entry]');
    if (snapRow) snapRow.onclick = () => {
      this.close();
      const cur = term.sessions.find((x) => x.id === term.active);
      snapshotPanel((cur && (cur.claudeProj || cur.cwd || cur.startDir)) || state.cwd || state.home);
    };
    const wgCb = pop.querySelector('[data-webgl] input');
    if (wgCb) wgCb.onchange = () => { term.setWebgl(wgCb.checked); toast(wgCb.checked ? 'WebGL 渲染已开启' : '已切换兼容渲染（修中文乱码）'); };
    // ==== 二开: 终端字体下拉选择（选中即对所有终端实时生效；支持键盘上下对比与自定义输入）====
    const famIn = pop.querySelector('.ap-font-family'), sizeIn = pop.querySelector('.ap-font-size');
    if (famIn && sizeIn) {
      let lastValidFont = famIn.value;
      const applyFont = async () => {
        if (famIn.value === '__custom__') {
          const custom = await inputDialog('自定义终端字体', lastValidFont || '', '输入本机已安装的字体名称（留空恢复皮肤默认）');
          if (custom === null) { famIn.value = lastValidFont; return; }
          const v = custom.trim();
          lastValidFont = v;
          term.setFont(v, Number(sizeIn.value) || 18);
          famIn.innerHTML = buildTermFontSelectHtml(v);
          famIn.value = v;
          toast(v ? '字体已切换为 ' + v : '已恢复皮肤默认字体');
          return;
        }
        lastValidFont = famIn.value;
        term.setFont(famIn.value, Number(sizeIn.value) || 18);
        toast(famIn.value ? '字体已切换为 ' + famIn.value : '已恢复皮肤默认字体');
      };
      const applySize = () => { term.setFont(undefined, Number(sizeIn.value) || 18); };
      famIn.onchange = applyFont;
      sizeIn.onchange = applySize;
      sizeIn.oninput = () => { const n = Number(sizeIn.value); if (n >= 9 && n <= 32) term.setFont(undefined, n); };
      [famIn, sizeIn].forEach((el) => { el.addEventListener('keydown', (ev) => { ev.stopPropagation(); if (ev.key === 'Enter' && el === sizeIn) { ev.preventDefault(); applySize(); toast('字号已更新'); } }); });
    }
    // ==== 二开: 终端皮肤垫图（选图 → 即时生效；滑杆调蒙版；清除回纯色）====
    const bgPick = pop.querySelector('.ap-bg-pick'), bgMask = pop.querySelector('.ap-bg-mask'), bgClear = pop.querySelector('.ap-bg-clear');
    if (bgPick && bgMask && bgClear) {
      bgPick.onclick = async () => {
        if (!window.fanboxUi || !window.fanboxUi.pickImage) { toast('选图需要桌面版（重启 App 后生效）', true); return; }
        const r = await window.fanboxUi.pickImage().catch(() => null);
        if (!r || !r.ok) return;
        term.setBg(r.path, undefined);
        bgPick.textContent = '换图'; bgClear.disabled = false;
        toast('终端皮肤已设置，拖滑杆调蒙版深浅');
      };
      bgMask.oninput = () => { term.setBg(undefined, Number(bgMask.value)); };
      bgClear.onclick = () => { term.setBg('', undefined); bgPick.textContent = '选图'; bgClear.disabled = true; toast('已恢复纯色背景'); };
    }
    // ==== 二开: 滚轮速度（拖动即生效，作用于所有已开 tab——xterm options 运行时可改）====
    const scrollIn = pop.querySelector('.ap-scroll-sens'), scrollVal = pop.querySelector('.ap-scroll-val');
    if (scrollIn && scrollVal) {
      scrollIn.oninput = () => {
        const v = Math.max(1, Math.min(15, Number(scrollIn.value) || 3));
        scrollVal.textContent = v + 'x';
        localStorage.setItem('fb_term_scroll', String(v));
        term.sessions.forEach((s) => { try { s.xterm.options.scrollSensitivity = v; } catch { /* */ } });
      };
    }
    // ==== 二开: 终端复制净化开关（默认开启，右键留「复制原文」逃生口）====
    const fwSel = pop.querySelector('.ap-font-weight');
    if (fwSel) {
      fwSel.onchange = () => {
        term.setFont(undefined, undefined, fwSel.value);
        toast('字重已切换为 ' + fwSel.value);
      };
    }
    const ccCb = pop.querySelector('[data-clean-copy] input');
    if (ccCb) ccCb.onchange = () => {
      term.setCleanCopy(ccCb.checked);
      toast(ccCb.checked ? '已开启终端复制空格与折行清理' : '已关闭终端复制清理（恢复原样复制）');
    };
    const sbCb = pop.querySelector('[data-sb-guard] input');
    if (sbCb) sbCb.onchange = () => {
      term.setScrollbackGuard(sbCb.checked);
      toast(sbCb.checked ? '已开启 agy 内联多行防吞行守卫' : '已关闭 agy 防吞行守卫');
    };
    // ==== 二开 end ====
    pop.querySelectorAll('.ap-list .ap-row input').forEach((cb) => {
      cb.onchange = async () => {
        const ids = [...pop.querySelectorAll('.ap-list .ap-row input:checked')].map((x) => x.closest('.ap-row').dataset.id);
        agentState.enabled = ids.length ? ids : null;
        renderAgentButtons();
        try { await apiPost('/api/agents', { enabled: ids }); } catch { toast('保存失败', true); }
      };
    });
    this._out = (ev) => { if (!pop.contains(ev.target) && !$('#agent-config').contains(ev.target)) this.close(); };
    document.addEventListener('mousedown', this._out, true);
  },
  // 内置 skill 安装状态：未装 →「安装」可点；装过但内容旧 →「可更新」可点；最新 →「已装 ✓」
  async markSkill(pop) {
    const f = pop.querySelector('[data-skill-flag="fanbox-agent"]');
    if (!f) return;
    let st = null;
    try { st = ((await api('/api/skills/builtin')).skills || []).find((s) => s.id === 'fanbox-agent'); } catch { /* */ }
    if (!st) { f.textContent = '不可用'; return; }
    const set = (txt, click) => { f.textContent = txt; f.onclick = click || null; f.style.cursor = click ? 'pointer' : ''; };
    if (st.installed && st.upToDate) return set('已装 ✓');
    set(st.installed ? '可更新' : '安装', async (ev) => {
      ev.preventDefault();
      const r = await apiPost('/api/skills/install-builtin', { id: 'fanbox-agent' }).catch(() => null);
      if (r && r.ok) { set('已装 ✓'); toast('fanbox-agent skill 已装进 ~/.claude/skills，终端里的 claude 即刻可用'); }
      else toast('安装失败' + (r && r.error ? '：' + r.error : ''), true);
    });
  },
  async markInstalled(pop) {
    if (!this.which) {
      const bins = AGENT_REGISTRY.filter((a) => a.bin).map((a) => a.bin).join(',');
      const apps = AGENT_REGISTRY.filter((a) => a.app).map((a) => a.app).join(',');
      try { this.which = await api(`/api/agents/which?bins=${bins}&apps=${encodeURIComponent(apps)}`); } catch { this.which = {}; return; }
    }
    for (const a of AGENT_REGISTRY) {
      const f = pop.querySelector(`[data-flag="${a.id}"]`);
      if (!f || this.which[a.bin || a.app] !== false) continue;
      f.textContent = '未装';
      f.title = '点击复制安装命令：' + a.install;
      f.onclick = (ev) => { ev.preventDefault(); navigator.clipboard.writeText(a.install).then(() => toast('已复制安装命令')); };
    }
  },
};

async function bindAgentButtons() {
  $('#agent-config').onclick = () => agentsPop.toggle();
  await loadAgents();
  await renderAgentButtons();
}

// ---------- 事件绑定 ----------
function bindEvents() {
  // 顶栏窄时分级藏低频控件（观测自身宽度而非视口——侧栏会吃掉一截且可折叠）
  const tb = $('#topbar');
  new ResizeObserver((es) => {
    const w = es[0].contentRect.width;
    tb.classList.toggle('tb-sm', w < 980);
    tb.classList.toggle('tb-xs', w < 880);
    tb.classList.toggle('tb-xxs', w < 790);
    tb.classList.toggle('tb-min', w < 660);
  }).observe(tb);
  // 文件区被终端/预览压窄时，列表列让位：名称优先，先藏「大小」再藏「修改时间」（#49）
  const fa = $('#file-area');
  new ResizeObserver((es) => {
    const w = es[0].contentRect.width;
    fa.classList.toggle('fa-narrow', w < 620);
    fa.classList.toggle('fa-tight', w < 460);
  }).observe(fa);
  // ←/↑ 顶栏按钮已删（与面包屑功能重复、且和 macOS 红绿灯冲突）；后退/上一级保留 ⌘[ 和 Backspace 快捷键
  $('#preview-close').onclick = closePreview;
  $('#cmdk-trigger').onclick = () => cmdk.open();
  $('#btn-recent').onclick = showRecent;
  $('#btn-changes').onclick = () => toggleChangesPanel();
  $('#term-wechat').onclick = () => wechatView.toggle();
  // 启动时点一下连接状态，连着就给终端里的微信按钮点绿点（不挡初始化）
  if (window.fanboxWechat) window.fanboxWechat.env().then((e) => wechatView.syncDot(!!(e && e.connected))).catch(() => {});
  $('#btn-terminal').onclick = () => term.toggle();
  bindAgentButtons();
  usagePanel.bind();
  shotTray.init();
  $('#skills-entry').onclick = () => skillsView.show();
  $('#cron-entry').onclick = () => cronPanel.show();
  $('#term-newtab').onclick = () => { wechatView.close(); term.newTab(); };
  $('#term-max').onclick = () => term.toggleMax();
  // 双击终端顶栏空白处（避开标签/按钮/输入框）= 铺满终端：agent 交互窗口最重要，给它一键放到最大
  $('.term-head').addEventListener('dblclick', (ev) => {
    if (ev.target.closest('button, .term-tab, input')) return;
    term.toggleMax();
  });
  $('#term-dock').onclick = () => term.setDock(term.dock === 'bottom' ? 'right' : 'bottom');
  $('#term-replay').onclick = () => player.open();
  const muteBtn = $('#term-mute');
  const syncMute = () => { muteBtn.textContent = state.muted ? '🔕' : '🔔'; muteBtn.title = state.muted ? '通知与提示音已关（点击开启）' : '通知与提示音已开（点击免打扰）'; };
  syncMute();
  muteBtn.onclick = () => { state.muted = !state.muted; localStorage.setItem('fb_muted', state.muted ? '1' : '0'); syncMute(); if (!state.muted) playChime('tick'); };
  $('#term-close').onclick = () => term.close();
  $('#btn-sidebar').onclick = () => toggleSidebar();
  $('#file-follow').onclick = () => setFileFollow(!follow.on);
  // 定位文件按钮已撤（双击终端 tab 即可定位，见 term.locateCwd / renderTabs 的 ondblclick）
  // 终端随窗口尺寸变化重排，避免 TUI 错位
  window.addEventListener('resize', () => { term.fitActive(); if (cockpitOn()) applyPreviewSize(); }); // ==== 二开: 窗口缩放时重算浮层预览上限 ====
  if (window.ResizeObserver) new ResizeObserver(() => term.fitActive()).observe($('#xterm-host'));
  bindTerminalResizer();
  // 拖拽文件/文件夹到终端 → 插入路径
  const tp = $('#terminal-panel');
  tp.addEventListener('dragover', (ev) => {
    const t = ev.dataTransfer.types;
    if (t.includes('application/x-fanbox-tab')) return; // ==== 二开 ==== tab 排序拖拽，不是文件投喂
    if (ev.target && ev.target.closest && ev.target.closest('#preview')) { tp.classList.remove('term-drop'); return; } // ==== 二开: cockpit ==== 右侧预览内拖拽不触发终端投喂
    if (!t.includes('Files') && !t.includes('application/x-fanbox-path') && !t.includes('text/plain')) return;
    ev.preventDefault(); ev.dataTransfer.dropEffect = 'copy'; tp.classList.add('term-drop');
  });
  tp.addEventListener('dragleave', (ev) => { if (!tp.contains(ev.relatedTarget)) tp.classList.remove('term-drop'); });
  tp.addEventListener('drop', async (ev) => {
    if (ev.target && ev.target.closest && ev.target.closest('#preview')) { tp.classList.remove('term-drop'); return; } // ==== 二开: cockpit ====
    ev.preventDefault(); tp.classList.remove('term-drop');
    // 系统拖入（Finder 文件 / 截图浮窗缩略图）：有真实路径直接用；file-promise 没路径就落盘临时目录
    const files = ev.dataTransfer.files ? [...ev.dataTransfer.files] : [];
    if (files.length && window.fanboxDrop) {
      for (const f of files) {
        let p = window.fanboxDrop.pathForFile(f);
        if (!p) {
          const r = await window.fanboxDrop.saveTemp(f.name, await f.arrayBuffer()).catch(() => null);
          if (r && r.ok) p = r.path;
        }
        if (p) term.insertPath(p);
      }
      return;
    }
    // skill 行拖进终端：注入 /name 或 $name（按会话里跑的 agent），不是当路径插
    const sk = ev.dataTransfer.getData('application/x-fanbox-skill');
    if (sk) { invokeSkillInTerm(sk); return; }
    const p = ev.dataTransfer.getData('application/x-fanbox-path') || ev.dataTransfer.getData('text/plain');
    if (p) term.insertPath(p);
  });
  // 全局兜底：文件拖到窗口其它区域松手时，阻止 Electron 导航到 file:// 顶掉整个界面
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());
  // 文件区空白处双击/右键 → 新建菜单（#7：右键空白是更普遍的肌肉记忆）
  const blankMenu = (e) => {
    if (e.target.closest('.item') || e.target.closest('.row')) return; // 条目自身的菜单不抢
    e.preventDefault();
    popupMenu(e, [
      { label: '新建文件夹…', fn: () => doCreate('dir') },
      { label: '新建文件…', fn: () => doCreate('file') },
      { sep: true },
      { label: 'AI 整理…', fn: () => organizeLaunch(state.cwd) },
      { label: '磁盘占用透视', fn: () => diskPanel(state.cwd) },
    ]);
  };
  $('#file-area').addEventListener('dblclick', blankMenu);
  $('#file-area').addEventListener('contextmenu', blankMenu);
  // 拖入文件区 = 存进当前目录；拖到某文件夹图标上 = 存进那个文件夹（截图浮窗、Finder 文件都行）。
  // 接两类：①「外部文件」拖入（dataTransfer 里有 Files）；② app 内/外部图片拖入（带 text/uri-list 的 <img>，如微信收到的图、预览里的图）。
  // fanbox 内部路径拖拽（带 application/x-fanbox-path，拖去终端用）排除在外，不受影响。
  const fileArea = $('#file-area');
  const droppableTypes = (t) => t.includes('Files') || (t.includes('text/uri-list') && !t.includes('application/x-fanbox-path'));
  const clearDropHi = () => { fileArea.classList.remove('area-drop'); fileArea.querySelectorAll('.item.drop-into').forEach((x) => x.classList.remove('drop-into')); };
  fileArea.addEventListener('dragover', (ev) => {
    if (state.skillsMode || !droppableTypes(ev.dataTransfer.types)) return;
    ev.preventDefault(); ev.dataTransfer.dropEffect = 'copy';
    const item = ev.target.closest('.item');
    const idx = item ? Number(item.dataset.idx) : -1;
    const overDir = idx >= 0 && state.visible[idx] && state.visible[idx].isDir ? item : null;
    if (overDir) { if (!overDir.classList.contains('drop-into')) { clearDropHi(); overDir.classList.add('drop-into'); } }
    else { fileArea.querySelectorAll('.item.drop-into').forEach((x) => x.classList.remove('drop-into')); fileArea.classList.add('area-drop'); }
  });
  fileArea.addEventListener('dragleave', (ev) => { if (!fileArea.contains(ev.relatedTarget)) clearDropHi(); });
  fileArea.addEventListener('drop', async (ev) => {
    const dt = ev.dataTransfer;
    const hasFiles = dt.files && dt.files.length;
    const url = (!hasFiles && dt.types.includes('text/uri-list') && !dt.types.includes('application/x-fanbox-path')) ? dt.getData('text/uri-list') : '';
    if (state.skillsMode || (!hasFiles && !url)) return;
    ev.preventDefault(); clearDropHi();
    const item = ev.target.closest('.item');
    const idx = item ? Number(item.dataset.idx) : -1;
    const over = idx >= 0 ? state.visible[idx] : null;
    const dir = over && over.isDir ? over.path : state.cwd;
    if (hasFiles) await dropFilesInto(dt.files, dir);
    else await dropUrlInto(url, dir);
  });
  $('#content').addEventListener('contextmenu', (e) => { if (!e.target.closest('#file-area')) blankMenu(e); });
  document.addEventListener('click', (e) => { if (!e.target.closest('#context-menu')) closeContextMenu(); });
  window.addEventListener('blur', closeContextMenu);
  $('#scope-toggle').onclick = () => cmdk.toggleScope();

  $('#toggle-hidden').checked = state.showHidden;
  $('#toggle-hidden').onchange = (e) => { state.showHidden = e.target.checked; localStorage.setItem('fb_hidden', state.showHidden ? '1' : '0'); renderFiles(); };

  $('#sort-seg').querySelectorAll('button').forEach((b) => {
    b.classList.toggle('active', b.dataset.sort === state.sort);
    b.onclick = () => { state.sort = b.dataset.sort; localStorage.setItem('fb_sort', state.sort); $('#sort-seg').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b)); renderFiles(); };
  });
  $('#view-seg').querySelectorAll('button').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === state.view);
    b.onclick = () => { state.view = b.dataset.view; localStorage.setItem('fb_view', state.view); $('#view-seg').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b)); updateGridSizeVisibility(); renderFiles(); };
  });
  $('#gridsize-seg').querySelectorAll('button').forEach((b) => {
    b.classList.toggle('active', b.dataset.size === state.gridSize);
    b.onclick = () => { state.gridSize = b.dataset.size; localStorage.setItem('fb_gridsize', state.gridSize); $('#gridsize-seg').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b)); renderFiles(); };
  });
  updateGridSizeVisibility();

  $('#cmdk-input').oninput = (e) => cmdk.search(e.target.value);
  $('#cmdk').onclick = (e) => { if (e.target.id === 'cmdk') cmdk.close(); };

  // 启动必为干净态：录像弹窗永远不在 app 打开时默认显示（HTML 已带 hidden，这里再兜一道）
  try { $('#replay-overlay').classList.add('hidden'); } catch { /* */ }
  // 录像弹窗的「保命逃生口」：不管 player 内部状态坏没坏，ESC 一定先把弹窗 DOM 藏掉，绝不困住用户
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#replay-overlay').classList.contains('hidden')) {
      $('#replay-overlay').classList.add('hidden');
      try { player.close(); } catch { /* player 坏了也没关系，上面已经把弹窗藏了 */ }
    }
  }, true);
  document.addEventListener('keydown', (e) => {
    if (!$('#replay-overlay').classList.contains('hidden')) return; // 录像回放开着时，交给它自己的快捷键
    // ==== 二开: win-agy —— 全局前置 IME 组合输入门禁，严禁抢占中文输入法组合态 ====
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape' && $('#context-menu')) { closeContextMenu(); return; }
    const activeInTerm = !!document.activeElement?.closest('.xterm');
    const activeInPreview = !!document.activeElement?.closest('#preview');
    // ==== 二开: term-search 快捷键（Ctrl/⌘+F 当前 Tab / Shift+F 全部 Tab / Ctrl/⌘+G 与 F3 翻跳 / Esc 关闭）====
    if (typeof termSearch !== 'undefined') {
      const isMac = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || '');
      const primary = isMac ? (e.metaKey && !e.ctrlKey) : (e.ctrlKey && !e.metaKey);
      if (primary && !e.altKey && (e.key === 'f' || e.key === 'F')) {
        // 焦点在右侧预览/Monaco 时放行给编辑器查找；Shift+F 始终唤起跨 Tab 终端检索
        if (e.shiftKey || !activeInPreview) {
          if (term.available() && term.sessions.length) {
            e.preventDefault();
            termSearch.open(e.shiftKey ? 'all' : 'current');
            return;
          }
        }
      }
      if (((primary && !e.altKey && (e.key === 'g' || e.key === 'G')) || (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'F3')) && termSearch.isOpen()) {
        e.preventDefault();
        termSearch.step(e.shiftKey ? -1 : 1);
        return;
      }
      if (e.key === 'Escape' && termSearch.isOpen()) {
        e.preventDefault();
        termSearch.close(true);
        return;
      }
    }
    // ==== /二开: term-search ====
    const cmdkOpen = !$('#cmdk').classList.contains('hidden');
    const lbOpen = !!document.querySelector('.lightbox');
    // Ctrl+Shift+P 任意焦点唤起全局文件搜；Ctrl+K 在 Windows 上仅非终端焦点唤起（避免抢终端内删至行尾）
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && (e.key === 'p' || e.key === 'P')) {
      e.preventDefault();
      cmdkOpen ? cmdk.close() : cmdk.open();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && (e.key === 'k' || e.key === 'K')) {
      if (!isWinPlatform() || !activeInTerm) {
        e.preventDefault();
        cmdkOpen ? cmdk.close() : cmdk.open();
        return;
      }
    }
    if (cmdkOpen) {
      if (e.key === 'Escape') cmdk.close();
      else if (e.key === 'ArrowDown') { e.preventDefault(); cmdk.move(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); cmdk.move(-1); }
      else if (e.key === 'Tab') { e.preventDefault(); cmdk.toggleScope(); }
      else if (e.key === 'Enter') { e.preventDefault(); cmdk.choose(cmdk.active, e.metaKey || e.ctrlKey); }
      return;
    }
    if (lbOpen) { if (e.key === 'Escape') document.querySelector('.lightbox').remove(); return; }
    if (imgEditState && (e.metaKey || e.ctrlKey) && (e.key === 'z' || e.key === 'Z')) { e.preventDefault(); ieUndo(imgEditState); return; }
    // 全屏预览下 Esc 先退出全屏（即便焦点在 md 编辑器里），不直接关掉预览
    if (e.key === 'Escape' && previewMax) { e.preventDefault(); setPreviewMax(false); return; }
    const inTerm = document.activeElement?.closest('.xterm');
    const inInput = ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName) || document.activeElement.isContentEditable || inTerm;
    // 输入框里按 Esc 先退出输入，别越级把预览关掉
    if (e.key === 'Escape' && inInput) { document.activeElement.blur(); return; }
    if (e.key === 'Escape' && !$('#preview').classList.contains('hidden')) { closePreview(); return; }
    if ((e.metaKey || e.ctrlKey) && e.key === '[') { e.preventDefault(); goBack(); return; }
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && (e.key === 'b' || e.key === 'B') && (!inInput || (isAgyOnly() && inTerm))) { e.preventDefault(); toggleSidebar(); return; }
    if (inInput) return;
    // 主区键盘导航
    if (e.key === 'ArrowDown') { e.preventDefault(); moveCursor(state.cols); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); moveCursor(-state.cols); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); moveCursor(1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); moveCursor(-1); }
    else if (e.key === 'Enter') { e.preventDefault(); cursorEnter(e.metaKey || e.ctrlKey); }
    else if ((e.metaKey || e.ctrlKey) && (e.key === 'Backspace' || e.key === 'Delete')) { e.preventDefault(); const it = state.visible[state.cursor]; if (it) doTrash(it); }
    else if (e.key === 'Backspace') { e.preventDefault(); goUp(); }
    else if (e.key === ' ') { e.preventDefault(); const it = state.visible[state.cursor]; if (it) toggleFav(it); }
    else if (e.key === 'F2') { e.preventDefault(); const it = state.visible[state.cursor]; if (it) doRename(it); }
  });
}
function updateGridSizeVisibility() {
  $('#gridsize-seg').style.display = state.view === 'grid' ? '' : 'none';
}

// ---------- 主题 / 皮肤 ----------
function applyTheme(skin, rerender = true) {
  if (!['terminal', 'warm', 'editorial', 'adeberry'].includes(skin)) skin = 'terminal';
  state.theme = skin;
  document.documentElement.dataset.theme = skin;
  localStorage.setItem('fb_theme', skin);
  const link = document.getElementById('hljs-theme');
  if (link) link.href = '/vendor/hljs/styles/' + (['terminal', 'adeberry'].includes(skin) ? 'github-dark' : 'github') + '.min.css';
  document.querySelectorAll('#theme-switch .theme-seg button').forEach((b) => b.classList.toggle('active', b.dataset.skin === skin));
  if (typeof term !== 'undefined' && term.sessions.length) term.retheme();
  if (typeof mona !== 'undefined') mona.retheme();
  if (isWinPlatform() && window.fanboxWin && typeof window.fanboxWin.setTitleBarOverlay === 'function') {
    const isLight = skin === 'warm' || skin === 'editorial';
    window.fanboxWin.setTitleBarOverlay({
      color: '#00000000',
      symbolColor: isLight ? '#1a1a18' : '#e4eef5',
      height: 38,
    }).catch(() => {});
  }
  if (rerender && state.entries.length) {
    renderFiles();
    // 预览里的代码高亮配色随皮肤切换，重渲染当前选中项
    if (state.selected && !$('#preview').classList.contains('hidden')) {
      const e = state.entries.find((x) => x.path === state.selected);
      if (e) openPreview(e);
    }
  }
}

// ---------- 终端录像回放（黑匣子的播放端）----------
// 保真铁律：用和 live 终端完全相同的 xterm 配置（主题/字体/unicode11/对比度）回放原始字节流，
// 画面就和当时逐像素一致。时间压缩是非破坏性变换（idle 封顶 + 目标时长反推 + 倍速），原始 .cast 不动。
const player = {
  xterm: null, raw: [], timeline: [], duration: 0, currentTime: 0, cursor: 0,
  playing: false, _raf: 0, _wallStart: 0, _host: null, _canvasOk: false,
  initCols: 80, initRows: 24, cols: 80, rows: 24, current: null, _wired: false,
  opts: { idleCap: 1, target: 60, speed: 1 },

  async open() {
    const ov = $('#replay-overlay');
    if (!ov) return;
    if (!ov.classList.contains('hidden')) return; // 已打开，别重复绑监听（否则 keydown/resize 泄漏）
    ov.classList.remove('hidden');
    this._host = $('#replay-host');
    if (!this._wired) this.wire();
    this._onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); this.close(); }
      else if (e.key === ' ' && this.timeline.length && !/SELECT|INPUT/.test((e.target.tagName || ''))) { e.preventDefault(); this.toggle(); }
    };
    this._onResize = () => { clearTimeout(this._resizeT); this._resizeT = setTimeout(() => this.rescale(), 120); };
    document.addEventListener('keydown', this._onKey, true);
    window.addEventListener('resize', this._onResize);
    await this.loadList();
  },
  close() {
    // 铁律：关闭永远无条件成功。先把弹窗藏掉（用户立刻解脱），再做清理；任何一步抛错都不许挡住关闭。
    try { $('#replay-overlay').classList.add('hidden'); } catch { /* */ }
    this._exporting = false; // 导出中也允许关：终止导出，不再阻塞
    try { this.pause(); } catch { /* */ }
    try { if (this._onKey) document.removeEventListener('keydown', this._onKey, true); } catch { /* */ }
    try { if (this._onResize) window.removeEventListener('resize', this._onResize); } catch { /* */ }
    try { this.teardownTerm(); } catch { /* */ }
    this.current = null;
  },
  teardownTerm() {
    const gl = this._webgl && this._webgl._renderer && this._webgl._renderer._gl;
    this._webgl = null;
    if (this.xterm) { try { this.xterm.dispose(); } catch { /* */ } this.xterm = null; }
    if (typeof term !== 'undefined' && term.releaseGl) term.releaseGl(gl);
    if (this._host) this._host.innerHTML = '';
  },
  wire() {
    this._wired = true;
    $('#replay-close').onclick = () => this.close();
    $('#replay-overlay').addEventListener('mousedown', (e) => { if (e.target.id === 'replay-overlay') this.close(); });
    $('#rp-play').onclick = () => this.toggle();
    // 拖动 seek 用 rAF 节流：大录像每次 seek 是 O(N) 重放，不节流会卡死主线程
    $('#rp-seek').addEventListener('input', (e) => { this.pause(); this._seekTo = this.duration * (e.target.value / 1000); if (this._seekRAF) return; this._seekRAF = requestAnimationFrame(() => { this._seekRAF = 0; this.seekTo(this._seekTo); }); });
    $('#rp-idle').addEventListener('change', (e) => { this.opts.idleCap = parseFloat(e.target.value); this.recompute(); this.seekTo(this.firstAt); });
    $('#rp-target').addEventListener('change', (e) => { this.opts.target = e.target.value ? parseFloat(e.target.value) : null; this.recompute(); this.seekTo(this.firstAt); });
    $('#rp-speed').addEventListener('change', (e) => { this.opts.speed = parseFloat(e.target.value); this.recompute(); this.seekTo(this.firstAt); });
    $('#rp-export').onclick = () => this.exportVideo();
  },
  async loadList() {
    const box = $('#replay-list');
    if (!window.fanboxRec) { box.innerHTML = '<div class="replay-empty-list">录像功能仅在桌面 App 内可用。</div>'; return; }
    const r = await window.fanboxRec.list().catch(() => null);
    const items = (r && r.items) || [];
    if (!items.length) { box.innerHTML = '<div class="replay-empty-list">还没有录像。<br>打开一个终端跑跑 agent，<br>这里会自动出现黑匣子。</div>'; return; }
    box.innerHTML = '';
    items.forEach((it) => {
      const el = document.createElement('div');
      el.className = 'rp-item' + (this.current && this.current.path === it.path ? ' active' : '');
      const when = new Date(it.startedAt || it.mtime);
      const title = (it.cwd ? baseOf(it.cwd) : '') || it.name.replace(/\.cast$/, '');
      const dur = it.duration ? fmtDur(it.duration) + ' · ' : '';
      el.innerHTML = `<div class="rp-item-top">${it.recording ? '<span class="rp-dot-live" title="正在录"></span>' : ''}<span>${escapeHtml(title)}</span><span class="rp-item-del" title="删除">✕</span></div>`
        + `<div class="rp-item-sub">${dur}${when.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · ${fmtSize(it.size)}</div>`;
      el.querySelector('.rp-item-del').onclick = async (ev) => { ev.stopPropagation(); if (await confirmDialog('删除这段录像？')) { await window.fanboxRec.remove(it.path); this.loadList(); } };
      el.onclick = () => this.select(it);
      box.appendChild(el);
    });
  },
  async select(it) {
    if (this._exporting) { toast('导出进行中，请稍候…', true); return; } // 导出中切换会绑错画布产坏文件
    const r = await window.fanboxRec.read(it.path).catch(() => null);
    if (!r || !r.ok) { toast('读取录像失败', true); return; }
    let header = null; const raw = [];
    for (const line of r.text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const v = JSON.parse(line);
        if (!header && !Array.isArray(v)) { header = v; continue; }
        if (Array.isArray(v) && (v[1] === 'o' || v[1] === 'r')) raw.push({ t: v[0], code: v[1], data: v[2] });
      } catch { /* 跳过坏行 */ }
    }
    if (!header) { toast('录像为空或损坏', true); return; }
    this.current = it;
    this.raw = raw;
    this.recTheme = (header.fanbox && header.fanbox.theme) || ''; // 录制时的皮肤：回放用它，颜色才和当时一致
    this.initCols = this.cols = header.width || 80;
    this.initRows = this.rows = header.height || 24;
    $('#replay-empty').style.display = 'none';
    $('#replay-controls').classList.remove('hidden');
    this.loadList(); // 刷新选中态
    this.buildTerm(this.initCols, this.initRows);
    this.recompute();
    this.seekTo(this.firstAt); // 选中即停在第一帧内容上，不再是空屏
    setTimeout(() => { if (this.current === it) this.play(); }, 400); // 自动播放：选中即「活」起来
  },
  buildTerm(cols, rows) {
    this.teardownTerm();
    const x = new window.Terminal({
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-term').trim() || 'monospace',
      fontSize: 14, lineHeight: 1.2, cursorBlink: false, theme: (term.themes[this.recTheme] || term.theme()), scrollback: 0,
      allowProposedApi: true, minimumContrastRatio: 4.5, cols, rows,
      // ==== 二开: OSC 8 超链接接管 ====
      linkHandler: term.oscLinkHandler(),
    });
    if (!window.__noUnicode11 && window.Unicode11Addon) {
      try { const U = window.Unicode11Addon.Unicode11Addon || window.Unicode11Addon; x.loadAddon(new U()); x.unicode.activeVersion = '11'; } catch { /* */ }
    }
    x.open(this._host);
    this._canvasOk = false;
    this._webgl = null;
    if (!window.__noWebgl && window.WebglAddon) {
      try { const W = window.WebglAddon.WebglAddon || window.WebglAddon; const w = new W(); w.onContextLoss(() => { if (this._webgl === w) this._webgl = null; if (typeof term !== 'undefined' && term.disposeWebgl) term.disposeWebgl(w); else try { w.dispose(); } catch { /* */ } }); x.loadAddon(w); this._webgl = w; this._canvasOk = true; } catch { /* 回退 DOM renderer：回放仍可，导出降级 */ }
    }
    this.xterm = x;
    requestAnimationFrame(() => this.rescale());
  },
  // 不改 cols×rows（保证折行和当时一致），用 CSS transform 缩放整块以适配舞台
  rescale() {
    const screen = $('#replay-screen'), host = this._host;
    if (!screen || !host || !this.xterm) return;
    const el = host.querySelector('.xterm');
    if (!el) return;
    host.style.transform = 'none';
    const natW = el.offsetWidth, natH = el.offsetHeight;
    if (!natW || !natH) return;
    const scale = Math.min((screen.clientWidth - 32) / natW, (screen.clientHeight - 32) / natH);
    host.style.transform = `scale(${Math.max(0.1, scale)})`;
  },
  // 非破坏性时间变换。要害：压「等待」不压「流式输出」——把 2h 压成 1min 时，
  // 被牺牲的应该是 agent 思考/装依赖的长静默，而连续吐字的节奏要原样保留，否则糊成闪屏。
  recompute() {
    const STREAM = 0.25; // ≤这个间隔算「流式输出节奏」，保留；更大的算「等待」，可压
    const cap = this.opts.idleCap || 9999;
    const target = this.opts.target;
    const manual = this.opts.speed || 1;
    // 1) 先按 idleCap 压每个间隔（封顶长等待）
    let prev = 0; const gaps = [];
    for (const e of this.raw) { let g = e.t - prev; prev = e.t; if (g < 0) g = 0; if (g > cap) g = cap; gaps.push({ g, code: e.code, data: e.data }); }
    // 2) 设了目标时长：把「等待段」等比压缩去凑目标，「流式段」原样不动；
    //    若光流式段就超目标，宁可超时也保可读（不把连续输出提速成闪屏）
    if (target) {
      let streamSum = 0, idleSum = 0;
      for (const x of gaps) { if (x.g <= STREAM) streamSum += x.g; else idleSum += x.g; }
      const idleBudget = Math.max(0, target - streamSum);
      if (idleSum > idleBudget && idleSum > 0) { const k = idleBudget / idleSum; for (const x of gaps) if (x.g > STREAM) x.g *= k; }
    }
    // 3) 手动倍速叠加，累加成时间轴
    let acc = 0; const tl = [];
    for (const x of gaps) { acc += x.g / manual; tl.push({ at: acc, code: x.code, data: x.data }); }
    this.timeline = tl;
    this.duration = acc;
    const fo = tl.find((x) => x.code === 'o'); // 第一帧有内容的时刻：避开开头空白，选中即见画面
    this.firstAt = fo ? fo.at : 0;
    this.updateTime();
  },
  apply(e) {
    if (!this.xterm) return; // 回放中被关闭/切换会 dispose xterm，这里要挡住空引用
    if (e.code === 'o') this.xterm.write(e.data);
    else if (e.code === 'r') { const m = /^(\d+)x(\d+)$/.exec(e.data); if (m) { try { this.xterm.resize(+m[1], +m[2]); } catch { /* */ } requestAnimationFrame(() => this.rescale()); } }
  },
  seekTo(t) {
    if (!this.xterm) return;
    t = Math.max(0, Math.min(t, this.duration || 0));
    // 后退才从头重放（终端是有状态的，回退必须重建）；前进只从当前 cursor 增量喂，
    // 这样拖动长录像的进度条不会每次都 O(N) 全量重放卡死
    if (t < this.currentTime - 1e-6) {
      try { this.xterm.reset(); this.xterm.resize(this.initCols, this.initRows); } catch { /* */ }
      this.cursor = 0;
    }
    let buf = ''; let resized = false;
    for (; this.cursor < this.timeline.length && this.timeline[this.cursor].at <= t; this.cursor++) {
      const e = this.timeline[this.cursor];
      if (e.code === 'o') buf += e.data;
      else if (e.code === 'r') { if (buf) { this.xterm.write(buf); buf = ''; } const m = /^(\d+)x(\d+)$/.exec(e.data); if (m) { try { this.xterm.resize(+m[1], +m[2]); resized = true; } catch { /* */ } } }
    }
    if (buf) this.xterm.write(buf);
    if (resized) requestAnimationFrame(() => this.rescale());
    this.currentTime = t;
    if (this.playing) this._wallStart = performance.now() - t * 1000;
    this.updateTime();
  },
  toggle() { this.playing ? this.pause() : this.play(); },
  play() {
    if (!this.timeline.length) return;
    if (this.cursor >= this.timeline.length || this.currentTime >= this.duration - 1e-3) this.seekTo(0);
    this.playing = true;
    this._wallStart = performance.now() - this.currentTime * 1000;
    this.setPlayIcon(true);
    this._raf = requestAnimationFrame(() => this.tick());
  },
  pause() {
    this.playing = false;
    if (this._raf) cancelAnimationFrame(this._raf);
    this.setPlayIcon(false);
  },
  tick() {
    if (!this.playing || !this.xterm) return;
    const now = (performance.now() - this._wallStart) / 1000;
    while (this.cursor < this.timeline.length && this.timeline[this.cursor].at <= now) this.apply(this.timeline[this.cursor++]);
    this.currentTime = Math.min(now, this.duration);
    this.updateTime();
    if (this.cursor >= this.timeline.length) { this.currentTime = this.duration; this.updateTime(); this.pause(); return; }
    this._raf = requestAnimationFrame(() => this.tick());
  },
  setPlayIcon(playing) {
    const b = $('#rp-play');
    if (b) b.innerHTML = playing
      ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>'
      : '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>';
  },
  updateTime() {
    const f = (s) => { s = Math.max(0, Math.round(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
    const tEl = $('#rp-time'); if (tEl) tEl.textContent = `${f(this.currentTime)} / ${f(this.duration)}`;
    const sk = $('#rp-seek'); if (sk && document.activeElement !== sk) sk.value = this.duration ? String(Math.round(this.currentTime / this.duration * 1000)) : 0;
  },
  exportVideo() { exportReplay(this); },
  // 入口发现性：有录像时给回放按钮点一个小红点（飞行记录仪默默录了一堆，得让用户知道能回看）
  async refreshHint() {
    if (!window.fanboxRec) return;
    const btn = $('#term-replay'); if (!btn) return;
    try { const r = await window.fanboxRec.list(); btn.classList.toggle('has-rec', !!(r && r.items && r.items.length)); } catch { /* */ }
  },
};

// 导出：直接对回放用的 xterm canvas 做 captureStream + MediaRecorder——
// 录的就是播放器画面本身，和你看到的逐像素一致，零外部依赖。手动 requestFrame 保证静止段也出帧。
async function exportReplay(p) {
  if (!p.xterm || !p.timeline.length) { toast('先在左侧选一段录像', true); return; }
  if (!p._canvasOk) { toast('导出需要 WebGL 渲染，当前不可用', true); return; }
  if (!window.MediaRecorder) { toast('当前环境不支持录制导出', true); return; }
  // 选 WebGL 渲染那块画布（另一块 xterm-link-layer 是空覆盖层）。WebGL 不保留 drawing buffer，
  // 必须用 captureStream(fps) 的「自动模式」在合成器层面取帧——手动 requestFrame 取到的是空白。
  const canvases = [...p._host.querySelectorAll('canvas')];
  const srcCanvas = canvases.find((c) => { try { return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch { return false; } }) || canvases[canvases.length - 1];
  if (!srcCanvas || !srcCanvas.width || !srcCanvas.height) { toast('找不到画布，无法导出', true); return; }
  const cw = srcCanvas.width, ch = srcCanvas.height;
  // WebGL 画布不能直接 drawImage（读回是空白），先 captureStream 喂给 <video>，再画进带 macOS 外框的合成画布
  let srcStream;
  try { srcStream = srcCanvas.captureStream(30); } catch { toast('画布捕获失败', true); return; }
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.srcObject = srcStream;
  // 外框几何（设备像素，按宽度等比缩放），配色取录像当时的皮肤
  const s = Math.max(0.6, cw / 900);
  const titleH = Math.round(40 * s), pad = Math.round(44 * s), radius = Math.round(11 * s);
  const comp = document.createElement('canvas');
  comp.width = cw + pad * 2; comp.height = ch + titleH + pad * 2;
  const ctx = comp.getContext('2d');
  const theme = term.themes[p.recTheme] || term.theme();
  const termBg = theme.background || '#0b0c0a', fg = theme.foreground || '#cccccc';
  const lightTheme = hexLum(termBg) > 0.5;
  const backdrop = lightTheme ? '#d6d0c4' : '#16181c';
  const title = (p.current && p.current.cwd && baseOf(p.current.cwd)) || '终端录像';
  const fontFam = getComputedStyle(document.documentElement).getPropertyValue('--font-display').trim() || 'sans-serif';
  const rr = (x, y, w, h, r) => { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); };
  const drawFrame = () => {
    ctx.fillStyle = backdrop; ctx.fillRect(0, 0, comp.width, comp.height);
    ctx.save(); ctx.shadowColor = 'rgba(0,0,0,0.30)'; ctx.shadowBlur = 30 * s; ctx.shadowOffsetY = 12 * s;
    ctx.fillStyle = termBg; rr(pad, pad, cw, titleH + ch, radius); ctx.fill(); ctx.restore();
    ctx.save(); rr(pad, pad, cw, titleH + ch, radius); ctx.clip();
    ctx.fillStyle = lightTheme ? 'rgba(0,0,0,0.05)' : 'rgba(255,255,255,0.06)'; ctx.fillRect(pad, pad, cw, titleH);
    const ly = pad + titleH / 2, lr = Math.round(6 * s); let lx = pad + Math.round(22 * s);
    for (const col of ['#ff5f57', '#febc2e', '#28c840']) { ctx.beginPath(); ctx.fillStyle = col; ctx.arc(lx, ly, lr, 0, Math.PI * 2); ctx.fill(); lx += Math.round(20 * s); }
    ctx.fillStyle = fg; ctx.globalAlpha = 0.68; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `${Math.round(15 * s)}px ${fontFam}`; ctx.fillText(title, pad + cw / 2, ly + 1); ctx.globalAlpha = 1;
    try { ctx.drawImage(video, pad, pad + titleH, cw, ch); } catch { /* video 尚无帧 */ }
    ctx.restore();
  };
  let framePump = 0; const pump = () => { drawFrame(); framePump = requestAnimationFrame(pump); };
  let stream;
  try { stream = comp.captureStream(30); } catch { toast('合成画布捕获失败', true); return; }
  // 渲染层固定录 WebM（Electron 的 MediaRecorder 最稳的就是 vp9/webm），mp4/gif 交给主进程 ffmpeg 转
  const mime = ['video/webm;codecs=vp9', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';
  const chunks = [];
  let mr;
  try { mr = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 10000000 }); }
  catch { toast('无法初始化录制器', true); return; }
  mr.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  const stopped = new Promise((res) => { mr.onstop = res; });
  const btn = $('#rp-export'); const label = btn.textContent;
  p._exporting = true; // 导出期间禁止切换/关闭，避免绑错画布产坏文件
  btn.disabled = true;
  try {
    p.pause(); p.seekTo(0);
    try { await video.play(); } catch { /* */ }
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); // 等画布稳定
    pump(); // 开始把 video 画进外框
    mr.start(100); // timeslice：周期性产出数据块，短录像也不丢
    p.play();
    // 导出是实时录屏（播一遍就是多久），进度条给用户反馈，别让人以为卡死
    const prog = setInterval(() => { btn.textContent = '录制中 ' + Math.min(99, Math.round(p.currentTime / (p.duration || 1) * 100)) + '%'; }, 200);
    await new Promise((res) => { const iv = setInterval(() => { if (!p.playing) { clearInterval(iv); res(); } }, 80); });
    clearInterval(prog);
    await new Promise((r) => setTimeout(r, 500)); // 末帧多停一拍
    try { mr.stop(); } catch { /* */ }
    await stopped;
    cancelAnimationFrame(framePump);
    try { stream.getTracks().forEach((t) => t.stop()); srcStream.getTracks().forEach((t) => t.stop()); } catch { /* */ }
    try { video.pause(); video.srcObject = null; } catch { /* */ }
    if (!chunks.length) { toast('没有捕获到画面（导出需要 WebGL）', true); return; }
    const fmt = ($('#rp-format') && $('#rp-format').value) || 'mp4';
    btn.textContent = fmt === 'webm' ? '保存中…' : '转码中…';
    const blob = new Blob(chunks, { type: mime });
    const buf = new Uint8Array(await blob.arrayBuffer());
    const tag = (p.current && p.current.cwd && baseOf(p.current.cwd)) || 'session';
    const name = `终端录像-${tag}-${fmtStamp()}`;
    // 渲染层永远产 WebM，交给主进程按 fmt 用 ffmpeg 转 mp4/gif（无 ffmpeg 自动退回 webm）
    const r = await window.fanboxRec.export(name, buf, fmt).catch(() => null);
    if (r && r.ok) { toast('已导出 ' + baseOf(r.path) + (r.fellBack ? '（' + r.fellBack + '）' : '') + '，在访达打开'); window.fanboxRec.reveal(r.path); }
    else { toast('导出失败' + (r && r.error ? '：' + r.error : ''), true); }
  } finally {
    try { cancelAnimationFrame(framePump); } catch { /* */ }
    try { stream.getTracks().forEach((t) => t.stop()); srcStream.getTracks().forEach((t) => t.stop()); } catch { /* */ }
    try { video.pause(); video.srcObject = null; } catch { /* */ }
    p._exporting = false; btn.disabled = false; btn.textContent = label;
  }
}
// 简易相对亮度（判断皮肤深浅，给外框选底色）
function hexLum(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return 0.2;
  const n = parseInt(m[1], 16);
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
}
function fmtStamp() {
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
}

// ---------- 内嵌终端（仅桌面 app；浏览器版优雅降级）----------
// agent「等你拍板」界面特征（claude code 2.1.x / codex 0.13x 实测文案，宁缺勿滥：
// 不命中只是退化成「任务完成」标题，不会漏响）
const TERM_ASK_RE = /(Do you want to (proceed|continue|make this edit|allow|use this)|Would you like to proceed|Ready to code\?|created or one you trust\?|tell (Claude|Codex) what to do differently|Yes, and don't ask again|Allow Codex to (run|apply|create)|Codex wants to|[❯›][ \t]*1\.[ \t]*Yes)/;
const term = {
  sessions: [], seq: 0, active: null, maximized: false,
  dock: localStorage.getItem('fb_term_dock') || 'right',
  available() { return !!(window.fanboxPty && window.Terminal && !window.__noXterm); },
  // 每套皮肤一整套手调 ANSI 主题——暗皮肤暗终端、亮皮肤亮终端，不再出现「暖纸里嵌黑块」
  themes: {
    terminal: {
      background: '#0b0c0a', foreground: '#d6dac9', cursor: '#cdf24b', cursorAccent: '#0b0c0a', selectionBackground: '#cdf24b40',
      black: '#1c1e17', red: '#e8825b', green: '#cdf24b', yellow: '#e8c95b', blue: '#7bc9e8', magenta: '#d68ad6', cyan: '#5bd6c0', white: '#d6dac9',
      brightBlack: '#62655a', brightRed: '#ff9b73', brightGreen: '#dcff66', brightYellow: '#ffe082', brightBlue: '#9ad8ff', brightMagenta: '#f0a8f0', brightCyan: '#7fffe0', brightWhite: '#f2f2ea',
    },
    warm: {
      background: '#ece2d2', foreground: '#4a3f30', cursor: '#cc785c', cursorAccent: '#ece2d2', selectionBackground: '#cc785c33',
      black: '#3a3025', red: '#b5502f', green: '#5f7a36', yellow: '#9a7b2e', blue: '#3a6a8a', magenta: '#9a5a7a', cyan: '#3a7a70', white: '#6b6355',
      brightBlack: '#8a7d68', brightRed: '#c75f38', brightGreen: '#6f8a40', brightYellow: '#b08a30', brightBlue: '#4a7a9a', brightMagenta: '#aa6a8a', brightCyan: '#4a8a82', brightWhite: '#3a3025',
    },
    editorial: {
      background: '#eae5d8', foreground: '#1a1a1a', cursor: '#ff433d', cursorAccent: '#eae5d8', selectionBackground: '#ff433d22',
      black: '#0a0a0a', red: '#cc1f1a', green: '#00803a', yellow: '#8a6d00', blue: '#0000cc', magenta: '#9a2a8a', cyan: '#007a8a', white: '#57534a',
      brightBlack: '#57534a', brightRed: '#e8302a', brightGreen: '#00a33e', brightYellow: '#a67c00', brightBlue: '#2222dd', brightMagenta: '#b03aa0', brightCyan: '#008a9a', brightWhite: '#0a0a0a',
    },
    // ==== 二开: 蓝莓皮肤 —— ANSI 全套取自 Warp 官方 Adeberry（default_themes.rs），背景/前景/光标同源
    adeberry: {
      background: '#1d2022', foreground: '#e4eef5', cursor: '#6c96b4', cursorAccent: '#1d2022', selectionBackground: '#6c96b440',
      black: '#121212', red: '#c76156', green: '#57c78a', yellow: '#c8a35a', blue: '#5785c7', magenta: '#c756a9', cyan: '#57c7c3', white: '#eeedeb',
      brightBlack: '#292929', brightRed: '#d22d1e', brightGreen: '#1ca05a', brightYellow: '#e5a01a', brightBlue: '#1458b8', brightMagenta: '#a43787', brightCyan: '#4d9989', brightWhite: '#ffffff',
    },
  },
  theme() { return this.themes[state.theme] || this.themes.terminal; },
  // ==== 二开: 终端皮肤垫图 —— 一张图 + 半透明黑蒙版，文字清楚、皮肤也在 ====
  // 图路径存 fb_term_bgimg（本机绝对路径，经 /fs/ 镜像端点出图）；蒙版透明度存 fb_term_bgmask（0-95，%）
  bgImage() { return (localStorage.getItem('fb_term_bgimg') || '').trim(); },
  bgMask() { return Math.max(0, Math.min(95, Number(localStorage.getItem('fb_term_bgmask') ?? 60))); },
  // 有垫图时终端画布走透明背景（图和蒙版由 #xterm-host 的 CSS 承担）
  effTheme() {
    const t = this.theme();
    return this.bgImage() ? { ...t, background: '#00000000' } : t;
  },
  applyBg() {
    const host = $('#xterm-host');
    const img = this.bgImage();
    if (img) {
      const m = (this.bgMask() / 100).toFixed(2);
      const bgUrl = isWinPlatform() ? `/api/raw?path=${encodeURIComponent(img)}` : toFsUrlPath(img);
      host.style.backgroundImage = `linear-gradient(rgba(0,0,0,${m}), rgba(0,0,0,${m})), url("${bgUrl}")`;
      host.style.backgroundSize = 'cover';
      host.style.backgroundPosition = 'center';
    } else {
      host.style.backgroundImage = '';
    }
    this.retheme(); // 背景透明/还原对所有标签立即生效（内部会清字形图集）
  },
  setBg(img, mask) {
    if (img !== undefined) localStorage.setItem('fb_term_bgimg', String(img || '').trim());
    if (mask !== undefined) localStorage.setItem('fb_term_bgmask', String(mask));
    this.applyBg();
  },
  // ==== 二开: 终端字体可配置（设置面板改，存 localStorage，全 tab 即时生效）====
  // 家族：用户配置打头，皮肤的 --font-term Nerd Font 链殿后——PT Mono 这类没有 powerline 字形的字体不至于满屏 tofu。
  // 从未设置过 → 默认 PT Mono；设置过又清空 → 皮肤默认（null 与空串语义不同）
  fontFamily() {
    const fallback = getComputedStyle(document.documentElement).getPropertyValue('--font-term').trim() || 'monospace';
    const saved = localStorage.getItem('fb_term_font');
    const defFont = isWinPlatform() ? 'Cascadia Mono' : 'PT Mono';
    const user = (saved === null ? defFont : saved).trim();
    return user ? `"${user}", ${fallback}` : fallback;
  },
  fontSize() { return Math.max(9, Math.min(32, Number(localStorage.getItem('fb_term_fontsize')) || 18)); },
  // 字重默认 500：低 DPI 屏（DPR=1）上 canvas 灰度抗锯齿偏细发虚，合成加粗半档补回 Warp/iTerm 的原生观感；
  // PT Mono 这类只有 Regular/Bold 的字体，500 走浏览器合成加粗，实测比 400 饱满、比 700 克制
  fontWeight() { return localStorage.getItem('fb_term_fontweight') || '500'; },
  setFont(family, size, weight) {
    if (family !== undefined) localStorage.setItem('fb_term_font', String(family || '').trim());
    if (size !== undefined) localStorage.setItem('fb_term_fontsize', String(size));
    if (weight !== undefined) localStorage.setItem('fb_term_fontweight', String(weight));
    const fam = this.fontFamily(), fs = this.fontSize(), fw = this.fontWeight();
    this.sessions.forEach((s) => {
      try {
        s.xterm.options.fontFamily = fam;
        s.xterm.options.fontSize = fs;
        s.xterm.options.fontWeight = fw;
        s._fontSize = fs; // 与 ⌘+/- 缩放基线对齐
      } catch { /* */ }
    });
    // 字体度量变了：全部重排 + 清字形图集（图集跨标签共享，见 adjustFont 的教训）
    requestAnimationFrame(() => {
      this.sessions.forEach((s) => { try { s.fit && s.fit.fit(); } catch { /* */ } });
      this.sessions.forEach((s) => { try { s.webgl?.clearTextureAtlas?.(); } catch { /* */ } });
    });
  },
  toggle() {
    if (!this.available()) { if (state.cwd) openWith(state.cwd, 'terminal'); return; } // 浏览器降级到系统终端
    const hidden = $('#terminal-panel').classList.contains('hidden');
    hidden ? this.open() : this.close();
  },
  open() {
    $('#terminal-panel').classList.remove('hidden');
    $('#terminal-resizer').classList.remove('hidden');
    this.applyDock();
    if (!this.sessions.length) this.newTab();
    else this.fitActive();
    $('#btn-terminal').classList.add('active');
    player.refreshHint(); // 有录像就给回放按钮点红点，提升发现性
    localStorage.setItem('fb_term_open', '1');
    if (!localStorage.getItem('fb_term_draghint')) { localStorage.setItem('fb_term_draghint', '1'); setTimeout(() => toast('提示：把左侧文件 / 文件夹拖进终端，即插入路径喂给 agent'), 700); }
  },
  close() {
    if (this.maximized) this.toggleMax(false); // 铺满状态下收起终端，term-max 不清会把文件区一起藏没
    if (typeof wechatView !== 'undefined' && wechatView.shown()) wechatView.close(); // 收起终端时一并关掉微信界面，停掉后台轮询
    $('#terminal-panel').classList.add('hidden');
    $('#terminal-resizer').classList.add('hidden');
    $('#main-body').classList.remove('fm-squeezed'); // 终端收起后文件区必须回来
    $('#btn-terminal').classList.remove('active');
    localStorage.setItem('fb_term_open', '0');
  },
  // ==== 二开: cockpit —— 标签快照升级（连同绑定的会话 ID、引擎、上次模型、标题、分组归属、右侧文件与活跃定时任务一并持久化，重启自动原位续接）====
  persistTabs() {
    if (this._restoring || this._booting) return;
    try {
      this.loadGroups();
      localStorage.setItem('fb_term_tabs', JSON.stringify({
        tabs: this.sessions.map((s) => {
          const rawScheds = (s._activeSchedules && s._activeSchedules.length)
            ? s._activeSchedules
            : (s._pendingSchedules && s._pendingSchedules.length ? s._pendingSchedules : []);
          const schedules = (!s.dead && s.claudeSessionId) ? this.filterPendingSchedules(rawScheds) : [];
          return {
            cwd: stripWinExtPrefix(s.claudeProj || s.cwd || s.startDir || ''),
            sid: (!s.dead && s.claudeSessionId) || '',
            agent: (!s.dead && s.sessionAgent) || '',
            model: (!s.dead && s.sessionModel) || '',
            title: (!s.dead && s.claudeSessionId && s.title) || '',
            file: null, // 右侧预览默认是当次临时悬浮抽屉，不跨重启自动弹出（运行期切 tab 隔离不受影响）
            gid: this.validGroupId(s.groupId),
            schedules,
          };
        }),
        groups: this.groups,
        active: this.sessions.findIndex((s) => s.id === this.active),
        savedAt: Date.now(),
      }));
    } catch { /* */ }
  },
  // 下次打开时还原上面的快照：挂着 claude/agy 会话的标签自动在对应项目目录以原模型原位续接，分组、右侧文件与定时任务重挂确认条一并恢复
  async restore(saved) {
    this._restoring = true;
    let resumedAny = false;
    let wantSess = null;
    try {
      this.loadGroups(saved && saved.groups);
      $('#terminal-panel').classList.remove('hidden');
      $('#terminal-resizer').classList.remove('hidden');
      this.applyDock();
      $('#btn-terminal').classList.add('active');
      // ==== 二开: tab-schedules & multi-tab restore ==== 解除 16 标签硬上限至 50；仅激活态前景标签立即挂 WebGL，后台标签延迟按需挂（杜绝撞穿 Chromium 16 上限）
      // ==== 二开: win-agy —— agyOnly 仅消费 agy 与裸 shell（缺 agent 不回退 claude），探活确认 closed 才绑定续接 ====
      const rawTabs = (saved.tabs || []).slice(0, 50);
      const tabsToRestore = isAgyOnly()
        ? rawTabs.filter((t) => !t.sid || t.agent === 'agy' || t.agent === 'codex')
        : rawTabs;
      const wantIdx = (typeof saved.active === 'number' && saved.active >= 0 && saved.active < tabsToRestore.length) ? saved.active : 0;
      const skippedExt = [];
      for (let idx = 0; idx < tabsToRestore.length; idx++) {
        const t = tabsToRestore[idx];
        const isWant = idx === wantIdx;
        if (t.sid) {
          const agent = t.agent || (isAgyOnly() ? 'agy' : 'claude');
          let hostState = 'closed';
          try {
            const h = await api('/api/session-host?id=' + encodeURIComponent(t.sid) + '&agent=' + encodeURIComponent(agent));
            if (h && h.state) hostState = h.state;
            else if (h && h.open && !h.termId) hostState = 'external';
          } catch {
            if (isWinPlatform()) hostState = 'unknown';
          }
          if (hostState !== 'closed') {
            // 外部已开或探活未知：绝不建空 shell 贴错该 sid，避免被侧栏误跳转
            skippedExt.push(t.title || t.sid.slice(0, 8));
            continue;
          }
          let claimed = false;
          if (window.fanboxPty && typeof window.fanboxPty.claimOpen === 'function') {
            const c = await window.fanboxPty.claimOpen(t.sid);
            if (c && !c.ok) continue;
            claimed = true;
          }
          const cleanCwd = stripWinExtPrefix(t.cwd || '');
          const sess = await this.newTab(cleanCwd || undefined, agent, this.validGroupId(t.gid), { deferWebgl: !isWant });
          if (!sess || sess.dead) {
            if (claimed && window.fanboxPty && typeof window.fanboxPty.releaseOpen === 'function') window.fanboxPty.releaseOpen(t.sid).catch(() => {});
            continue;
          }
          if (isWant) wantSess = sess;
          sess.claudeSessionId = t.sid;
          sess.sessionAgent = agent;
          sess.sessionModel = t.model || '';
          sess.claudeProj = cleanCwd || sess.startDir;
          sess.sessSpawnT = Date.now() + 15000;
          if (t.title) sess.title = t.title;
          if (window.fanboxPty && typeof window.fanboxPty.bindTab === 'function') {
            window.fanboxPty.bindTab({ tabId: sess.id, sid: t.sid, agent, source: 'explicit' }).catch(() => {});
          }
          this.input(sess.id, buildSessionResumeCmd(agent, t.sid, t.model || '') + '\r');
          resumedAny = true;
          if (agent === 'agy' && Array.isArray(t.schedules) && t.schedules.length) {
            const valid = this.filterPendingSchedules(t.schedules);
            if (valid.length) sess._pendingSchedules = valid;
          }
        } else {
          const sess = await this.newTab(stripWinExtPrefix(t.cwd || '') || undefined, '', this.validGroupId(t.gid), { deferWebgl: !isWant });
          if (!sess || sess.dead) continue;
          if (isWant) wantSess = sess;
        }
      }
      if (skippedExt.length) {
        setTimeout(() => toast(`${skippedExt.length} 个会话已在外部打开或状态未明，已跳过续接防冲突`), 900);
      }
      // ==== /二开: win-agy ====
    } finally {
      this._restoring = false;
    }
    const want = wantSess || this.sessions[saved.active] || this.sessions[0];
    if (want) this.activate(want.id);
    else if (cockpitOn()) cockpitPreview.sync(null);
    if (!this.sessions.length && !cockpitOn()) await this.newTab(); // 非驾驶舱模式快照坏了保证有一个标签
    this.renderTabs();
    if (resumedAny) { refreshSessionOpenState(); scheduleSessRefresh(); }
    this.refreshScheduleRestoreBar();
    setTimeout(() => this.syncSessionSchedules(), 5000);
    player.refreshHint();
    localStorage.setItem('fb_term_open', '1');
  },
  applyDock() {
    const mb = $('#main-body');
    mb.classList.toggle('dock-bottom', this.dock === 'bottom');
    mb.classList.toggle('dock-right', this.dock === 'right');
    // 全铺状态只在终端可见时恢复，否则文件区会凭空消失
    const termOpen = !$('#terminal-panel').classList.contains('hidden');
    mb.classList.toggle('fm-squeezed', termOpen && localStorage.getItem('fb_term_squeeze') === '1');
    const panel = $('#terminal-panel');
    // 首次开终端：文件区:终端 = 1:2，终端占主区 2/3（用户拖过 resizer 后用记下的 px）
    const mbr = mb.getBoundingClientRect();
    if (this.dock === 'bottom') {
      const h = Number(localStorage.getItem('fb_term_h')) || (mbr.height ? Math.round(mbr.height * 2 / 3) : 280);
      panel.style.height = h + 'px'; panel.style.width = '';
    } else {
      const w = Number(localStorage.getItem('fb_term_w')) || (mbr.width ? Math.round(mbr.width * 2 / 3) : 480);
      panel.style.width = w + 'px'; panel.style.height = '';
    }
    applyPreviewSize(); // 预览随 dock 翻转轴向
    this.fitActive();
  },
  setDock(d) {
    if (this.maximized) this.toggleMax(false); // 铺满下切布局看不出任何变化，先退出铺满让分屏可见
    animateLayout(); this.dock = d; localStorage.setItem('fb_term_dock', d); this.applyDock();
  },
  // 终端最大化：铺满整个中区（文件区让位），再点还原
  toggleMax(force) {
    animateLayout();
    this.maximized = force === undefined ? !this.maximized : force;
    $('#main-body').classList.toggle('term-max', this.maximized);
    const b = $('#term-max');
    if (b) { b.classList.toggle('on', this.maximized); b.title = this.maximized ? '还原终端' : '终端铺满'; }
    this.fitActive();
  },
  // 在指定目录开终端（新标签）；浏览器版降级到系统终端。返回新 session（spawn 完成后）
  openInDir(dir, agentHint) {
    if (!this.available()) { openWith(dir, 'terminal'); return null; }
    $('#terminal-panel').classList.remove('hidden');
    $('#terminal-resizer').classList.remove('hidden');
    this.applyDock();
    $('#btn-terminal').classList.add('active');
    localStorage.setItem('fb_term_open', '1'); // 右键/一键开终端也记住开合，和 open/close 对称
    return this.newTab(dir, agentHint);
  },
  // 拖拽文件/文件夹进来：把 shell 转义后的路径插入活动终端（作为 agent 上下文）
  // ==== 二开: win-agy —— 锁目标 targetTabId，区分裸 shell (PowerShell 单引号) 与 agy 输入框引用 ====
  formatPathForTab(sess, fp) {
    const raw = String(fp || '');
    if (!isWinPlatform()) return shQuote(raw);
    const isAgent = !!(sess && (sess.claudeSessionId || sess.sessionAgent === 'agy' || sess.sessionAgent === 'codex' || sess.claudeProj));
    if (isAgent) {
      // agy TUI 输入框按空格/括号分词，含空格或特殊字符时用双引号包裹字面路径
      return /[\s()&^%!]/.test(raw) ? `"${raw.replace(/"/g, '\\"')}"` : raw;
    }
    return shQuote(raw);
  },
  insertPath(p, targetTabId) {
    if (!this.available()) { openWith(dirOf(p), 'terminal'); return; }
    const needOpen = $('#terminal-panel').classList.contains('hidden') || !this.sessions.length;
    if (needOpen) this.open();
    const tid = targetTabId || this.active;
    const write = () => {
      const s = this.sessions.find((x) => x.id === tid && !x.dead) || this.sessions.find((x) => x.id === this.active && !x.dead);
      if (s) {
        this.input(s.id, this.formatPathForTab(s, p) + ' ');
        s.xterm.focus();
      }
    };
    if (needOpen) setTimeout(write, 280); else write();
  },
  async pasteInto(xterm, targetTabId) {
    this.pastedAt = Date.now();
    // 触发瞬间锁定目标 Tab，防异步等待剪贴板期间用户切 Tab 粘错窗口
    const lockedId = targetTabId || (this.sessions.find((x) => x.xterm === xterm) || {}).id || this.active;
    const bridge = window.fanboxClipboard && window.fanboxClipboard.readForPaste;
    if (!bridge) {
      try {
        const t = await navigator.clipboard.readText();
        if (t) {
          const s0 = this.sessions.find((x) => x.id === lockedId && !x.dead);
          if (s0) this.recordInputUndo(s0, xterm, 'bulk', true);
          const sel0 = s0 ? this.getInputSelection(s0, xterm) : null;
          if (sel0) this.deleteInputSelection(s0, xterm, sel0, () => xterm.paste(t));
          else xterm.paste(t);
        }
      } catch { /* */ }
      return;
    }
    const r = await bridge().catch(() => null);
    if (!r) return;
    const s = this.sessions.find((x) => x.id === lockedId && !x.dead);
    if (!s) { toast('目标终端已关闭，已取消粘贴', true); return; }
    if (r.kind === 'text') {
      this.recordInputUndo(s, s.xterm, 'bulk', true);
      const sel = this.getInputSelection(s, s.xterm);
      if (sel) this.deleteInputSelection(s, s.xterm, sel, () => s.xterm.paste(r.text));
      else s.xterm.paste(r.text);
      return;
    }
    if (r.kind === 'image' || r.kind === 'file' || r.kind === 'files') {
      const list = Array.isArray(r.paths) && r.paths.length ? r.paths : (r.path ? [r.path] : []);
      if (!list.length) { toast('剪贴板文件列表为空'); return; }
      const formatted = list.map((fp) => {
        if (r.kind === 'image') return '[image] ' + (isWinPlatform() ? this.formatPathForTab(s, fp) : fp);
        return isWinPlatform() ? this.formatPathForTab(s, fp) : fp;
      }).join(' ') + ' ';
      this.recordInputUndo(s, s.xterm, 'bulk', true);
      const sel = this.getInputSelection(s, s.xterm);
      const doInsert = () => {
        this.input(s.id, formatted);
        s.xterm.focus();
        toast(r.kind === 'image' ? '图片已存盘，路径已喂给 agent' : (list.length > 1 ? `已插入 ${list.length} 个文件路径` : '文件路径已插入终端'));
      };
      if (sel) this.deleteInputSelection(s, s.xterm, sel, doInsert);
      else doInsert();
      return;
    }
    if (r.kind === 'error') toast('读剪贴板失败：' + (r.error || ''), true);
    else toast('剪贴板是空的');
  },
  // ==== /二开: win-agy ====
  // 一键在终端启动 coding agent：当前标签是空闲 shell 就地启动；正跑着东西（claude/codex/任何前台程序）
  // 则新开标签，不打断也不把命令打进别的程序里
  async launchAgent(cmd) {
    if (!this.available()) { openWith(state.cwd, 'terminal'); return; } // 网页版降级到系统终端
    let sess = null;
    if (this.sessions.length) {
      if ($('#terminal-panel').classList.contains('hidden')) this.open();
      const cur = this.sessions.find((x) => x.id === this.active);
      if (cur && !cur.dead && await this.isPlainShell(cur)) sess = cur;
    }
    // ==== 二开: cockpit ==== 顶栏一键启动按钮先判引擎再开 tab，使 agy / devin 第 0 帧即以 1.42 行高单次创建 WebGL，codex 首帧即挂 .is-codex（1.2 行高）
    const trimCmd = String(cmd || '').trim();
    const quickAg = /^agy(\s|$)/.test(trimCmd) ? 'agy' : (/^devin(\s|$)/.test(trimCmd) ? 'devin' : (/^codex(\s|$)/.test(trimCmd) ? 'codex' : (/^claude(x)?(\s|$)/.test(trimCmd) ? 'claude' : '')));
    if (!sess) sess = await this.openInDir(state.cwd, quickAg); // 等 spawn 完，拿确切 session 写入
    if (sess && !sess.dead) {
      if (quickAg) { sess.sessionAgent = quickAg; sess.claudeProj = sess.cwd || sess.startDir || state.cwd; sess.sessSpawnT = Date.now(); this.renderTabs(); }
      this.input(sess.id, cmd + '\r'); sess.xterm.focus(); toast('已在终端启动 ' + cmd);
    }
    else toast('终端启动失败', true);
  },
  // 在指定目录新开标签跑命令（续会话/发版等）：不复用别处的空闲 shell，目录必须对
  async runInDir(dir, cmd, msg) {
    if (!this.available()) { openWith(dir, 'terminal'); return; }
    const sess = await this.openInDir(dir);
    if (sess && !sess.dead) { this.input(sess.id, cmd + '\r'); sess.xterm.focus(); toast(msg || '已在终端启动'); }
    else toast('终端启动失败', true);
  },
  // 该会话前台是不是裸 shell？判断不了一律按「不是」处理——宁可新开标签，也不往运行中的程序里打字
  async isPlainShell(s) {
    // ==== 二开: cockpit ==== 挂着会话标签或正在启动会话的 tab 一律不算裸 shell：claudex 包装脚本不 exec，
    // 前台进程组长是 zsh，node-pty 的 proc 会误报 'zsh'（agent 明明活着）——别把命令打进运行中的会话里
    if (s.claudeSessionId || s.claudeProj) return false;
    try {
      const r = await window.fanboxPty.proc(s.id);
      if (!r || !r.ok || !r.proc) return false;
      const name = String(r.proc).split(/[\\/]/).pop().replace(/^-/, '').replace(/\.exe$/i, '').toLowerCase();
      return ['zsh', 'bash', 'fish', 'sh', 'dash', 'tcsh', 'nu', 'pwsh', 'powershell', 'cmd'].includes(name);
    } catch { return false; }
  },
  // 把预览里选中的文字作为「上下文」喂给终端 agent：带文件出处 + 围栏，bracketed paste 防逐行误提交
  sendContext(text, srcPath) {
    if (!this.available()) { toast('内嵌终端不可用（网页版没有终端）', true); return; }
    const wasHidden = $('#terminal-panel').classList.contains('hidden');
    if (wasHidden) this.open();
    const rel = srcPath ? srcPath.replace(state.home, '~') : '';
    const head = rel ? `（来自 ${rel} 的片段）` : '（选中的片段）';
    const block = `${head}\n\`\`\`\n${text}\n\`\`\`\n`;
    const write = () => {
      if (!this.active) return;
      // \x1b[200~ … \x1b[201~ 是 bracketed paste：多行内容当作一次粘贴，不会被 shell/TUI agent 逐行执行
      this.input(this.active, '\x1b[200~' + block + '\x1b[201~');
      const s = this.sessions.find((x) => x.id === this.active); if (s) s.xterm.focus();
    };
    if (wasHidden) setTimeout(write, 300); else write();
  },
  // 把一条现成指令递给终端里的 agent（排版档的「送去…」用）：只粘不回车——
  // 用户看得见指令原文、能改能拒，发布这种不可逆动作永远不由 FanBox 代按。
  async sendPrompt(text) {
    if (!this.available()) { toast('内嵌终端不可用（网页版没有终端）', true); return; }
    if (!this.sessions.length || !this.active) { toast('先在右边开个终端、启动 agent，再送稿', true); return; }
    const cur = this.sessions.find((x) => x.id === this.active);
    if (!cur || cur.dead) { toast('当前终端标签已经关了', true); return; }
    // 裸 shell 接不住自然语言，打进去只会 command not found——沿用「不往运行中的程序里乱打字」的老规矩
    if (await this.isPlainShell(cur)) { toast('当前标签是裸 shell，先启动 Claude Code 或 Codex 再送', true); return; }
    const wasHidden = $('#terminal-panel').classList.contains('hidden');
    if (wasHidden) this.open();
    const write = () => { this.input(this.active, '\x1b[200~' + text + '\x1b[201~'); cur.xterm.focus(); };
    if (wasHidden) setTimeout(write, 300); else write();
    toast('指令已递进终端，看一眼没问题就回车');
  },
  // 用户输入统一入口：记 lastInput 供回显过滤（击键/粘贴/拖路径/跟随 cd 引发的重绘不算 agent 干活）
  _rawInput(id, d) {
    const s = this.sessions.find((x) => x.id === id);
    if (s) {
      s.lastInput = Date.now();
      // 回车多半提交了条命令（cd 这类被回显过滤、不走 busy 周期），稍后把标题对齐真实目录
      if (d.indexOf('\r') !== -1) { clearTimeout(s._cwdT); s._cwdT = setTimeout(() => this.refreshCwd(s, true), 800); }
    }
    window.fanboxPty.input(id, d);
  },
  input(id, d) {
    const s = this.sessions.find((x) => x.id === id);
    if (s && s._pendingEditQueue) { s._pendingEditQueue.push(d); return; }
    this._rawInput(id, d);
  },
  // ==== 二开: 接管终端 OSC 8 超链接 —— 仅左键触发（http/https 直呼系统默认浏览器，file:// 交给右侧预览），右键留给复制菜单 ====
  // ==== 二开: osc8-repair —— 解析并修复被 agy 0x9C 截断的 OSC 8 file:// 链接 ====
  // agy 把未转码中文放进 OSC 8 后，其 Go ANSI 解析器会把 UTF-8 里的 0x9C（本/朱/果/在/地/场/月/有/最/机/作等）
  // 误认作 C1 ST 提前截断 URI（末尾带 U+FFFD），并把后半截 URI 漏到屏幕上；折行续段也会保留同 linkId 的完整兄弟 URI。
  decodeOscFilePath(uri) {
    const u = String(uri || '').trim();
    let pathname = '', host = '', hash = '';
    try {
      const parsed = new URL(u);
      if (parsed.protocol !== 'file:') return null;
      host = parsed.hostname || '';
      pathname = parsed.pathname || '';
      hash = /^#L\d+/i.test(parsed.hash) ? parsed.hash : '';
    } catch {
      if (!/^file:\/\//i.test(u)) return null;
      const mh = u.match(/(#L\d+(?:-L?\d+)?)$/i);
      hash = mh ? mh[1] : '';
      const rest = u.replace(/^file:\/\//i, '').replace(/#.*$/, '');
      if (/^localhost\//i.test(rest)) pathname = rest.slice('localhost'.length);
      else if (rest.startsWith('/')) pathname = rest;
      else {
        const si = rest.indexOf('/');
        if (si > 0) { host = rest.slice(0, si); pathname = rest.slice(si); }
        else pathname = rest;
      }
    }
    let p = pathname;
    try { p = decodeURIComponent(p); } catch {
      p = p.replace(/%[0-9a-fA-F]{2}/g, (m) => { try { return decodeURIComponent(m); } catch { return m; } });
    }
    if (isWinPlatform()) {
      if (host && host.toLowerCase() !== 'localhost') {
        p = '\\\\' + host + p.replace(/\//g, '\\');
      } else if (/^\/[A-Za-z]:[\\/]/.test(p)) {
        p = p.slice(1).replace(/\//g, '\\');
      }
    }
    return { path: p, hash };
  },
  inspectOscFileLink(id, uri, range) {
    const dec = this.decodeOscFilePath(uri);
    if (!dec) return null;
    const isTruncated = dec.path.includes('\uFFFD');
    const out = { path: dec.path, hash: dec.hash, isTruncated, linkId: '', siblings: [], leakedTail: '', visibleLabel: '', rawSpan: '' };
    const s = id && this.sessions.find((x) => x.id === id);
    if (!s || !s.xterm || !range || !range.start) return out;
    try {
      const buf = s.xterm.buffer && s.xterm.buffer.active;
      const linkSvc = s.xterm._core && s.xterm._core._oscLinkService;
      if (!buf) return out;
      const row = range.start.y - 1;
      const startCol = Math.max(0, range.start.x - 1);
      const firstLine = buf.getLine(row);
      if (!firstLine) return out;
      const c0 = firstLine.getCell(startCol);
      const urlId = (c0 && c0.extended && c0.extended.urlId) || 0;
      const linkData = urlId && linkSvc && linkSvc.getLinkData ? linkSvc.getLinkData(urlId) : null;
      const linkId = (linkData && linkData.id) || '';
      out.linkId = linkId;

      // 1) 同 linkId 的完整兄弟 URI（折行链接首行通常保留了完整路径，续行被 0x9C 截断）
      if (linkId && linkSvc && linkSvc._entriesWithId) {
        const seen = new Set();
        const sibs = [];
        for (const v of linkSvc._entriesWithId.values()) {
          const su = v && v.data && v.data.id === linkId ? String(v.data.uri || '') : '';
          if (!su || su === uri || seen.has(su) || !su.startsWith('file://') || su.includes('\uFFFD')) continue;
          seen.add(su);
          const sd = this.decodeOscFilePath(su);
          if (sd && sd.path) sibs.push({ uri: su, path: sd.path, hash: sd.hash });
        }
        sibs.sort((a, b) => b.path.length - a.path.length);
        out.siblings = sibs;
      }

      // 2) 提取该链接下划线区域的屏幕文本，按前景色拆分「漏出的 URI 尾段」与「真实链接展示名」
      if (urlId) {
        const runs = [];
        const readLine = (rIdx, fromCol) => {
          const ln = buf.getLine(rIdx);
          if (!ln) return false;
          const len = ln.getTrimmedLength ? ln.getTrimmedLength() : ln.length;
          const scratch = ln.getCell(0);
          let sawUl = false;
          let lastUlCol = -1;
          for (let c = fromCol; c < len; c++) {
            const cl = ln.getCell(c, scratch);
            if (!cl) continue;
            const uid = (cl.extended && cl.extended.urlId) || 0;
            if (uid !== urlId) { if (sawUl || runs.length) return false; break; }
            const ul = cl.isUnderline ? !!cl.isUnderline() : false;
            if (!ul) { if (sawUl || runs.length) return false; continue; }
            sawUl = true;
            lastUlCol = c;
            const w = cl.getWidth ? cl.getWidth() : 1;
            if (w === 0) continue; // 宽字符第 2 列占位格
            const ch = (cl.getChars && cl.getChars()) || ' ';
            const fgKey = (cl.getFgColorMode ? cl.getFgColorMode() : 0) + ':' + (cl.getFgColor ? cl.getFgColor() : -1);
            if (runs.length && runs[runs.length - 1].fgKey === fgKey) runs[runs.length - 1].text += ch;
            else runs.push({ fgKey, text: ch });
          }
          return sawUl && lastUlCol >= len - 2;
        };
        let cont = readLine(row, startCol);
        for (let r2 = row + 1; cont && r2 < buf.length && r2 <= row + 3; r2++) {
          const l2 = buf.getLine(r2);
          const f0 = l2 && l2.getCell(0);
          const fUid = (f0 && f0.extended && f0.extended.urlId) || 0;
          const fUl = f0 && f0.isUnderline ? !!f0.isUnderline() : false;
          if (!l2 || (!l2.isWrapped && !(fUid === urlId && fUl))) break;
          cont = readLine(r2, 0);
        }
        if (!runs.length && range.end && range.end.y === range.start.y) {
          const txt = firstLine.translateToString(true, startCol, Math.min(firstLine.length, range.end.x)).trim();
          if (txt) runs.push({ fgKey: '', text: txt });
        }
        out.rawSpan = runs.map((x) => x.text).join('').trim();
        if (runs.length >= 2) {
          out.leakedTail = runs[0].text.trim();
          out.visibleLabel = runs[1].text.trim(); // 第 2 段前景色即真实链接文字，避免把后续切回正文色/默认色的文字粘进来
        } else if (runs.length === 1) {
          out.visibleLabel = runs[0].text.trim();
        }
      }
    } catch { /* 退回原路径 */ }
    return out;
  },
  resolveOscHoverLink(id, uri, range) {
    const u = String(uri || '').trim();
    if ((!u.includes('\uFFFD') && !/%ef%bf%bd/i.test(u)) || !/^file:\/\//i.test(u)) return u;
    const info = this.inspectOscFileLink(id, u, range);
    if (!info) return u;
    const safeDec = (s) => {
      try { return decodeURIComponent(s); } catch {
        return String(s || '').replace(/%[0-9a-fA-F]{2}/g, (m) => { try { return decodeURIComponent(m); } catch { return m; } });
      }
    };
    if (info.siblings.length) {
      const s0 = info.siblings[0];
      if (info.leakedTail && !/\.[A-Za-z0-9]{1,10}$/.test(s0.path)) {
        return s0.path + safeDec(info.leakedTail).replace(/#L\d+(?:-L?\d+)?$/i, '');
      }
      return s0.path;
    }
    const prefix = info.path.slice(0, info.path.indexOf('\uFFFD'));
    if (info.visibleLabel) {
      if (info.visibleLabel.startsWith('/') || info.visibleLabel.startsWith('~/')) return info.visibleLabel;
      if (!info.visibleLabel.includes('/') && prefix.includes('/')) {
        const segPrefix = prefix.endsWith('/') ? '' : prefix.split('/').pop();
        if (/\.[A-Za-z0-9]{1,10}$/.test(info.visibleLabel) || (segPrefix && info.visibleLabel.startsWith(segPrefix))) {
          const dir = prefix.endsWith('/') ? prefix.replace(/\/+$/, '') : dirOf(prefix);
          return dir + '/' + info.visibleLabel;
        }
      }
    }
    return u;
  },
  // ==== /二开: osc8-repair ====
  oscLinkHandler(id) {
    return {
      allowNonHttpProtocols: !!id,
      hover: (_ev, uri, range) => {
        const s = id && this.sessions.find((x) => x.id === id);
        if (s) s._hoverLink = this.resolveOscHoverLink(id, uri, range);
      },
      leave: () => {
        const s = id && this.sessions.find((x) => x.id === id);
        if (s) s._hoverLink = '';
      },
      activate: (ev, uri, range) => {
        if (ev && ev.button !== 0) return; // xterm Linkifier 不区分鼠标键，右键/中键放给菜单不打开预览或浏览器
        const u = String(uri || '').trim();
        let parsed;
        try { parsed = new URL(u); } catch { return; }
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          window.open(u, '_blank', 'noopener');
          return;
        }
        if (parsed.protocol === 'file:' && id) {
          const dec = this.decodeOscFilePath(u);
          const fileArg = dec ? (dec.path + (dec.hash || '')) : ('file://' + parsed.pathname + (/^#L\d+/i.test(parsed.hash) ? parsed.hash : ''));
          // ==== 二开: osc8-repair ==== 仅在检测到截断 URI（含 U+FFFD）时提取同 linkId 兄弟 URI 与屏幕漏出文本
          const oscRepair = (u.includes('\uFFFD') || /%ef%bf%bd/i.test(u)) ? this.inspectOscFileLink(id, u, range) : null;
          this.openTermPath(id, fileArg, '', range && range.end ? range.end.y - 1 : undefined, oscRepair ? { oscRepair } : undefined);
        }
      },
    };
  },
  // 点终端里的文件名/路径 → 结合 cwd + 回扫 scrollback + 搜索定位真实文件，在翻箱里打开
  // tail：路径在该逻辑行里的后续文本，服务端用它做「空格扩展」stat 验证（带空格的文件名靠它补全）
  // rowHint：点击处逻辑行的末物理行号（buffer 绝对行），回扫 scrollback 的起点
  async openTermPath(id, raw, tail, rowHint, opts) {
    let p = String(raw).replace(/^['"]+/, '').replace(/[)\]'"`,:;]+$/, '');
    // ==== 二开: cockpit ==== 兼容 file:// URI 与末尾 :line(:col) / #Lline 行号后缀；基准目录取该 tab 自身目录
    if (/^file:\/\//i.test(p)) {
      const dec = this.decodeOscFilePath(p);
      if (dec) p = dec.path + (dec.hash || '');
      else {
        try { p = decodeURIComponent(p.replace(/^file:\/\/(localhost)?/i, '')); } catch { p = p.replace(/^file:\/\/(localhost)?/i, ''); }
        if (isWinPlatform() && /^\/[A-Za-z]:[\\/]/.test(p)) p = p.slice(1).replace(/\//g, '\\');
      }
    } else if (isWinPlatform() && /^\/[A-Za-z]:[\\/]/.test(p)) {
      p = p.slice(1).replace(/\//g, '\\');
    }
    const oscRep = opts && opts.oscRepair;
    let lineJump = 0;
    const mLine = p.match(/^(.+?)(?::(\d+)(?::\d+)?|#L(\d+)(?:-L?\d+)?)$/);
    // 跳过 Windows 盘符冒号本身（例如 C: 不可能匹配 \d+，但防单字符边界）
    if (mLine && !(isWinPlatform() && /^[A-Za-z]$/.test(mLine[1]))) { p = mLine[1]; lineJump = Number(mLine[2] || mLine[3]) || 0; }
    else { const mt = String(tail || '').match(/^:(\d+)/); if (mt) lineJump = Number(mt[1]) || 0; }
    // ==== 二开: osc8-repair ==== 从漏出尾段或同 linkId 兄弟 URI 兜底提取 #L 行号跳转
    if (!lineJump && oscRep) {
      const mOscLine = String(oscRep.leakedTail || '').match(/#L(\d+)(?:-L?\d+)?$/i)
        || (oscRep.siblings && oscRep.siblings[0] && String(oscRep.siblings[0].hash || '').match(/#L(\d+)/i));
      if (mOscLine) lineJump = Number(mOscLine[1]) || 0;
    }
    const ownSess = this.sessions.find((x) => x.id === id);
    let cwd = (ownSess && (ownSess.claudeProj || ownSess.cwd || ownSess.startDir)) || state.cwd;
    try { const r0 = await window.fanboxPty.cwd(id); if (r0 && r0.ok && r0.cwd) cwd = r0.cwd; } catch { /* */ }
    let candidate = p;
    const isRel = !isAbsPath(p);
    if (isRel) {
      const sep = isWinPlatform() ? '\\' : '/';
      const baseDir = (cwd || '').replace(/[\\/]+$/, '');
      candidate = baseDir + sep + p.replace(/^\.[\\/]/, '');
    }
    const name = p.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
    // 回扫 scrollback：agent 生成文件时几乎总打印过全路径（裸文件名常常不在 cwd 下），比模糊搜索可信
    let alt = isRel ? this.scanScrollbackFor(id, name, rowHint) : '';
    // ==== 二开: osc8-repair ==== 组装截断链接精确候选（兄弟 URI / 兄弟 URI+尾段 / 绝对可见路径 / 同前缀同目录可见名）
    let oscQuery = '';
    const q = encodeURIComponent;
    if (oscRep && oscRep.isTruncated) {
      const prefix = p.includes('\uFFFD') ? p.slice(0, p.indexOf('\uFFFD')) : p;
      const safeDec = (s) => {
        try { return decodeURIComponent(s); } catch {
          return String(s || '').replace(/%[0-9a-fA-F]{2}/g, (m) => { try { return decodeURIComponent(m); } catch { return m; } });
        }
      };
      const cleanTail = safeDec(oscRep.leakedTail || '').replace(/#L\d+(?:-L?\d+)?$/i, '');
      const altCands = [];
      const addAlt = (v) => { if (v && !v.includes('\uFFFD') && !altCands.includes(v)) altCands.push(v); };
      for (const sib of (oscRep.siblings || [])) {
        addAlt(sib.path);
        if (cleanTail) addAlt(sib.path + cleanTail);
      }
      const lbl = (oscRep.visibleLabel || '').trim();
      if (lbl) {
        if (isAbsPath(lbl)) addAlt(lbl);
        else if (!/[\\/]/.test(lbl) && /[\\/]/.test(prefix)) {
          const segPrefix = /[\\/]$/.test(prefix) ? '' : prefix.split(/[\\/]/).pop();
          const sep = isWinPlatform() ? '\\' : '/';
          if (segPrefix && lbl.startsWith(segPrefix)) addAlt(dirOf(prefix).replace(/[\\/]+$/, '') + sep + lbl);
        }
      }
      if (altCands.length) alt = altCands.concat(alt ? alt.split('\n') : []).slice(0, 6).join('\n');
      oscQuery = `&oscPrefix=${q(prefix)}&oscTail=${q(oscRep.leakedTail || '')}&oscSpan=${q((oscRep.rawSpan || '').slice(0, 400))}&oscLabel=${q(lbl.slice(0, 300))}`;
    }
    // 活跃项目根（浏览目录 + 各终端项目目录）作 basename 搜索的额外根
    const roots = [];
    if (cwd) roots.push(cwd);
    if (state.cwd && !roots.includes(state.cwd)) roots.push(state.cwd);
    this.sessions.forEach((x) => { const d = x.claudeProj || x.cwd || x.startDir; if (d && !roots.includes(d)) roots.push(d); });
    const r = await api(`/api/locate?path=${q(candidate)}&name=${q(name)}&root=${q(cwd || state.home)}&tail=${q(tail || '')}&alt=${q(alt)}&roots=${q(roots.join('\n'))}${oscQuery}`);
    const dispName = (oscRep && oscRep.visibleLabel) ? oscRep.visibleLabel : name.replace(/\uFFFD/g, '');
    if (!r.found) { toast('没找到「' + (dispName || name) + '」', true); return; }
    const openResolved = async (hit) => {
      if (hit.isDir) { navigate(hit.path); toast('已跳到目录：' + baseOf(hit.path)); return; }
      if (cockpitOn()) {
        const e = cockpitPreview.entryOf(hit.path, hit.entry);
        if (lineJump > 0) e._lineJump = lineJump;
        if (ownSess) ownSess.cockpitFile = e;
        recordRecent(hit.path);
        if (this.active === id) await openPreview(e);
        toast(hit.viaSearch ? '已打开匹配项「' + baseOf(hit.path) + '」' : (hit.viaScrollback ? '已按会话里出现过的路径打开' : '已在右侧展开'));
        return;
      }
      await navigate(dirOf(hit.path));
      const e = state.entries.find((x) => x.path === hit.path) || { path: hit.path, name: baseOf(hit.path), kind: 'text', isDir: false };
      if (lineJump > 0) e._lineJump = lineJump;
      applySelection(hit.path); openPreview(e); recordRecent(hit.path);
      toast(hit.viaSearch ? '已打开匹配项「' + baseOf(hit.path) + '」' : (hit.viaScrollback ? '已按会话里出现过的路径打开' : '已打开'));
    };
    // 模糊命中多个同名文件时弹出候选列表，避免静默盲开错文件
    if (r.viaSearch && Array.isArray(r.candidates) && r.candidates.length > 1) {
      document.querySelectorAll('.path-pick-pop').forEach((el) => el.remove());
      const pop = document.createElement('div');
      pop.className = 'path-pick-pop';
      pop.innerHTML = `<div class="pp-head">找到 ${r.candidates.length} 个同名项「${escapeHtml(baseOf(r.path))}」，请选择要预览的文件</div>`;
      r.candidates.forEach((c) => {
        const b = document.createElement('button');
        b.className = 'pp-item';
        b.textContent = tilde(c.path);
        b.title = c.path;
        b.onclick = () => { pop.remove(); openResolved({ ...c, viaSearch: true }); };
        pop.appendChild(b);
      });
      document.body.appendChild(pop);
      pop.style.left = Math.max(16, Math.round((window.innerWidth - pop.offsetWidth) / 2)) + 'px';
      pop.style.top = Math.max(56, Math.round(window.innerHeight * 0.22)) + 'px';
      const closePop = (ev) => { if (!pop.contains(ev.target)) { pop.remove(); document.removeEventListener('mousedown', closePop, true); } };
      document.addEventListener('mousedown', closePop, true);
      return;
    }
    await openResolved(r);
    return;
    await navigate(dirOf(r.path));
    const e = state.entries.find((x) => x.path === r.path) || { path: r.path, name: baseOf(r.path), kind: 'text', isDir: false };
    if (lineJump > 0) e._lineJump = lineJump;
    applySelection(r.path); openPreview(e); recordRecent(r.path);
    toast(r.viaSearch ? '未精确命中，已打开最接近的「' + baseOf(r.path) + '」' : (r.viaScrollback ? '已按会话里出现过的路径打开' : '已打开'));
  },
  // 从 fromRow 往上回扫 scrollback（最多 2000 物理行），收集含该 basename 的绝对路径（/ 或 ~ 开头，
  // 最近出现在前，≤3 个），交给 /api/locate 逐个 stat 验证。折行沿 isWrapped 拼回逻辑行；
  // 含 … 的截断路径、URL（// 开头或紧跟冒号）跳过，继续往上找干净的
  scanScrollbackFor(id, name, fromRow) {
    const s = this.sessions.find((x) => x.id === id);
    if (!s || !name) return '';
    const buf = s.xterm.buffer.active;
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp('(?:~|/|[A-Za-z]:[\\\\/]|\\\\\\\\[^\\\\\\s]+\\\\[^\\\\\\s]+[\\\\/])(?:[^\\s\'"`()]*[\\\\/])?' + esc + '(?=$|[\\s\'"`)\\],:;。，）】、？！；：])', 'gu');
    const hits = [];
    let row = Math.min(fromRow == null ? buf.length - 1 : fromRow, buf.length - 1);
    let budget = 2000;
    while (row >= 0 && budget > 0 && hits.length < 3) {
      let start = row;
      while (start > 0 && buf.getLine(start) && buf.getLine(start).isWrapped) start--;
      budget -= row - start + 1;
      let text = '';
      for (let i = start; i <= row; i++) {
        const ln = buf.getLine(i);
        if (ln) text += ln.translateToString(i === row); // 折行中段保持整行宽（不 trim），仅末行 trim
      }
      if (text.includes(name)) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(text)) !== null) { // 行内多候选：跳过被护栏否决的，继续找同行更干净的
          const cand = m[0];
          if (cand && !cand.includes('…') && !cand.includes('...') && !cand.startsWith('//') && text[m.index - 1] !== ':' && !hits.includes(cand)) { hits.push(cand); break; }
        }
      }
      row = start - 1;
    }
    return hits.join('\n');
  },
  // 定位文件区到活动终端的真实目录
  async locateCwd() {
    if (!this.active) return;
    const r = await window.fanboxPty.cwd(this.active);
    if (r && r.ok && r.cwd) navigate(r.cwd);
    else toast('取终端目录失败', true);
  },
  // 项目身份色：路径稳定哈希到色相——同一项目的标签色点永远一个色，扫一眼即配对
  hueOf(p) { let h = 0; for (let i = 0; i < (p || '').length; i++) h = (h * 31 + p.charCodeAt(i)) >>> 0; return h % 360; },
  // 标签标题跟着终端「现在」的目录走（lsof 查真实 cwd），不再停留在创建时的快照；
  // 多标签跑不同项目的 agent 时，标题才认得出谁是谁
  async refreshCwd(s, force) {
    if (!s || s.dead) return;
    const now = Date.now();
    // 轻节流：避免每 3-5 秒打一条日志的后台会话（dev server）在 busy→idle 间无限循环里反复 spawn lsof。
    // cd / 用户主动场景传 force 跳过节流，标题立刻对齐
    if (!force && now - (s._cwdAt || 0) < 4000) return;
    s._cwdAt = now;
    try {
      const r = await window.fanboxPty.cwd(s.id);
      if (r && r.ok && r.cwd && r.cwd !== s.cwd) {
        s.cwd = r.cwd;
        // ==== 二开: cockpit ==== 挂了 claude 会话的 tab 标题显示会话名（sessTabTitle 维护），不被目录名覆盖
        if (!s.claudeSessionId) s.title = baseOf(r.cwd) || s.title;
        this.renderTabs(); renderBreadcrumb(); // 面包屑的项目配对色点也跟着换
      }
    } catch { /* 取不到就保持原标题 */ }
  },
  async newTab(cwdOverride, agentHint, groupId, opts) {
    const startDir = stripWinExtPrefix(cwdOverride || state.cwd);
    const id = 't' + (++this.seq);
    const isComfort = agentHint === 'agy' || agentHint === 'devin'; // ==== 二开: agy/devin 一步到位 1.42 行高，免二次建 WebGL（codex 与 claude 保持 1.2）====
    const host = document.createElement('div');
    host.className = 'xterm-instance' + (isComfort ? ' is-agy' : '') + (agentHint === 'devin' ? ' is-devin' : '') + (agentHint === 'codex' ? ' is-codex' : '');
    $('#xterm-host').appendChild(host);
    host.classList.add('show'); // 先可见再 open/fit：display:none 下 fit 量不出尺寸，PTY 会以 80 列出生
    const FitCtor = window.FitAddon ? (window.FitAddon.FitAddon || window.FitAddon) : null;
    const xterm = new window.Terminal({
      fontFamily: this.fontFamily(),
      // ==== 二开: scrollback 5000 → 20000（按需分配约 2.6KB/行，支撑长会话跨 Tab 检索跳转）====
      fontSize: this.fontSize(), fontWeight: this.fontWeight(), lineHeight: isComfort ? 1.42 : 1.2, cursorBlink: true, theme: this.effTheme(), scrollback: 20000,
      allowTransparency: true, // 皮肤垫图：画布透明让 #xterm-host 的背景图透上来（无图时 theme 背景不透明，无损耗）
      allowProposedApi: true, // unicode11 宽度 API 需要
      // claude/codex 等 TUI 会开启鼠标上报，鼠标拖拽被程序吃掉 → 默认无法选中文字。
      // 开这个开关后按住 Option 拖拽即可强制选中复制（iTerm/VS Code 终端同款约定）
      macOptionClickForcesSelection: true,
      // agent 常输出按深色终端设计的 256 色/真彩（如淡蓝路径），在浅色皮肤上几乎隐形；
      // 自动把对比度不足的前景色压暗/提亮到 4.5:1（WCAG AA，VS Code 终端同款默认值）
      minimumContrastRatio: 4.5,
      // ==== 二开: 滚轮一格多滚几行（默认 3 倍≈9 行/格），Alt+滚轮再加速 5 倍翻长输出
      scrollSensitivity: Number(localStorage.getItem('fb_term_scroll')) || 3,
      fastScrollSensitivity: 5, // 按住 Alt 滚 = scrollSensitivity × 5
      // ==== 二开: win-agy —— Windows ConPTY 显式配置（防止窗口缩放/切并排丢回滚行）====
      ...(isWinPlatform() ? { windowsPty: { backend: 'conpty', buildNumber: (window.fanboxEnv && window.fanboxEnv.windowsBuild) || 19041 } } : {}),
      // ==== 二开: OSC 8 超链接接管 ====
      linkHandler: this.oscLinkHandler(id),
    });
    const fit = FitCtor ? new FitCtor() : null;
    if (fit) xterm.loadAddon(fit);
    // 剪贴板支持：右键菜单 + 复制粘贴
    if (!window.__noClipboard && window.ClipboardAddon) {
      try { const C = window.ClipboardAddon.ClipboardAddon || window.ClipboardAddon; xterm.loadAddon(new C()); } catch { /* */ }
    }
    // CJK 宽字符正确宽度：没有它，中文目录名会让 zsh 提示符重绘错列（乱码）
    if (!window.__noUnicode11 && window.Unicode11Addon) {
      try { const U = window.Unicode11Addon.Unicode11Addon || window.Unicode11Addon; xterm.loadAddon(new U()); xterm.unicode.activeVersion = '11'; } catch { /* */ }
    }
    xterm.open(host);
    // ==== 二开: 滚轮接管 —— xterm 对像素级滚动（Mac 触控板/鼠标）有内部 0.3 折扣 + 平滑逻辑，
    // scrollSensitivity 倍率被吃掉大半，「调多少都一样」。attachCustomWheelEventHandler 只覆盖
    // TUI 鼠标上报路径、不覆盖 Viewport 的普通滚动（实测 handler 不触发），所以在宿主元素
    // capture 阶段直接拦，统一积分：deltaY 像素 ÷ 单元格高 × 灵敏度 = 行数。
    // 三种去向：① 普通 shell → scrollLines 直接滚 ② TUI 开鼠标上报（claude code 等）→ 合成
    // SGR 滚轮上报序列按行数发给程序（claude 每收一个上报滚固定行数，放大数量=放大速度，
    // 这就是「进 claude 后调速不生效」的修法）③ alt-screen 无上报（less 裸滚）→ 放行 xterm
    // 原生的「滚轮转方向键」路径。
    host.addEventListener('wheel', (ev) => {
      try {
        if (ev.deltaMode !== WheelEvent.DOM_DELTA_PIXEL || ev.deltaY === 0) return;
        const mouseOn = xterm.modes.mouseTrackingMode !== 'none';
        if (!mouseOn && xterm.buffer.active.type === 'alternate') return; // ③ less 等：原生转方向键
        const sens = Number(localStorage.getItem('fb_term_scroll')) || 3;
        const dims = (() => { try { return xterm._core._renderService.dimensions.css.cell; } catch { return null; } })();
        const cellH = (dims && dims.height) || 20, cellW = (dims && dims.width) || 10;
        const mult = ev.altKey ? sens * 5 : sens; // Alt 快滚保持 ×5 约定
        // Windows 鼠标滚轮每格常上报 ±100~120px，按 1/3 基准归一化以免默认 3x 过冲
        const baseStep = (isWinPlatform() && Math.abs(ev.deltaY) >= 80) ? (ev.deltaY / 100) * 1.6 : (ev.deltaY / cellH);
        sess._wheelAcc = (sess._wheelAcc || 0) + baseStep * mult;
        const lines = Math.trunc(sess._wheelAcc);
        if (lines) {
          sess._wheelAcc -= lines;
          if (mouseOn) {
            // ② 合成 SGR(1006) 滚轮上报：64=上滚 65=下滚，坐标取鼠标所在单元格（现代 TUI 全用 SGR）
            if (xterm.hasSelection()) xterm.clearSelection(); // 滚屏后选区坐标会错位，顺手清掉防残影
            const rect = host.getBoundingClientRect();
            const col = Math.min(xterm.cols, Math.max(1, Math.floor((ev.clientX - rect.left) / cellW) + 1));
            const row = Math.min(xterm.rows, Math.max(1, Math.floor((ev.clientY - rect.top) / cellH) + 1));
            const seq = `\x1b[<${lines < 0 ? 64 : 65};${col};${row}M`;
            window.fanboxPty.input(sess.id, seq.repeat(Math.min(60, Math.abs(lines)))); // 单事件封顶，防触控板甩尾洪泛
          } else {
            xterm.scrollLines(lines); // ① 普通 scrollback
          }
        }
        ev.preventDefault();
        ev.stopImmediatePropagation(); // 拦死 xterm 原生路径，不叠加不重复上报
      } catch { /* 内部 API 变了就放行原生滚动 */ }
    }, { capture: true, passive: false });
    // WebGL 渲染加速（大输出/TUI 不掉帧），失败或上下文丢失回退 DOM 并在条件允许时自动自愈
    const deferWebgl = !!(opts && opts.deferWebgl);
    const sess = { id, xterm, fit, host, webgl: null, _agyStyled: isComfort, _webglNeedsRecover: deferWebgl, _lastActiveAt: deferWebgl ? 0 : Date.now(), sessionAgent: agentHint || undefined, groupId: this.validGroupId(groupId), dead: false, status: 'idle', unread: false, startDir, title: baseOf(startDir || '') || 'shell' };
    this.sessions.push(sess);
    if (!deferWebgl) this.mountWebgl(sess);
    if (fit) try { fit.fit(); } catch { /* */ }
    if (!deferWebgl) this.activate(id);
    else host.classList.remove('show'); // 已量出真实 cols/rows，立刻隐藏后台标签避免抢前台或占 WebGL 槽位
    updateWatches(); // 新终端的项目目录也纳入监听
    const r = await window.fanboxPty.spawn({ id, cwd: startDir, cols: xterm.cols, rows: xterm.rows, theme: state.theme });
    if (!r.ok) { sess.dead = true; xterm.write('\r\n  \x1b[31m终端启动失败：' + (r.error || '') + '\x1b[0m\r\n'); }
    else sess.cwd = r.cwd || startDir; // 末尾 renderTabs 统一带上 cwd 重画
    xterm.onData((d) => {
      if (sess.dead) { if (d === '\r' || d === '\n') this.respawn(sess); return; } // 进程退出后回车真重开
      this.input(id, d);
    });
    xterm.onResize(({ cols, rows }) => { sess.lastInput = Date.now(); sess._outSeq = (sess._outSeq || 0) + 1; window.fanboxPty.resize(id, cols, rows); }); // resize 引发的 TUI 重绘不算 agent 干活
    // ==== 二开: win-agy —— 监听 PowerShell OSC 9;9 与 OSC 7 实时同步真实 cwd（零子进程开销）====
    if (xterm.parser && typeof xterm.parser.registerOscHandler === 'function') {
      const applyOscCwd = (newCwd) => {
        const clean = stripWinExtPrefix(String(newCwd || '').trim());
        if (!clean || !isAbsPath(clean)) return;
        if (sess.cwd !== clean) {
          sess.cwd = clean;
          if (!sess.claudeSessionId) {
            sess.title = baseOf(clean) || sess.title;
            this.renderTabs();
          }
          if (window.fanboxPty && typeof window.fanboxPty.updateCwd === 'function') {
            window.fanboxPty.updateCwd(id, clean);
          }
        }
      };
      xterm.parser.registerOscHandler(9, (data) => {
        if (typeof data === 'string' && data.startsWith('9;')) {
          let dir = data.slice(2).replace(/^"|"$/g, '').trim();
          if (dir) applyOscCwd(dir);
          return true;
        }
        return false;
      });
      xterm.parser.registerOscHandler(7, (data) => {
        if (typeof data === 'string' && /^file:\/\//i.test(data)) {
          const dec = this.decodeOscFilePath(data);
          if (dec && dec.path) applyOscCwd(dec.path);
          return true;
        }
        return false;
      });
    }
    // ==== /二开: win-agy ====
    window.fanboxPty.resize(id, xterm.cols, xterm.rows); // spawn 等待期间 fit 过的 resize 事件无人监听会丢：补发一次对齐 PTY

    // #66 豆包等输入法的中文标点不走组合（keyCode 不是 229）：xterm 在 keydown 就按键位发出英文 , . 并拦下默认行为，
    // 输入法真正给出的「，。」随之被吞。标点键照 xterm 对 A-Z 的老办法放到 keypress 再发——它带的就是输入法给的字符；
    // 多字符标点（……——）走 input 事件由下面接住；两样都没来（keyup 时还悬着）就按键位补发，保证不丢字
    let punct = null;
    host.addEventListener('compositionstart', () => {
      this.recordInputUndo(sess, xterm, 'ime', false);
      const sel = this.getInputSelection(sess, xterm);
      if (sel) this.deleteInputSelection(sess, xterm, sel);
    }, true);
    host.addEventListener('input', (ev) => {
      if (!punct && ev.inputType === 'insertText' && ev.data && !ev.isComposing) {
        this.recordInputUndo(sess, xterm, 'type', false);
        const sel = this.getInputSelection(sess, xterm);
        if (sel) this.deleteInputSelection(sess, xterm, sel);
      }
      if (!punct || ev.inputType !== 'insertText' || !ev.data || ev.isComposing) return;
      punct = null;
      ev.stopPropagation(); // xterm 自己的 input 处理在 keydown 未抬起时本就不收，这里接手，免得两边都发
      try { ev.target.value = ''; } catch { /* */ }
      this.handleTerminalInputData(sess, ev.data);
    }, true);
    // 自定义键盘处理：⌘C 有选中文本则复制，否则发 SIGINT；⌘V 粘贴；⌘+/⌘-/⌘0 字体缩放
    // ==== 二开: win-agy —— 统一 IME 前置门禁 + Windows 记事本级输入体验 + 快捷键矩阵（防 keyup 重复触发）====
    xterm.attachCustomKeyEventHandler((e) => {
      // 严禁抢占中文输入法组合态
      if (e.isComposing || e.keyCode === 229) return true;
      if (e.type === 'keydown') {
        punct = null;
        if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key.length === 1 && /[^\p{L}\p{N}\s]/u.test(e.key)) {
          const sel = term.getInputSelection(sess, xterm);
          if (sel) {
            term.recordInputUndo(sess, xterm, 'bulk', true);
            term.deleteInputSelection(sess, xterm, sel);
          } else {
            term.recordInputUndo(sess, xterm, 'type', false);
          }
          punct = e.key;
          return false;
        }
      } else if (e.type === 'keypress') punct = null;
      else if (e.type === 'keyup' && punct) { const k = punct; punct = null; this.handleTerminalInputData(sess, k); }
      const cmd = e.metaKey || e.ctrlKey;
      const isMac = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || '');
      const primary = isMac ? (e.metaKey && !e.ctrlKey) : (e.ctrlKey && !e.metaKey);
      // Ctrl+A（Windows）/ Cmd+A（macOS）：全选输入区文字（不覆盖系统剪贴板；非输入区保持原透传）
      if (primary && !e.shiftKey && !e.altKey && (e.key === 'a' || e.key === 'A')) {
        const box = term.locateEditableInput(sess, xterm);
        if (box) {
          e.preventDefault();
          if (e.type === 'keydown') { term._stampInputMenu(sess, 'selectAll'); term.selectAllInput(sess, xterm, box); }
          return false;
        }
        return true;
      }
      // Ctrl+Z 撤销 / Ctrl+Shift+Z 与 Ctrl+Y 重做（仅在可编辑输入区接管，对齐记事本；非输入区保持原生透传）
      if (primary && !e.altKey && (e.key === 'z' || e.key === 'Z')) {
        const box = term.locateEditableInput(sess, xterm);
        if (box) {
          e.preventDefault();
          if (e.type === 'keydown') {
            term._stampInputMenu(sess, e.shiftKey ? 'redo' : 'undo');
            if (e.shiftKey) term.redoInput(sess, xterm);
            else term.undoInput(sess, xterm);
          }
          return false;
        }
        return true;
      }
      if (primary && !e.shiftKey && !e.altKey && (e.key === 'y' || e.key === 'Y')) {
        const box = term.locateEditableInput(sess, xterm);
        if (box) {
          e.preventDefault();
          if (e.type === 'keydown') { term._stampInputMenu(sess, 'redo'); term.redoInput(sess, xterm); }
          return false;
        }
        return true;
      }
      // Ctrl+X（输入区剪切：有选区时复制净文本并删除；无选区在输入区内静默不泄漏控制符；非输入区保持透传）
      if (primary && !e.shiftKey && !e.altKey && (e.key === 'x' || e.key === 'X')) {
        const sel = term.getInputSelection(sess, xterm);
        if (sel) {
          e.preventDefault();
          if (e.type === 'keydown') { term._stampInputMenu(sess, 'cut'); term.cutInputSelection(sess, sel); }
          return false;
        }
        if (term.locateEditableInput(sess, xterm)) { e.preventDefault(); return false; }
        return true;
      }
      // Ctrl+C（有选区复制净化 / 无选区透传 SIGINT）& Ctrl+Shift+C
      if (cmd && !e.altKey && (e.key === 'c' || e.key === 'C')) {
        if (xterm.hasSelection()) {
          if (e.type === 'keydown') {
            try {
              const inSel = term.getInputSelection(sess, xterm);
              const sel = inSel ? term.readInputSelectionText(sess, xterm, inSel) : term.getCleanedSelection(sess, xterm);
              navigator.clipboard.writeText(sel);
              term.clearSelectionSilent(xterm, sess);
            } catch { /* */ }
          }
          e.preventDefault();
          return false;
        }
        if (e.shiftKey) { e.preventDefault(); return false; }
        return true;
      }
      // Ctrl+V / Ctrl+Shift+V（仅 keydown 触发一次，锁定当前 sess.id）
      if (cmd && !e.altKey && (e.key === 'v' || e.key === 'V')) {
        e.preventDefault();
        if (e.type === 'keydown') term.pasteInto(xterm, sess.id);
        return false;
      }
      // Ctrl+Shift+P 任意焦点唤起全局文件搜；agyOnly 下 Ctrl+B 折叠侧栏
      if (primary && e.shiftKey && !e.altKey && (e.key === 'p' || e.key === 'P')) {
        e.preventDefault();
        if (e.type === 'keydown') { const open = !$('#cmdk').classList.contains('hidden'); open ? cmdk.close() : cmdk.open(); }
        return false;
      }
      if (isAgyOnly() && primary && !e.shiftKey && !e.altKey && (e.key === 'b' || e.key === 'B')) {
        e.preventDefault();
        if (e.type === 'keydown') toggleSidebar();
        return false;
      }
      // 终端检索：Ctrl+F / Ctrl+Shift+F / Ctrl+G / F3
      if (typeof termSearch !== 'undefined') {
        if (primary && !e.altKey && (e.key === 'f' || e.key === 'F')) {
          e.preventDefault();
          if (e.type === 'keydown') termSearch.open(e.shiftKey ? 'all' : 'current');
          return false;
        }
        if (((primary && !e.altKey && (e.key === 'g' || e.key === 'G')) || (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'F3')) && termSearch.isOpen()) {
          e.preventDefault();
          if (e.type === 'keydown') termSearch.step(e.shiftKey ? -1 : 1);
          return false;
        }
      }
      // Shift+← / Shift+→ / Shift+Home / Shift+End（及 Ctrl+Shift+Home/End）：键盘扩选输入区文字（不污染剪贴板）
      if (e.shiftKey && !e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End')) {
        const allowCtrl = primary && (e.key === 'Home' || e.key === 'End');
        if (!cmd || allowCtrl) {
          const box = term.locateEditableInput(sess, xterm);
          if (box && !(box.startY === box.endY && box.isPlaceholder(box.startY))) {
            e.preventDefault();
            if (e.type === 'keydown') term.extendKeyboardSelection(sess, xterm, box, e.key, allowCtrl);
            return false;
          }
        }
      }
      // 输入区按 Backspace / Delete（含 Ctrl+Backspace / Ctrl+Delete）：有选区则整段删，无选区记录撤回快照后正常删
      if (!e.altKey && (e.key === 'Backspace' || e.key === 'Delete')) {
        if (!cmd) {
          const sel = term.getInputSelection(sess, xterm);
          if (sel) {
            e.preventDefault();
            if (e.type === 'keydown') {
              term.recordInputUndo(sess, xterm, 'bulk', true);
              term.deleteInputSelection(sess, xterm, sel);
            }
            return false;
          }
          if (e.type === 'keydown') term.recordInputUndo(sess, xterm, 'del', false);
        } else if (e.type === 'keydown') {
          term.recordInputUndo(sess, xterm, 'bulk', true);
        }
        return true;
      }
      // 输入区直接键入可打印字符（字母/数字/空格等）：有选区先删选区再写入新字符，无选区记录打字撤回锚点
      if (!cmd && !e.altKey && e.key.length === 1) {
        const sel = term.getInputSelection(sess, xterm);
        if (sel) {
          e.preventDefault();
          if (e.type === 'keydown') {
            const ch = e.key;
            term.recordInputUndo(sess, xterm, 'bulk', true);
            term.deleteInputSelection(sess, xterm, sel, () => term.input(id, ch));
          }
          return false;
        }
        if (e.type === 'keydown') term.recordInputUndo(sess, xterm, 'type', false);
      }
      // Shift+Enter / Ctrl+Enter / Cmd+Enter 换行不误提交
      if ((e.metaKey || e.shiftKey || (isWinPlatform() && e.ctrlKey)) && !e.altKey && (e.key === 'Enter' || e.key === 'Return')) {
        e.preventDefault();
        if (e.type === 'keydown') {
          term.recordInputUndo(sess, xterm, 'bulk', true);
          if (term.getInputSelection(sess, xterm)) term.clearSelectionSilent(xterm, sess);
          term.input(sess.id, '\x1b\r');
        }
        return false;
      }
      // 导航/提交键自动解除输入区选区高亮，避免残留选区导致后续误删；普通 Enter 提交清空本轮撤销栈
      if (e.type === 'keydown' && !cmd && !e.altKey && !e.shiftKey && /^(ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End|PageUp|PageDown|Enter|Escape|Tab)$/.test(e.key)) {
        if (term.getInputSelection(sess, xterm)) term.clearSelectionSilent(xterm, sess);
        else { sess._kbSelAnchor = null; sess._kbSelFocus = null; }
        if (e.key === 'Enter' && term.locateEditableInput(sess, xterm)) {
          term.resetInputUndo(sess);
        }
      }
      // 输入框 ↑/↓ 边界增强
      if (!cmd && !e.altKey && !e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        const seq = term.arrowBoundary(sess, xterm, e.key);
        if (seq) {
          e.preventDefault();
          if (e.type === 'keydown') term.input(sess.id, seq);
          return false;
        }
        return true;
      }
      if (cmd && !e.altKey && (e.key === '=' || e.key === '+' || e.key === '0')) {
        e.preventDefault();
        if (e.type === 'keydown') term.adjustFont(sess, e.key === '0' ? 0 : 1);
        return false;
      }
      if (cmd && !e.altKey && e.key === '-') {
        e.preventDefault();
        if (e.type === 'keydown') term.adjustFont(sess, -1);
        return false;
      }
      return true;
    });
    // ==== /二开: win-agy ====

    // ==== 二开: 点击终端输入框任意位置移动光标（覆盖 Claude Code / Antigravity / Devin）====
    this.bindInputClick(sess);
    this.bindDevinMouseGuard(sess);
    this.bindCursorImeGuard(sess);
    this.bindAgyInlineScrollbackGuard(sess);

    // 右键菜单：复制/粘贴
    host.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const hasSel = xterm.hasSelection();
      const items = [];
      // ==== 二开: 终端复制净化 + 输入区剪切（右键默认走清理，同时提供「复制原文」逃生口）====
      const inSel = hasSel ? term.getInputSelection(sess, xterm) : null;
      if (inSel) {
        items.push({ label: '剪切', fn: () => { term.cutInputSelection(sess, inSel); } });
      }
      if (hasSel) {
        items.push({ label: '复制', fn: () => {
          try { navigator.clipboard.writeText(inSel ? inSel.text : term.getCleanedSelection(sess, xterm)); term.clearSelectionSilent(xterm, sess); } catch {}
        }});
        if (term.cleanCopyEnabled()) items.push({ label: '复制原文', fn: () => {
          try { navigator.clipboard.writeText(xterm.getSelection()); xterm.clearSelection(); } catch {}
        }});
      }
      // ==== 二开 end ====
      // ==== 二开: 右键悬停在文件路径 / 超链接上时提供直接复制路径或链接（配合左键才打开预览的拦截）====
      const rawLink = (sess._hoverLink || '').trim();
      if (rawLink) {
        const isUrl = /^https?:\/\//i.test(rawLink);
        let copyVal = rawLink;
        if (/^file:\/\//i.test(rawLink)) {
          try { copyVal = decodeURIComponent(new URL(rawLink).pathname); }
          catch { copyVal = rawLink.replace(/^file:\/\/(localhost)?/i, '').replace(/#.*$/, ''); }
        }
        items.push({ label: isUrl ? '复制链接' : '复制路径', fn: () => {
          try { navigator.clipboard.writeText(copyVal); toast(isUrl ? '已复制链接' : '已复制路径'); } catch {}
        }});
      }
      items.push({ label: '粘贴', fn: () => term.pasteInto(xterm, sess.id) });
      popupMenu(e, items);
    });
    // 走系统「编辑 > 粘贴」菜单的那条路：图片会以 File 形式落在 clipboardData 上，
    // xterm 只认文字会当没粘。这里截下来落盘换路径，和 ⌘V 一个口径。
    host.addEventListener('paste', (ev) => {
      const files = ev.clipboardData ? [...(ev.clipboardData.files || [])] : [];
      const img = files.find((f) => f.type.startsWith('image/'));
      if (!img || !window.fanboxDrop) {
        if (Date.now() - (term.pastedAt || 0) >= 800 && ev.clipboardData) {
          const txt = ev.clipboardData.getData('text/plain');
          if (txt) term.recordInputUndo(sess, xterm, 'bulk', true);
          const sel = txt ? term.getInputSelection(sess, xterm) : null;
          if (sel) {
            ev.preventDefault();
            ev.stopPropagation();
            term.deleteInputSelection(sess, xterm, sel, () => xterm.paste(txt));
          }
        }
        return; // 无输入区选区时纯文字粘贴交给 xterm 自己处理
      }
      ev.preventDefault();
      ev.stopPropagation(); // 别让 xterm 拿这个事件去粘一段空文本
      if (Date.now() - (term.pastedAt || 0) < 800) return; // ⌘V 那条路已经插过了，别插第二遍
      const targetTabId = sess.id;
      const ext = (img.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
      img.arrayBuffer()
        .then((buf) => window.fanboxDrop.saveTemp(`粘贴图片-${fmtStamp()}.${ext}`, buf))
        .then((r) => { if (r && r.ok) { term.insertPath(r.path, targetTabId); toast('剪贴板图片已存成文件，路径已插入终端'); } })
        .catch(() => toast('剪贴板图片存盘失败', true));
    }, true);

    // ==== 二开: 拦截系统菜单「编辑 > 复制」事件，与 ⌘C / 右键 / 划词即复制同口径净化 ====
    host.addEventListener('copy', (ev) => {
      if (!xterm.hasSelection() || !ev.clipboardData || !term.cleanCopyEnabled()) return;
      try {
        const inSel = term.getInputSelection(sess, xterm);
        ev.clipboardData.setData('text/plain', inSel ? inSel.text : term.getCleanedSelection(sess, xterm));
        ev.preventDefault();
        ev.stopPropagation();
      } catch { /* 静默降级走 xterm 原生复制 */ }
    }, true);
    // ==== 二开 end ====

    // 选中即复制（iTerm2 默认行为）；==== 二开: 输入区划选/⌘A 全选不覆盖剪贴板，保证外部复制→选中输入框→⌘V 替换不被顶掉 ====
    xterm.onSelectionChange(() => {
      if (this._suppressAutoCopy) return; // ==== 二开: 搜索跳转高亮选区不覆盖系统剪贴板 ====
      if (xterm.hasSelection()) {
        if (this.getInputSelection(sess, xterm)) return;
        // ==== 二开: 终端复制净化 ====
        try { navigator.clipboard.writeText(term.getCleanedSelection(sess, xterm)); } catch { /* 静默失败，用户仍可右键/菜单复制 */ }
        // ==== 二开 end ====
      }
    });

    // 识别终端输出里的文件路径 → hover 高亮 + 点击在翻箱打开
    // 三层匹配：引号串（边界最可靠，文件名可含空格）> 斜杠路径 > 带已知扩展名的裸文件名；
    // 长路径折行用逐 cell 拼回逻辑行（CJK 宽字符占两列，下标→坐标必须按 cell 算才不偏移）
    if (xterm.registerLinkProvider) {
      xterm.registerLinkProvider({
        provideLinks: (lineNo, cb) => {
          const buf = xterm.buffer.active;
          if (!buf.getLine(lineNo - 1)) { cb(undefined); return; }
          let startRow = lineNo - 1;
          while (startRow > 0 && buf.getLine(startRow).isWrapped) startRow--;
          let endRow = startRow;
          while (buf.getLine(endRow + 1) && buf.getLine(endRow + 1).isWrapped) endRow++;
          let text = '';
          const pos = []; // pos[i] = 第 i 个字符的终端坐标 {x, y, w}
          for (let row = startRow; row <= endRow; row++) {
            const ln = buf.getLine(row);
            if (!ln) break;
            for (let col = 0; col < ln.length; col++) {
              const cell = ln.getCell(col);
              if (!cell || cell.getWidth() === 0) continue; // 宽字符的占位列
              const ch = cell.getChars() || ' ';
              for (const c of ch) { text += c; pos.push({ x: col + 1, y: row + 1, w: cell.getWidth() }); }
            }
          }
          const t = text.replace(/\s+$/, '');
          const links = []; const found = [];
          const overlaps = (s, e) => found.some((f) => s < f.e && e > f.s);
          const push = (s, e, cand, tail, act) => {
            if (e - s < 3 || overlaps(s, e)) return;
            const a = pos[s], b = pos[e - 1];
            if (!a || !b) return;
            found.push({ s, e, cand, tail });
            links.push({
              range: { start: { x: a.x, y: a.y }, end: { x: b.x + b.w - 1, y: b.y } },
              text: cand,
              decorations: { pointerCursor: true, underline: true },
              hover: () => { sess._hoverLink = cand; },
              leave: () => { if (sess._hoverLink === cand) sess._hoverLink = ''; },
              // ==== 二开: 仅左键点击触发打开，右键留给复制菜单 ====
              activate: (ev) => {
                if (ev && ev.button !== 0) return;
                return act ? act(ev) : this.openTermPath(id, cand, tail, endRow);
              },
            });
          };
          let m;
          // ==== 二开: cockpit ==== file:// URI 直接交给 openTermPath 在当前 tab 右侧展开（防后续按冒号切断）
          const reF = /\bfile:\/\/[^\s'"`<>）（【】「」，。、？！；]+/g;
          while ((m = reF.exec(t)) !== null) {
            const furl = m[0].replace(/[)\],.:;。，？！?!）】>]+$/, '');
            push(m.index, m.index + furl.length, furl, '', () => this.openTermPath(id, furl, '', endRow));
          }
          // 0. URL：直接系统浏览器打开（Electron 的 windowOpenHandler 会转 shell.openExternal）
          // 全角标点不可能裸出现在合法 URL 里（必须百分号编码），排除掉防止「url、后续散文」粘连
          const reU = /\bhttps?:\/\/[^\s'"`<>）（【】「」，。、？！：；]+/g;
          while ((m = reU.exec(t)) !== null) {
            const url = m[0].replace(/[)\],.:;。，？！?!）】>]+$/, '');
            push(m.index, m.index + url.length, url, '', () => window.open(url));
          }
          // 1. 引号串：拖拽插入/agent 输出常用 '…' / "…" 包路径，内容像路径或文件名就整体认
          const reQ = /'([^']{3,})'|"([^"]{3,})"/g;
          while ((m = reQ.exec(t)) !== null) {
            const inner = m[1] || m[2];
            if (!inner.includes('/') && !inner.includes('\\') && !/\.[A-Za-z0-9]{1,8}$/.test(inner)) continue;
            push(m.index + 1, m.index + 1 + inner.length, inner, '');
          }
          // 1.5 Windows 绝对盘符路径（C:\... / D:/...）与 UNC 路径（\\server\share\...）
          const reWin = /(?:[A-Za-z]:[\\/]|\\\\[^\s'"`<>|*?\\/]+\\[^\s'"`<>|*?\\/]+[\\/])[^\s'"`<>|*?）（【】「」，。、？！；]+/g;
          while ((m = reWin.exec(t)) !== null) {
            let raw = m[0].split(/[，。、？！—]+/)[0].replace(/[)\],.;]+$/, '');
            if (raw.length < 4 || overlaps(m.index, m.index + raw.length)) continue;
            const tail = t.slice(m.index + raw.length).split(/['"`]/)[0].slice(0, 160);
            push(m.index, m.index + raw.length, raw, tail);
          }
          // 2. 含斜杠的 token：宽进严出——整个 token 都收（.claude/x、写作/01-xx、/abs、~/x 全覆盖），
          // 配不配下划线交给服务端 stat 验证（散文里的「分发/产品演示——……」会被验证刷掉）。
          // 全角胶水标点（：、，。等）必须进切断集：它们出现在路径「前面」时（看看效果：/tmp/x.png、
          // 顿号列举的第二项），后置 split 救不回来——要么整段散文粘进候选 stat 必败，要么首段为空整条丢弃
          const reP = /[^\s'"`:()（）「」【】<>：；，。、？！]*\/[^\s'"`:()（）「」【】<>：；，。、？！]*/g;
          const r2 = [];
          const truncated = [];
          while ((m = reP.exec(t)) !== null) {
            // 全角标点几乎不出现在路径里，却常把路径和后续散文粘成一个 token：切到第一个为止。
            // … 不进切断集：它是 agent 截断长路径的省略号（…tems/x/截屏.png 开头截断最常见），
            // 一刀切会把整条截断路径切成空串丢掉。… 后面还有 / 说明在路径头/中段，保留；
            // 后面没有 / 的才是粘连散文或尾部截断（basename 已残，搜也搜不到），从右往左切掉
            let raw = m[0].split(/[，。、？！—]+/)[0];
            let gi;
            while ((gi = raw.lastIndexOf('…')) !== -1 && !raw.slice(gi + 1).includes('/')) raw = raw.slice(0, gi);
            raw = raw.replace(/[)\],.:;]+$/, '');
            if (raw.length < 3 || !raw.includes('/') || /^https?:\/\//.test(raw)) continue;
            if (overlaps(m.index, m.index + raw.length)) continue;
            const tail = t.slice(m.index + raw.length).split(/['"`]/)[0].slice(0, 160);
            // 截断路径（.../…）：完整字符串通不过 stat 验证，但 basename 搜索通常能定位，
            // 所以不等待验证，直接给下划线；点开后 openTermPath 会走 basename 搜索兜底。
            const isTruncated = raw.includes('…') || /(^|\/)\.{3,}/.test(raw);
            if (isTruncated) truncated.push({ s: m.index, e: m.index + raw.length, cand: raw, tail });
            else r2.push({ s: m.index, e: m.index + raw.length, cand: raw, tail });
          }
          // 截断路径直接创建链接，避免验证失败导致无法点击
          truncated.forEach((x) => push(x.s, x.e, x.cand, x.tail));
          // 目录候选（结尾 /）：和带扩展名的裸文件名享受同等兜底——验证通过则用精确路径，
          // 验证失败（终端 cwd 与打印的相对路径基准不一致时常见）也保留链接，点开走 basename 搜索。
          // 文件靠扩展名白名单兜底，目录没扩展名，全靠结尾 / 这个强信号（散文几乎不这么写）。
          const dirCands = r2.filter((x) => x.cand.endsWith('/'));
          const finish = () => {
            // 3. 裸文件名：unicode 字符类（调研.md 能点）+ 扩展名白名单（e.g/node.js 不误报）。
            // 紧跟斜杠路径、只隔空格的裸名多半是同一带空格路径的后半段：点哪段都按完整串定位
            //（真分离的如 ls /tmp foo.md，完整串 stat 不中会回落到 basename 搜索，不会开错）
            TERM_LINK_RE_BARE.lastIndex = 0;
            let mm;
            while ((mm = TERM_LINK_RE_BARE.exec(t)) !== null) {
              const end = mm.index + mm[0].length;
              const prev = found.find((f) => f.tail && f.e <= mm.index && /^\s+$/.test(t.slice(f.e, mm.index)));
              if (prev) push(mm.index, end, t.slice(prev.s, end), t.slice(end).split(/['"`]/)[0].slice(0, 160));
              else push(mm.index, end, mm[0], '');
            }
            // 验证未命中的目录候选再兜一刀（已被 apply 精确链接的会被 overlaps 跳过）
            dirCands.forEach((x) => push(x.s, x.e, x.cand, x.tail));
            cb(links.length ? links : undefined);
          };
          if (!r2.length) { finish(); return; }
          const sess0 = this.sessions.find((x) => x.id === id);
          const cwd0 = (sess0 && (sess0.cwd || sess0.startDir)) || state.cwd || '';
          // 验证结果按 (cwd, cand, tail) 缓存：provideLinks 在鼠标移动时反复触发，别反复打接口
          this._vCache = this._vCache || new Map();
          const need = r2.filter((x) => !this._vCache.has(cwd0 + ' ' + x.cand + ' ' + x.tail));
          const apply = () => {
            r2.forEach((x) => { if (this._vCache.get(cwd0 + ' ' + x.cand + ' ' + x.tail)) push(x.s, x.e, x.cand, x.tail); });
            finish();
          };
          if (!need.length) { apply(); return; }
          apiPost('/api/term-verify', { cwd: cwd0, items: need.map((x) => ({ cand: x.cand, tail: x.tail })) }).then((res) => {
            need.forEach((x, i) => this._vCache.set(cwd0 + ' ' + x.cand + ' ' + x.tail, !!(res.results && res.results[i])));
            if (this._vCache.size > 600) { for (const k of this._vCache.keys()) { this._vCache.delete(k); if (this._vCache.size <= 400) break; } }
            apply();
          }).catch(() => finish()); // 验证不可用：宁可不划线，不要误标
        },
      });
    }
    this.renderTabs();
    return sess;
  },
  async respawn(sess) {
    sess.dead = false;
    sess.xterm.reset(); // 清掉死亡残留，新 shell 提示符不和旧画面叠在一起
    const r = await window.fanboxPty.spawn({ id: sess.id, cwd: sess.startDir || state.cwd, cols: sess.xterm.cols, rows: sess.xterm.rows });
    if (!r.ok) { sess.dead = true; sess.xterm.write('\x1b[31m重开失败：' + (r.error || '') + '\x1b[0m\r\n'); }
    else sess.cwd = r.cwd || sess.startDir;
  },
  activate(id) {
    this.active = id;
    this.sessions.forEach((s) => s.host.classList.toggle('show', s.id === id));
    const cur = this.sessions.find((x) => x.id === id);
    if (cur) { cur.unread = false; cur._lastActiveAt = Date.now(); } // 切到该标签即清未读并更新 WebGL LRU
    this.renderTabs();
    const s = this.sessions.find((x) => x.id === id);
    // ==== 二开: cockpit ==== 切换 tab 时同步切换右侧文件展开区（各 tab 独立，不串会话）
    if (cockpitOn()) cockpitPreview.sync(s);
    if (s) {
      // ==== 二开: WebGL 上下文自愈 ==== 后台标签若曾丢上下文，切回前台瞬间自动恢复 WebGL 并重算列宽
      if (!s.webgl && s._webglNeedsRecover) this.recoverWebgl(s);
      this.fitActive();
      if (!(typeof termSearch !== 'undefined' && termSearch.isOpen() && termSearch._keepFocus)) setTimeout(() => s.xterm.focus(), 0);
      // 延迟刷新标题（避开双击窗口：双击的第二下若撞上 renderTabs 重建会丢 dblclick 事件）
      setTimeout(() => this.refreshCwd(s), 600);
    }
  },
  closeTab(id) {
    const i = this.sessions.findIndex((x) => x.id === id);
    if (i < 0) return;
    const s = this.sessions[i];
    try { window.fanboxPty.kill(id); } catch { /* */ }
    // ==== 二开: WebGL 上下文零泄漏 ==== dispose 前抓取 gl，xterm 销毁后立刻调 loseContext 归还 Chromium 16 槽位上限
    const gl = s.webgl && s.webgl._renderer && s.webgl._renderer._gl;
    s.webgl = null;
    s._webglNeedsRecover = false;
    if (s._webglRecoverT) { clearTimeout(s._webglRecoverT); s._webglRecoverT = null; }
    try { s.xterm.dispose(); } catch { /* */ }
    this.releaseGl(gl);
    s.host.remove();
    this.sessions.splice(i, 1);
    if (typeof termSearch !== 'undefined') termSearch.onTabClosed(id);
    if (s._pendingSchedules && s._pendingSchedules.length) this.refreshScheduleRestoreBar();
    updateWatches(); // 该终端的项目目录不再需要监听
    if (!this.sessions.length) {
      this.active = null;
      if (cockpitOn()) {
        cockpitPreview.sync(null);
        this.renderTabs(); // 清空标签栏并立即落盘 tabs: []，杜绝关闭全部 tab 后残留旧快照/预览复活
      } else {
        this.persistTabs();
        this.close();
      }
      return;
    }
    // ==== 二开: tab 分组 —— 关闭组内活跃 tab 时优先切回同组相邻 tab ====
    if (this.active === id) {
      const sameGrp = s.groupId ? this.sessions.filter((x) => x.groupId === s.groupId) : [];
      const next = sameGrp.length ? sameGrp[sameGrp.length - 1] : this.sessions[Math.max(0, i - 1)];
      this.activate(next.id);
    } else this.renderTabs();
  },
  fitActive() {
    const s = this.sessions.find((x) => x.id === this.active);
    if (!s || !s.fit) return;
    requestAnimationFrame(() => { try { s.fit.fit(); } catch { /* */ } });
  },
  // WebGL 字形图集保养：大量中文输出会撑满图集触发分页合并，上游 bug 让汉字画成别字碎片
  //（拖拽窗口能复原＝resize 重建了图集）。忙时每 5 分钟、收工时距上次 >60s 主动重建，重画一帧无感。
  // 图集按字体配置在标签间共享，单独清一个标签会让其他标签的字指向已清空的纹理（大面积丢字），
  // 所以全局节流、到点后所有标签同一 tick 一起清：头一个清掉共享纹理，其余只重建自己的模型并重绘
  atlasCare(now, eager) {
    if (!this._atlasAt) { this._atlasAt = now; return; } // 刚启动图集是干净的，先记时间
    if (now - this._atlasAt < (eager ? 60000 : 300000)) return;
    this._atlasAt = now;
    this.sessions.forEach((s) => { try { s.webgl?.clearTextureAtlas(); } catch { /* */ } });
  },
  // 图集压力监视（分页合并的机制级防线）：addon 每开一页新图集就发事件（同一页会被共享它的每个
  // 标签各转发一次，WeakSet 去重后计数≈真实页数）。页数到 12（上限一般 16，顶格才触发出乱码的
  // 分页合并）就整体重建，让合并从机制上没机会发生。定时的 atlasCare 只回收页内空间、减缓页数增长，
  // 但 clearTextureAtlas 页数只增不减（合并出的大页清空后还永久占坑不可写），压不住时得靠这里真重建
  watchAtlas(wg) {
    if (!wg || !wg.onAddTextureAtlasCanvas) return;
    if (!this._atlasSeen) this._atlasSeen = new WeakSet();
    wg.onAddTextureAtlasCanvas((canvas) => {
      if (this._atlasSeen.has(canvas)) return;
      this._atlasSeen.add(canvas);
      this._atlasPages = (this._atlasPages || 0) + 1;
      if (this._atlasPages < 12 || this._atlasRecycling) return;
      this._atlasRecycling = true;
      requestAnimationFrame(() => this.recycleWebgl()); // 事件在绘制途中同步发出，等这帧画完再动手
    });
  },
  // ==== 二开: WebGL 上下文零泄漏管理与丢失自愈 ====
  // @xterm/addon-webgl 的 dispose() 只移出 DOM、不调 WEBGL_lose_context.loseContext()，
  // 长期开关/重建 tab 会攒满 Chromium 每页 16 个上下文上限并按 FIFO 踢掉最老的活标签，
  // 使其永久退化为 DOM 渲染器（中文标点 letter-spacing 错位 + 鼠标选区漂移）。
  webglEnabled() {
    try { return !window.__noWebgl && !!window.WebglAddon && localStorage.getItem('fanbox.noWebgl') !== '1'; }
    catch { return !window.__noWebgl && !!window.WebglAddon; }
  },
  releaseGl(gl) {
    try {
      if (gl && !gl.isContextLost()) {
        const ext = gl.getExtension('WEBGL_lose_context');
        if (ext) ext.loseContext();
      }
    } catch { /* */ }
  },
  disposeWebgl(wg) {
    if (!wg) return;
    const gl = wg._renderer && wg._renderer._gl;
    try { wg.dispose(); } catch { /* */ }
    this.releaseGl(gl);
  },
  mountWebgl(s) {
    if (!s || !s.xterm || !this.webglEnabled()) return false;
    if (s.webgl) { this.disposeWebgl(s.webgl); s.webgl = null; }
    if (s._webglRecoverT) { clearTimeout(s._webglRecoverT); s._webglRecoverT = null; }
    // ==== 二开: WebGL 活跃上限 LRU 管控 ==== 单页硬上限 16，超过 12 时主动回收最久未访问的隐藏后台标签，切回再按需秒级恢复
    const MAX_WEBGL = 12;
    const liveGl = this.sessions.filter((x) => x !== s && x.webgl);
    if (liveGl.length >= MAX_WEBGL) {
      const victims = liveGl
        .filter((x) => x.id !== this.active && (!x.host || !x.host.classList.contains('show')))
        .sort((a, b) => (a._lastActiveAt || 0) - (b._lastActiveAt || 0));
      let count = liveGl.length;
      while (count >= MAX_WEBGL && victims.length) {
        const v = victims.shift();
        this.disposeWebgl(v.webgl);
        v.webgl = null;
        v._webglNeedsRecover = true;
        count--;
      }
    }
    let wg = null;
    try {
      const Wg = window.WebglAddon.WebglAddon || window.WebglAddon;
      wg = new Wg();
      wg.onContextLoss(() => {
        if (s.webgl !== wg) return;
        this.disposeWebgl(wg);
        s.webgl = null;
        if (!this.webglEnabled() || !this.sessions.includes(s)) return;
        s._webglNeedsRecover = true;
        const now = Date.now();
        s._webglLossTimes = (s._webglLossTimes || []).filter((t) => now - t < 60000);
        s._webglLossTimes.push(now);
        // 60s 内连续丢失 ≥3 次停止定时重试（防 GPU 异常死循环；60s 后切回或手动开关仍可恢复）
        if (s._webglLossTimes.length >= 3) return;
        if (s.host && s.host.classList.contains('show')) {
          if (s._webglRecoverT) clearTimeout(s._webglRecoverT);
          s._webglRecoverT = setTimeout(() => { s._webglRecoverT = null; this.recoverWebgl(s); }, 800);
        }
      });
      s.xterm.loadAddon(wg);
      s.webgl = wg;
      s._webglNeedsRecover = false;
      this.watchAtlas(wg);
      this.patchWebglBg(s);
      return true;
    } catch {
      this.disposeWebgl(wg);
      s.webgl = null;
      return false;
    }
  },
  // ==== 二开: win-agy —— 修复 WebGL 透明垫图下 dim/italic 纯黑补丁 + 精简 Codex 三行灰砖用户消息条 ====
  patchWebglBg(s) {
    try {
      const xt = s && s.xterm;
      const rs = xt && xt._core && xt._core._renderService;
      const ren = rs && rs._renderer && rs._renderer.value;
      const rr = ren && ren._rectangleRenderer && ren._rectangleRenderer.value;
      if (!rr || rr._fbBgPatched || typeof rr.updateBackgrounds !== 'function' || typeof rr._updateRectangle !== 'function') return;
      rr._fbBgPatched = true;

      const BG_MODE_MASK = 50331648;  // 0x03000000
      const BG_COLOR_MASK = 67108863; // 0x03FFFFFF（剔除 DIM / ITALIC / EXTENDED 等非背景色标志位）
      const P256_MODE = 33554432;
      const INVERSE_MASK = 67108864;
      const CODEX_USER_BG = P256_MODE | 238; // Codex CLI 硬编码 256 色 #238 (#444444)

      const origRenderBg = rr.renderBackgrounds.bind(rr);
      rr.renderBackgrounds = () => {
        const gl = rr._gl;
        if (gl && typeof gl.blendFuncSeparate === 'function') {
          gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          try { origRenderBg(); }
          finally { gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); }
          return;
        }
        origRenderBg();
      };

      const isLightTheme = () => state.theme === 'paper' || state.theme === 'editorial';
      const row238Meta = (buf, y) => {
        if (!buf || y < 0 || y >= buf.length) return { is238: false, hasText: false };
        const ln = buf.getLine(y);
        if (!ln) return { is238: false, hasText: false };
        const c0 = ln.getCell(0);
        if (!c0 || c0.getBgColorMode() !== P256_MODE || c0.getBgColor() !== 238) return { is238: false, hasText: false };
        return { is238: true, hasText: ln.translateToString(true).trim().length > 0 };
      };

      const origUpdateRect = rr._updateRectangle.bind(rr);
      rr._updateRectangle = (verts, offset, fg, bg, x0, x1, y) => {
        const isCodex = !!(s.sessionAgent === 'codex' || (s.host && s.host.classList.contains('is-codex')));
        if (isCodex && !(INVERSE_MASK & fg) && (BG_COLOR_MASK & bg) === CODEX_USER_BG) {
          const dim = rr._dimensions;
          if (verts.attributes.length < offset + 8) {
            const next = new Float32Array(Math.max(verts.attributes.length * 2, offset + 16));
            next.set(verts.attributes);
            verts.attributes = next;
          }
          const px = x0 * dim.device.cell.width;
          const py = y * dim.device.cell.height;
          const pw = (x1 - x0) * dim.device.cell.width;
          const ph = dim.device.cell.height;
          if (isLightTheme()) {
            // 浅色主题下 Codex 用户消息文字为 fg=255 浅白，保留克制的深灰半透条保证对比度
            rr._addRectangle(verts.attributes, offset, px, py, pw, ph, 0.16, 0.18, 0.21, 0.84);
          } else {
            // 暗色/蓝莓/壁纸主题：柔和冷灰玻璃底条，替代刺眼不透明 #444444
            rr._addRectangle(verts.attributes, offset, px, py, pw, ph, 0.58, 0.70, 0.80, 0.16);
          }
          return;
        }
        return origUpdateRect(verts, offset, fg, bg, x0, x1, y);
      };

      rr.updateBackgrounds = (model) => {
        const t = rr._terminal;
        const verts = rr._vertices;
        const buf = xt.buffer && xt.buffer.active;
        const isCodex = !!(s.sessionAgent === 'codex' || (s.host && s.host.classList.contains('is-codex')));
        const baseRow = buf ? buf.viewportY : 0;
        let g = 1;
        for (let row = 0; row < t.rows; row++) {
          let skipCodexPad = false;
          if (isCodex && buf) {
            const absY = baseRow + row;
            const cur = row238Meta(buf, absY);
            if (cur.is238 && !cur.hasText) {
              const above = row238Meta(buf, absY - 1);
              const below = row238Meta(buf, absY + 1);
              // 仅隐藏 Codex 用户消息首尾纯空白灰底行（保留多行消息内部段落空行）
              if (!above.is238 || !below.is238) skipCodexPad = true;
            }
          }
          let runStart = -1, runBg = 0, runFg = 0, runInv = false;
          for (let col = 0; col < t.cols; col++) {
            const idx = (row * t.cols + col) * 4;
            const rawBg = model.cells[idx + 1];
            const fg = model.cells[idx + 2];
            const inv = !!(INVERSE_MASK & fg);
            let bg = (BG_MODE_MASK & rawBg) ? (BG_COLOR_MASK & rawBg) : 0;
            if (skipCodexPad && !inv && bg === CODEX_USER_BG) bg = 0;
            if (bg !== runBg || (fg !== runFg && (runInv || inv))) {
              if (runBg !== 0 || runInv) {
                rr._updateRectangle(verts, 8 * g++, runFg, runBg, runStart, col, row);
              }
              runStart = col;
              runBg = bg;
              runFg = fg;
              runInv = inv;
            }
          }
          if (runBg !== 0 || runInv) {
            rr._updateRectangle(verts, 8 * g++, runFg, runBg, runStart, t.cols, row);
          }
        }
        verts.count = g;
      };
      xt.refresh(0, xt.rows - 1);
    } catch { /* WebGL 内部结构变化时静默降级 */ }
  },
  // ==== /二开: win-agy ====
  recoverWebgl(s) {
    if (!s || !s.xterm || s.webgl || !this.webglEnabled() || !this.sessions.includes(s)) return false;
    const now = Date.now();
    const recent = (s._webglLossTimes || []).filter((t) => now - t < 60000);
    s._webglLossTimes = recent;
    if (recent.length >= 3) return false;
    if (!this.mountWebgl(s)) return false;
    if (s.fit && s.host && s.host.classList.contains('show')) {
      requestAnimationFrame(() => {
        try { s.fit.fit(); } catch { /* */ }
        try { s.xterm.refresh(0, Math.max(0, s.xterm.rows - 1)); } catch { /* */ }
      });
    }
    return true;
  },
  // 真重建：所有标签的 WebGL 插件先全部销毁（并显式归还 GL 上下文）、再全部重装。图集按引用计数存活，
  // 边销毁边重装会让新插件捡回那张退化的旧图集，必须两趟分开走
  recycleWebgl() {
    this._atlasRecycling = false;
    this._atlasPages = 0;
    this._atlasSeen = new WeakSet();
    this._atlasAt = Date.now();
    const wants = this.sessions.filter((s) => s.webgl || s._webglNeedsRecover);
    wants.forEach((s) => { this.disposeWebgl(s.webgl); s.webgl = null; });
    if (!this.webglEnabled()) return; // 环境没了 WebGL 就顺势落回 DOM renderer
    wants.forEach((s) => { this.mountWebgl(s); });
    this.fitActive();
  },
  // 兼容渲染模式：关 WebGL 改用 DOM renderer（无字形图集，从机制上杜绝中文乱码；大输出略慢）。
  // 对所有已开标签立即生效；选择存 localStorage，新标签在创建处同样遵守
  setWebgl(on) {
    try { if (on) localStorage.removeItem('fanbox.noWebgl'); else localStorage.setItem('fanbox.noWebgl', '1'); } catch { /* */ }
    if (on) { this._atlasPages = 0; this._atlasSeen = new WeakSet(); this._atlasRecycling = false; }
    this.sessions.forEach((s) => {
      try {
        if (s._webglRecoverT) { clearTimeout(s._webglRecoverT); s._webglRecoverT = null; }
        if (!on) {
          s._webglNeedsRecover = false;
          if (s.webgl) { this.disposeWebgl(s.webgl); s.webgl = null; }
        } else if (!s.webgl) {
          s._webglLossTimes = [];
          this.mountWebgl(s);
        }
      } catch { /* 单个会话失败不拦其他 */ }
    });
    this.fitActive();
  },
  // 字体缩放：⌘+/⌘- 调整字号，⌘0 重置为设置面板配置的基准字号
  adjustFont(sess, delta) {
    if (!sess._fontSize) sess._fontSize = this.fontSize();
    if (delta === 0) sess._fontSize = this.fontSize();
    else sess._fontSize = Math.max(10, Math.min(32, sess._fontSize + delta));
    const xterm = sess.xterm;
    // xterm 没有直接改 fontSize 的 API，通过 options 更新
    xterm.options.fontSize = sess._fontSize;
    // 字号变了要重新 fit，避免内容裁切。顺带清图集防 CJK 残影——图集在同字号标签间共享，
    // 只清自己会让其他标签的字悬空指向已清空的纹理（2.6.1 的教训），必须所有标签同一 tick 一起清
    requestAnimationFrame(() => {
      try { sess.fit.fit(); } catch { /* */ }
      this.sessions.forEach((s) => { try { s.webgl?.clearTextureAtlas?.(); } catch { /* */ } });
    });
    // 通知 PTY 重新获取尺寸（fit 会触发 onResize，已经做了）
  },
  // agent 态势感知：终端有输出→busy；静默 >2.5s→idle；进程退出→dead。
  // 非活动标签产生输出标记未读小点；长任务（busy>4s）完成且窗口失焦/非当前标签时发系统通知。
  markBusy(s) {
    const now = Date.now();
    $('#terminal-panel').classList.remove('term-awaiting'); // 又有动静了，撤掉「轮到你」呼吸
    // 回显过滤：距上次用户输入 <400ms 的输出多半是回显/TUI 重绘，不算 agent 自主干活：
    // 不进入 busy、不推 busyStart；已在 busy 则只续命（agent 干活时排队打字不打断）。
    // 续命只刷新 lastData（推迟评估时机），不刷新 lastReal（任务时长只数自发输出，打字不算工时）
    if (now - (s.lastInput || 0) < 400) { if (s.status === 'busy') s.lastData = now; return; }
    s.lastData = now; s.lastReal = now;
    if (s.status !== 'busy') { s.status = 'busy'; s.busyStart = now; this.renderTabs(); this.roundSnapshot(s); }
    if (s.id !== this.active) { if (!s.unread) { s.unread = true; this.renderTabs(); } }
    this.ensureStatusTick();
  },
  // 回合安全带：agent 开工瞬间给项目静默存档。资格/节流/判重全在服务端，这里只管扔，失败不打扰
  roundSnapshot(s) {
    const dir = s.cwd || s.startDir;
    if (dir) apiPost('/api/snapshot', { path: dir, label: '回合 · ' + (s.title || 'shell') }).catch(() => {});
  },
  // 取缓冲区末尾 n 行纯文本：确认对话框和忙碌页脚都画在底部
  tailText(s, n = 25) {
    try {
      const buf = s.xterm.buffer.active;
      let t = '';
      for (let i = Math.max(0, buf.length - n); i < buf.length; i++) { const ln = buf.getLine(i); if (ln) t += ln.translateToString(true) + '\n'; }
      return t;
    } catch { return ''; }
  },
  // ==== 二开: 四引擎输入框几何定位 + ↑/↓ 边界移动 + 鼠标点击落光标（Claude Code / Antigravity / Devin / Codex）====
  // 四家 TUI 输入框同构：顶边框 `───` + 首行提示符（Claude `❯ ` / Devin `❭ ` / Agy `> ` / Codex `› `，正文均始于 col 2）
  // + 续行两空格缩进 + 底边框 `───`，且硬件光标 (cursorX, cursorY) 实时跟随真实输入点。
  // 顶底双边框夹持可 100% 排除 vim/less/裸 shell 以及无边框的 `> 1. Yes` 选项菜单。
  locateInputBox(sess, xterm) {
    if (!sess || sess.dead || !xterm) return null;
    const buf = xterm.buffer.active;
    const curY = buf.baseY + buf.cursorY;
    const maxY = buf.baseY + xterm.rows - 1;
    const rowText = (y) => { const l = buf.getLine(y); return l ? l.translateToString(true).replace(/\xa0/g, ' ') : ''; };
    const isBorder = (t) => { const s = t.trimStart(); return /^[─━╭╰┌└]/.test(s) && /[─━]{8,}/.test(s); };
    const isHead = (t) => t === '❯' || t === '❭' || t === '>' || t === '›' || /^[❯❭>›] /.test(t);
    let startY = curY;
    for (let guard = 0; startY >= buf.baseY && !isHead(rowText(startY)); startY--, guard++) {
      if (guard > 30) return null;
      const t = rowText(startY);
      if (isBorder(t) || (t.trim() !== '' && !t.startsWith('  '))) return null;
    }
    if (startY < buf.baseY || startY === 0 || !isBorder(rowText(startY - 1))) return null;
    let endY = curY;
    for (let guard = 0; endY <= maxY && !isBorder(rowText(endY + 1)); endY++, guard++) {
      if (guard > 30) return null;
      const nt = rowText(endY + 1);
      if (nt.trim() !== '' && !nt.startsWith('  ')) return null;
    }
    if (endY > maxY || !isBorder(rowText(endY + 1))) return null;
    // 空输入框时 Devin/Claude 常在 col>=2 渲染暗灰 Placeholder（如 "Ask Devin..."，isFgDefault()=false 或 isDim()=true）
    const isPlaceholder = (y) => {
      if (startY !== endY || y !== startY || buf.cursorX > 2) return false;
      const ln = buf.getLine(y);
      const c2 = ln && ln.getCell(2);
      const ch2 = c2 ? c2.getChars().replace(/\xa0/g, ' ') : '';
      if (!ch2.trim()) return true;
      if (c2.isDim()) return true;
      return !c2.isFgDefault() && !/^[/@\[]/.test(ch2);
    };
    const eol = (y) => {
      if (isPlaceholder(y)) return 2;
      const ln = buf.getLine(y);
      let end = 2;
      for (let x = Math.min(xterm.cols, ln ? ln.length : 0) - 1; x >= 2; x--) {
        const c = ln.getCell(x);
        if (c && c.getChars().replace(/\xa0/g, ' ').trim()) { end = Math.max(2, x + (c.getWidth() || 1)); break; }
      }
      return y === curY ? Math.max(end, buf.cursorX) : end;
    };
    return { buf, curY, startY, endY, eol, isPlaceholder };
  },
  arrowBoundary(sess, xterm, key) {
    const box = this.locateInputBox(sess, xterm);
    if (!box) return false;
    if (key === 'ArrowUp') {
      if (box.curY !== box.startY) return false; // 多行输入不在首行：放行原生 ↑ 上移一行
      return box.buf.cursorX > 2 ? '\x01' : false; // 首行不在行首 → Ctrl+A 到最前；已在最前 → 放行翻历史
    }
    if (box.curY !== box.endY) return false; // 多行输入不在末行：放行原生 ↓ 下移一行
    return box.buf.cursorX < box.eol(box.endY) ? '\x05' : false; // 末行不在行尾 → Ctrl+E 到最后；已在最后 → 放行翻历史
  },
  // 同行内从 fromX 移到目标浮点列 floatCol 所需的方向键序列（逐格识别 CJK 双宽字符 + 半字吸附）
  rowMoveSeq(xterm, y, eolCol, fromX, floatCol) {
    const ln = xterm.buffer.active.getLine(y);
    if (!ln) return '';
    let targetX = 2;
    if (floatCol >= eolCol) targetX = eolCol;
    else if (floatCol > 2) {
      let x = 2;
      while (x < eolCol) {
        const c = ln.getCell(x);
        if (c && c.getWidth() === 0) { x++; continue; }
        const w = Math.max(1, (c && c.getWidth()) || 1);
        if (floatCol < x + w) { targetX = floatCol < x + w * 0.5 ? x : x + w; break; }
        x += w;
      }
    }
    if (targetX === fromX) return '';
    const lo = Math.min(fromX, targetX), hi = Math.max(fromX, targetX);
    let steps = 0;
    for (let x = lo; x < hi;) {
      const c = ln.getCell(x);
      if (c && c.getWidth() === 0) { x++; continue; }
      steps++;
      x += Math.max(1, (c && c.getWidth()) || 1);
    }
    if (!steps) return '';
    const pre = xterm.modes.applicationCursorKeysMode ? '\x1bO' : '\x1b[';
    return (pre + (targetX < fromX ? 'D' : 'C')).repeat(steps);
  },
  bindInputClick(sess) {
    if (!sess || !sess.host || sess._inputClickBound) return;
    sess._inputClickBound = true;
    let down = null;
    sess.host.addEventListener('mousedown', (ev) => {
      if (ev.button !== 0 || ev.altKey || ev.metaKey || ev.shiftKey || ev.ctrlKey) { down = null; return; }
      down = { x: ev.clientX, y: ev.clientY, t: Date.now() };
    }, true);
    sess.host.addEventListener('mouseup', (ev) => {
      const d = down; down = null;
      if (!d || ev.button !== 0 || ev.altKey || ev.metaKey || ev.shiftKey || ev.ctrlKey) return;
      if (Math.hypot(ev.clientX - d.x, ev.clientY - d.y) > 5 || Date.now() - d.t > 600) return; // 拖拽选词或长按：放行
      const xterm = sess.xterm;
      if (!xterm || sess.dead || xterm.hasSelection()) return;
      if (sess.host.querySelector('.xterm-cursor-pointer')) return; // 正点在可跳转的文件路径链接上：让链接优先
      const buf = xterm.buffer.active;
      if (buf.viewportY !== buf.baseY) return; // 正在上滚翻看历史输出：不移动底部光标
      const box = this.locateInputBox(sess, xterm);
      if (!box) return;
      const scr = (sess.host.querySelector('.xterm-screen') || sess.host).getBoundingClientRect();
      if (!scr.width || !scr.height || !xterm.cols || !xterm.rows) return;
      const clickRow = Math.floor((ev.clientY - scr.top) / (scr.height / xterm.rows));
      const floatCol = (ev.clientX - scr.left) / (scr.width / xterm.cols);
      if (clickRow < 0 || clickRow >= xterm.rows) return;
      const targetY = buf.baseY + clickRow;
      if (targetY < box.startY || targetY > box.endY) return; // 点击在输入框外：不处理
      if (sess._clickMoveCancel) { sess._clickMoveCancel(); sess._clickMoveCancel = null; }
      if (box.isPlaceholder(targetY)) return; // 空输入框已在 col 2，无需发键
      // ① 同行点击：直接按宽窄字符差瞬移到位
      if (targetY === box.curY) {
        const seq = this.rowMoveSeq(xterm, targetY, box.eol(targetY), buf.cursorX, floatCol);
        if (seq) this.input(sess.id, seq);
        return;
      }
      // ② 跨行点击：先发 ↑/↓ 让 CLI 切到目标视觉行，等重绘回执拿到真实落点列后再补水平 ←/→（闭环零误差，兼容硬换行与软折行）
      const pre = xterm.modes.applicationCursorKeysMode ? '\x1bO' : '\x1b[';
      const vSeq = (pre + (targetY < box.curY ? 'A' : 'B')).repeat(Math.abs(targetY - box.curY));
      let done = false;
      const finish = () => {
        if (done) return;
        const curAbs = xterm.buffer.active.baseY + xterm.buffer.active.cursorY;
        if (curAbs !== targetY) return;
        done = true;
        cleanup();
        const latestBox = this.locateInputBox(sess, xterm);
        const eolCol = latestBox ? latestBox.eol(targetY) : box.eol(targetY);
        const hSeq = this.rowMoveSeq(xterm, targetY, eolCol, xterm.buffer.active.cursorX, floatCol);
        if (hSeq) this.input(sess.id, hSeq);
      };
      const disp = xterm.onWriteParsed ? xterm.onWriteParsed(finish) : null;
      const timer = setTimeout(() => { done = true; cleanup(); }, 220);
      function cleanup() { clearTimeout(timer); if (disp && disp.dispose) disp.dispose(); if (sess._clickMoveCancel === cleanup) sess._clickMoveCancel = null; }
      sess._clickMoveCancel = cleanup;
      this.input(sess.id, vSeq);
    }, true);
  },
  // ==== 二开: win-agy —— 输入区选区删除、Ctrl+A 全选、直接打字/IME/粘贴替换（兼容 TUI 多行框与 PowerShell）====
  clearSelectionSilent(xterm, sess) {
    if (sess) { sess._kbSelAnchor = null; sess._kbSelFocus = null; }
    if (!xterm || !xterm.hasSelection()) return;
    this._suppressAutoCopy = true;
    try { xterm.clearSelection(); }
    catch { /* */ }
    finally { this._suppressAutoCopy = false; }
  },
  readRowRangeText(xterm, y, fromX, toX) {
    const ln = xterm && xterm.buffer && xterm.buffer.active && xterm.buffer.active.getLine(y);
    if (!ln || toX <= fromX) return '';
    let out = '';
    for (let x = fromX; x < toX; ) {
      const c = ln.getCell(x);
      if (c && c.getWidth() === 0) { x++; continue; }
      const ch = (c ? c.getChars().replace(/\xa0/g, ' ') : '') || ' ';
      out += ch;
      x += Math.max(1, (c && c.getWidth()) || 1);
    }
    return out;
  },
  joinInputRows(xterm, box, rowEntries) {
    if (!rowEntries.length) return '';
    if (box.isShell) return rowEntries.map((r) => r.text).join('');
    let out = rowEntries[0].text;
    for (let i = 1; i < rowEntries.length; i++) {
      const prev = rowEntries[i - 1];
      const cur = rowEntries[i];
      const prevLn = box.buf.getLine(prev.y);
      const curLn = box.buf.getLine(cur.y);
      const cols = xterm.cols || 80;
      const prevEol = prev.fullEol;
      // 判定软折行 vs 硬换行：终端原生 isWrapped 或上行触达右边缘且下行首个词放不回上行
      const firstWord = (cur.text.match(/^\S+/) || [''])[0];
      let fwCols = 0;
      for (const ch of [...firstWord]) fwCols += /[\u2e80-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1;
      const softWrap = !!((curLn && curLn.isWrapped) || (prev.text.length > 0 && cur.text.length > 0 && prevEol >= cols - 4 && prevEol + 1 + fwCols >= cols - 1));
      if (softWrap) {
        const lastCh = prev.text[prev.text.length - 1] || '';
        const firstCh = cur.text[0] || '';
        const needSpace = prevEol < cols - 1 && /[A-Za-z0-9.,;:!?]/.test(lastCh) && /[A-Za-z0-9]/.test(firstCh);
        out += (needSpace ? ' ' : '') + cur.text;
      } else {
        out += '\n' + cur.text;
      }
      void prevLn;
    }
    return out;
  },
  readInputSelectionText(sess, xterm, sel) {
    if (!sel || !sel.box || !xterm) return '';
    const box = sel.box;
    const rows = [];
    for (let y = sel.startY; y <= sel.endY; y++) {
      const fromX = y === sel.startY ? sel.startX : box.startCol(y);
      const toX = y === sel.endY ? sel.endX : box.eol(y);
      rows.push({ y, text: this.readRowRangeText(xterm, y, fromX, toX), fullEol: box.eol(y) });
    }
    return this.joinInputRows(xterm, box, rows);
  },
  readInputBoxSnapshot(sess, xterm, box) {
    const b = box || this.locateEditableInput(sess, xterm);
    if (!b || !xterm) return null;
    if (b.startY === b.endY && b.isPlaceholder(b.startY)) {
      return { text: '', isShell: !!b.isShell };
    }
    const rows = [];
    for (let y = b.startY; y <= b.endY; y++) {
      const eol = b.eol(y);
      rows.push({ y, text: this.readRowRangeText(xterm, y, b.startCol(y), eol), fullEol: eol });
    }
    return { text: this.joinInputRows(xterm, b, rows), isShell: !!b.isShell };
  },
  resetInputUndo(sess) {
    if (!sess) return;
    sess._undoStack = [];
    sess._redoStack = [];
    sess._undoEditKind = null;
    sess._undoLastAt = 0;
  },
  recordInputUndo(sess, xterm, kind, force) {
    if (!sess || !xterm || sess._applyingSnapshot) return;
    const box = this.locateEditableInput(sess, xterm);
    if (!box) return;
    const now = Date.now();
    const shouldPush = !!force
      || sess._undoEditKind !== kind
      || (now - (sess._undoLastAt || 0)) > 650;
    sess._undoEditKind = kind;
    sess._undoLastAt = now;
    if (!shouldPush) return;
    const snap = this.readInputBoxSnapshot(sess, xterm, box);
    if (!snap) return;
    if (!sess._undoStack) sess._undoStack = [];
    const top = sess._undoStack[sess._undoStack.length - 1];
    if (!top || top.text !== snap.text) {
      sess._undoStack.push(snap);
      if (sess._undoStack.length > 50) sess._undoStack.shift();
    }
    sess._redoStack = [];
  },
  applyInputSnapshot(sess, xterm, targetSnap) {
    if (!sess || sess.dead || !xterm || !targetSnap) return false;
    const box = this.locateEditableInput(sess, xterm);
    if (!box) return false;
    this.clearSelectionSilent(xterm, sess);
    sess._applyingSnapshot = true;
    sess._undoEditKind = null;
    sess._undoLastAt = 0;

    const releaseWhenPainted = () => {
      let done = false;
      const core = xterm._core;
      const isSync = () => !!(core && core.coreService && core.coreService.decPrivateModes && core.coreService.decPrivateModes.synchronizedOutput);
      const finishRelease = () => {
        if (done) return;
        done = true;
        clearTimeout(t);
        if (disp && disp.dispose) disp.dispose();
        sess._applyingSnapshot = false;
      };
      const disp = xterm.onWriteParsed ? xterm.onWriteParsed(() => { if (!isSync()) finishRelease(); }) : null;
      const t = setTimeout(finishRelease, 140);
    };

    const writeRestored = () => {
      const raw = String(targetSnap.text || '');
      if (raw) {
        if (box.isShell) {
          // 裸 shell 绝不注入原始换行防误执行命令
          this._rawInput(sess.id, raw.replace(/[\r\n]+/g, ' '));
        } else {
          // 统一将换行转为 Shift+Enter（\x1b\r），既不触发 Codex 折叠大段粘贴块，也绝不发裸 \r 误提交
          const clean = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
          this._rawInput(sess.id, clean.replace(/\n/g, '\x1b\r'));
        }
      }
      releaseWhenPainted();
    };

    const isEmpty = box.startY === box.endY && (box.isPlaceholder(box.startY) || box.eol(box.startY) <= box.startCol(box.startY));
    if (isEmpty) {
      writeRestored();
      return true;
    }
    const fullSel = {
      box,
      startY: box.startY,
      startX: box.startCol(box.startY),
      endY: box.endY,
      endX: box.eol(box.endY),
      isFullBox: true,
    };
    this.deleteInputSelection(sess, xterm, fullSel, writeRestored);
    return true;
  },
  undoInput(sess, xterm) {
    if (!sess || !xterm || sess._applyingSnapshot) return false;
    const box = this.locateEditableInput(sess, xterm);
    if (!box) return false;
    const stack = sess._undoStack || [];
    if (!stack.length) return false;
    const cur = this.readInputBoxSnapshot(sess, xterm, box);
    if (!cur) return false;
    let target = null;
    while (stack.length) {
      const cand = stack.pop();
      if (cand && cand.text !== cur.text) { target = cand; break; }
    }
    if (!target) return false;
    if (!sess._redoStack) sess._redoStack = [];
    sess._redoStack.push(cur);
    if (sess._redoStack.length > 50) sess._redoStack.shift();
    return this.applyInputSnapshot(sess, xterm, target);
  },
  redoInput(sess, xterm) {
    if (!sess || !xterm || sess._applyingSnapshot) return false;
    const box = this.locateEditableInput(sess, xterm);
    if (!box) return false;
    const stack = sess._redoStack || [];
    if (!stack.length) return false;
    const cur = this.readInputBoxSnapshot(sess, xterm, box);
    if (!cur) return false;
    let target = null;
    while (stack.length) {
      const cand = stack.pop();
      if (cand && cand.text !== cur.text) { target = cand; break; }
    }
    if (!target) return false;
    if (!sess._undoStack) sess._undoStack = [];
    sess._undoStack.push(cur);
    if (sess._undoStack.length > 50) sess._undoStack.shift();
    return this.applyInputSnapshot(sess, xterm, target);
  },
  extendKeyboardSelection(sess, xterm, box, key, toBoxEdge) {
    if (!sess || !xterm || !box) return false;
    const curSel = this.getInputSelection(sess, xterm);
    if (!curSel || !sess._kbSelAnchor || !sess._kbSelFocus) {
      if (curSel) {
        sess._kbSelAnchor = { y: curSel.startY, x: curSel.startX };
        sess._kbSelFocus = { y: curSel.endY, x: curSel.endX };
      } else {
        const ax = Math.max(box.startCol(box.curY), Math.min(box.buf.cursorX, box.eol(box.curY)));
        sess._kbSelAnchor = { y: box.curY, x: ax };
        sess._kbSelFocus = { y: box.curY, x: ax };
      }
    }
    let { y, x } = sess._kbSelFocus;
    const minC = box.startCol(y);
    const maxC = box.eol(y);
    if (key === 'Home') {
      if (toBoxEdge) { y = box.startY; x = box.startCol(box.startY); }
      else x = minC;
    } else if (key === 'End') {
      if (toBoxEdge) { y = box.endY; x = box.eol(box.endY); }
      else x = maxC;
    } else if (key === 'ArrowLeft') {
      if (x > minC) {
        const ln = box.buf.getLine(y);
        x--;
        if (ln && x > minC) {
          const c = ln.getCell(x);
          if (c && c.getWidth() === 0) x--;
        }
      } else if (y > box.startY) {
        y--;
        x = box.eol(y);
      }
    } else if (key === 'ArrowRight') {
      if (x < maxC) {
        const ln = box.buf.getLine(y);
        const c = ln && ln.getCell(x);
        x = Math.min(maxC, x + Math.max(1, (c && c.getWidth()) || 1));
      } else if (y < box.endY) {
        y++;
        x = box.startCol(y);
      }
    }
    sess._kbSelFocus = { y, x };
    let a = sess._kbSelAnchor, f = sess._kbSelFocus;
    if (a.y === f.y && a.x === f.x) {
      this._suppressAutoCopy = true;
      try { xterm.clearSelection(); } catch {}
      finally { this._suppressAutoCopy = false; }
      return true;
    }
    const start = (a.y < f.y || (a.y === f.y && a.x < f.x)) ? a : f;
    const end = start === a ? f : a;
    const totalCols = (end.y - start.y) * xterm.cols + (end.x - start.x);
    if (totalCols <= 0) return false;
    this._suppressAutoCopy = true;
    try { xterm.select(start.x, start.y, totalCols); }
    catch { /* */ }
    finally { this._suppressAutoCopy = false; }
    return true;
  },
  locateEditableInput(sess, xterm) {
    const box = this.locateInputBox(sess, xterm);
    if (box) return { ...box, startCol: () => 2, isShell: false };
    if (!sess || sess.dead || !xterm || sess.sessionAgent) return null;
    const buf = xterm.buffer && xterm.buffer.active;
    if (!buf || buf.type !== 'normal') return null;
    const curY = buf.baseY + buf.cursorY;
    const maxY = buf.baseY + xterm.rows - 1;
    const rowText = (y) => { const l = buf.getLine(y); return l ? l.translateToString(true).replace(/\xa0/g, ' ') : ''; };
    let startY = curY;
    while (startY > buf.baseY) {
      const ln = buf.getLine(startY);
      if (!ln || !ln.isWrapped) break;
      startY--;
    }
    let endY = curY;
    while (endY < maxY) {
      const nextLn = buf.getLine(endY + 1);
      if (!nextLn || !nextLn.isWrapped) break;
      endY++;
    }
    const head = rowText(startY);
    const m = head.match(/^PS [^\r\n>]+> /);
    if (!m) return null;
    const headLn = buf.getLine(startY);
    if (!headLn) return null;
    // 用逐 cell 累计字符长度换算精确终端列宽（兼容含中文目录名的 PS C:\反重力项目> 提示符）
    let acc = '', promptEndCol = 0;
    for (let x = 0; x < headLn.length; ) {
      const c = headLn.getCell(x);
      if (c && c.getWidth() === 0) { x++; continue; }
      const ch = (c ? c.getChars().replace(/\xa0/g, ' ') : '') || ' ';
      const w = Math.max(1, (c && c.getWidth()) || 1);
      acc += ch;
      x += w;
      if (acc.length >= m[0].length) { promptEndCol = x; break; }
    }
    if (!promptEndCol || (curY === startY && buf.cursorX < promptEndCol)) return null;
    const startCol = (y) => (y === startY ? promptEndCol : 0);
    const eol = (y) => {
      const minC = startCol(y);
      const ln = buf.getLine(y);
      let end = minC;
      for (let x = Math.min(xterm.cols, ln ? ln.length : 0) - 1; x >= minC; x--) {
        const c = ln.getCell(x);
        if (c && c.getChars().replace(/\xa0/g, ' ').trim()) { end = Math.max(minC, x + (c.getWidth() || 1)); break; }
      }
      return y === curY ? Math.max(end, buf.cursorX) : end;
    };
    const isPlaceholder = (y) => startY === endY && y === startY && eol(startY) <= promptEndCol;
    return { buf, curY, startY, endY, startCol, eol, isPlaceholder, isShell: true };
  },
  getInputSelection(sess, xterm) {
    if (!sess || sess.dead || !xterm || !xterm.hasSelection()) return null;
    const selSvc = xterm._core && xterm._core._selectionService;
    if (selSvc && selSvc._activeSelectionMode === 3) return null; // 矩形列选不做线性删除
    const box = this.locateEditableInput(sess, xterm);
    if (!box) return null;
    const pos = typeof xterm.getSelectionPosition === 'function' ? xterm.getSelectionPosition() : null;
    if (!pos || !pos.start || !pos.end) return null;
    let sY = pos.start.y, sX = pos.start.x, eY = pos.end.y, eX = pos.end.x;
    if (sY > eY || (sY === eY && sX > eX)) { [sY, sX, eY, eX] = [eY, eX, sY, sX]; }
    if (eY > sY && eX === 0) { eY -= 1; eX = box.eol(eY); }
    // 严守输入区边界：选区触及聊天历史区或底部状态栏时绝不误删
    if (sY < box.startY || eY > box.endY) return null;
    if (sY === box.startY && box.isPlaceholder(sY)) return null;
    const minStart = box.startCol(sY), maxStart = box.eol(sY);
    const minEnd = box.startCol(eY), maxEnd = box.eol(eY);
    sX = Math.max(minStart, Math.min(sX, maxStart));
    eX = Math.max(minEnd, Math.min(eX, maxEnd));
    // CJK 双宽字符半格对齐：起点落在宽字后半格向左归位，终点落在宽字后半格向右归位
    const sLn = box.buf.getLine(sY);
    if (sLn && sX > minStart) {
      const sc = sLn.getCell(sX);
      if (sc && sc.getWidth() === 0) sX--;
    }
    const eLn = box.buf.getLine(eY);
    if (eLn && eX < maxEnd) {
      const ec = eLn.getCell(eX);
      if (ec && ec.getWidth() === 0) eX++;
    }
    if (sY === eY && eX <= sX) return null;
    const isFullBox = sY === box.startY && sX <= minStart && eY === box.endY && eX >= maxEnd;
    const selObj = { box, startY: sY, startX: sX, endY: eY, endX: eX, isFullBox };
    selObj.text = this.readInputSelectionText(sess, xterm, selObj);
    return selObj;
  },
  _stampInputMenu(sess, action) {
    if (!sess) return;
    sess._lastMenuAct = action;
    sess._lastMenuAt = Date.now();
  },
  cutInputSelection(sess, selOverride) {
    const xterm = sess && sess.xterm;
    if (!sess || sess.dead || !xterm) return false;
    const sel = selOverride || this.getInputSelection(sess, xterm);
    if (!sel) return !!this.locateEditableInput(sess, xterm);
    try { navigator.clipboard.writeText(sel.text || this.readInputSelectionText(sess, xterm, sel)); } catch { /* */ }
    this.recordInputUndo(sess, xterm, 'bulk', true);
    this.deleteInputSelection(sess, xterm, sel);
    return true;
  },
  dispatchMenuEdit(action, sessOverride) {
    if (!sessOverride) {
      if (typeof termSearch !== 'undefined' && termSearch.isOpen && termSearch.isOpen() && document.activeElement?.closest('#term-search')) return false;
      if (!$('#cmdk').classList.contains('hidden')) return false;
      if (document.querySelector('.lightbox, .input-overlay, .modal, .dialog')) return false;
      const ae = document.activeElement;
      if (ae && ae.closest && (
        ae.closest('#preview, .monaco-editor, #term-search, #cmdk') ||
        ((ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable) && !ae.classList.contains('xterm-helper-textarea'))
      )) return false;
      if ($('#terminal-panel').classList.contains('hidden')) return false;
    }
    const sess = sessOverride || this.sessions.find((x) => x.id === this.active);
    if (!sess || sess.dead || !sess.xterm) return false;
    const now = Date.now();
    if (sess._lastMenuAct === action && now - (sess._lastMenuAt || 0) < 60) return true;
    sess._lastMenuAct = action;
    sess._lastMenuAt = now;
    const box = this.locateEditableInput(sess, sess.xterm);
    if (!box) return false;
    if (action === 'selectAll') { this.selectAllInput(sess, sess.xterm, box); return true; }
    if (action === 'cut') return this.cutInputSelection(sess);
    if (action === 'undo') { this.undoInput(sess, sess.xterm); return true; }
    if (action === 'redo') { this.redoInput(sess, sess.xterm); return true; }
    return false;
  },
  selectAllInput(sess, xterm, box) {
    const b = box || this.locateEditableInput(sess, xterm);
    if (!b || !xterm) return false;
    const firstCol = b.startCol(b.startY);
    const lastCol = b.eol(b.endY);
    if (b.startY === b.endY && (b.isPlaceholder(b.startY) || lastCol <= firstCol)) {
      this.clearSelectionSilent(xterm);
      return false;
    }
    const totalCols = (b.endY - b.startY) * xterm.cols + (lastCol - firstCol);
    if (totalCols <= 0) {
      this.clearSelectionSilent(xterm);
      return false;
    }
    if (sess) { sess._kbSelAnchor = { y: b.startY, x: firstCol }; sess._kbSelFocus = { y: b.endY, x: lastCol }; }
    this._suppressAutoCopy = true;
    try { xterm.select(firstCol, b.startY, totalCols); }
    catch { /* */ }
    finally { this._suppressAutoCopy = false; }
    return true;
  },
  countRowCells(xterm, y, fromX, toX) {
    const ln = xterm && xterm.buffer && xterm.buffer.active && xterm.buffer.active.getLine(y);
    if (!ln || toX <= fromX) return 0;
    let steps = 0;
    for (let x = fromX; x < toX; ) {
      const c = ln.getCell(x);
      if (c && c.getWidth() === 0) { x++; continue; }
      steps++;
      x += Math.max(1, (c && c.getWidth()) || 1);
    }
    return steps;
  },
  colMoveSeq(xterm, y, fromX, toX) {
    if (toX === fromX) return '';
    const steps = this.countRowCells(xterm, y, Math.min(fromX, toX), Math.max(fromX, toX));
    if (!steps) return '';
    const pre = xterm.modes && xterm.modes.applicationCursorKeysMode ? '\x1bO' : '\x1b[';
    return (pre + (toX < fromX ? 'D' : 'C')).repeat(steps);
  },
  deleteInputSelection(sess, xterm, sel, afterFn) {
    if (!sess || sess.dead || !xterm || !sel || !sel.box) {
      if (afterFn) afterFn();
      return false;
    }
    if (sess._clickMoveCancel) { sess._clickMoveCancel(); sess._clickMoveCancel = null; }
    if (sess._selDeleteCancel) { sess._selDeleteCancel(); sess._selDeleteCancel = null; }
    this.clearSelectionSilent(xterm, sess);
    const box = sel.box;
    const pre = xterm.modes && xterm.modes.applicationCursorKeysMode ? '\x1bO' : '\x1b[';

    // 路径 ①：裸 PowerShell 单行/自动折行命令 —— 严禁发 ↑/↓（会翻历史），按线性格距发 ←/→ + \x7f 一次原子到位
    if (box.isShell) {
      const linearOffset = (ty, tx) => {
        let total = 0;
        for (let y = box.startY; y < ty; y++) {
          total += this.countRowCells(xterm, y, box.startCol(y), xterm.cols);
        }
        total += this.countRowCells(xterm, ty, box.startCol(ty), tx);
        return total;
      };
      const curPos = linearOffset(box.curY, box.buf.cursorX);
      const startPos = linearOffset(sel.startY, sel.startX);
      const endPos = linearOffset(sel.endY, sel.endX);
      const moveDelta = endPos - curPos;
      const moveSeq = moveDelta ? (pre + (moveDelta < 0 ? 'D' : 'C')).repeat(Math.abs(moveDelta)) : '';
      const delCount = Math.max(0, endPos - startPos);
      if (moveSeq || delCount) this._rawInput(sess.id, moveSeq + '\x7f'.repeat(delCount));
      if (afterFn) afterFn();
      return true;
    }

    // 路径 ②：TUI 输入框同行选区且光标就在本行 —— 单次原子移动 + 精准 \x7f，零延迟无闪烁
    if (sel.startY === sel.endY && sel.startY === box.curY) {
      const moveSeq = this.colMoveSeq(xterm, sel.startY, box.buf.cursorX, sel.endX);
      const delCount = this.countRowCells(xterm, sel.startY, sel.startX, sel.endX);
      if (moveSeq || delCount) this._rawInput(sess.id, moveSeq + '\x7f'.repeat(delCount));
      if (afterFn) afterFn();
      return true;
    }

    // 路径 ③：TUI 跨行选区或跨行光标 —— 闭环帧校验逐行向选区起点精准回删（兼容硬换行与软折行、防 DEC 2026 半帧误判、期间缓存快打字符）
    const targetRelRow = sel.startY - box.startY;
    const targetCol = sel.startX;
    const endRelRow = sel.endY - box.startY;
    const endCol = sel.endX;
    const singleLine = sel.startY === sel.endY;
    const isFullBox = !!sel.isFullBox;
    const core = xterm._core;
    const isSyncOutput = () => !!(core && core.coreService && core.coreService.decPrivateModes && core.coreService.decPrivateModes.synchronizedOutput);
    const frameSig = (b) => {
      const ln = b.buf.getLine(b.curY);
      const txt = ln ? ln.translateToString(true) : '';
      return (b.curY - b.startY) + '|' + b.buf.cursorX + '|' + (b.endY - b.startY + 1) + '|' + txt;
    };

    sess._pendingEditQueue = [];
    let phase = (box.curY === sel.endY) ? 'atEnd' : 'moveVert';
    let done = false;
    let steps = 0;
    let awaitingSig = null;
    let idleTimer = null;
    let maxTimer = null;
    let disp = null;

    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(idleTimer);
      clearTimeout(maxTimer);
      if (disp && disp.dispose) disp.dispose();
      if (sess._selDeleteCancel === finish) sess._selDeleteCancel = null;
      const queued = sess._pendingEditQueue || [];
      sess._pendingEditQueue = null;
      if (afterFn) { try { afterFn(); } catch { /* */ } }
      for (const d of queued) this.input(sess.id, d);
    };
    const bumpIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(finish, 260);
    };
    maxTimer = setTimeout(finish, 1400);
    sess._selDeleteCancel = finish;

    const stepDeleteOnCurrentRow = (curBox) => {
      const curRelRow = curBox.curY - curBox.startY;
      const curCol = curBox.buf.cursorX;
      const rowMin = curBox.startCol(curBox.curY);
      if (isFullBox && curBox.startY === curBox.endY && (curBox.isPlaceholder(curBox.startY) || curBox.eol(curBox.startY) <= rowMin)) {
        finish();
        return;
      }
      if (curRelRow < targetRelRow || (curRelRow === targetRelRow && curCol <= targetCol)) {
        finish();
        return;
      }
      const sig = frameSig(curBox);
      if (awaitingSig !== null && sig === awaitingSig) return;
      if (++steps > 45) { finish(); return; }
      bumpIdle();
      if (curRelRow > targetRelRow) {
        awaitingSig = sig;
        if (curCol > rowMin) {
          const n = this.countRowCells(xterm, curBox.curY, rowMin, curCol);
          this._rawInput(sess.id, '\x7f'.repeat(Math.max(1, n)));
        } else {
          // 光标已在该行首列：发单个 \x7f 跨过硬换行或软折行边界，由下一稳态帧确认真实落点
          this._rawInput(sess.id, '\x7f');
        }
        return;
      }
      // 已回到选区首行 targetRelRow，直接删掉 [targetCol, curCol) 后原子收尾
      const n = this.countRowCells(xterm, curBox.curY, targetCol, curCol);
      if (n > 0) this._rawInput(sess.id, '\x7f'.repeat(n));
      finish();
    };

    const kickEndRow = (curBox) => {
      const hSeq = this.colMoveSeq(xterm, curBox.curY, curBox.buf.cursorX, endCol);
      if (singleLine) {
        const delCount = this.countRowCells(xterm, curBox.curY, targetCol, endCol);
        if (hSeq || delCount) this._rawInput(sess.id, hSeq + '\x7f'.repeat(delCount));
        finish();
        return;
      }
      const rowMin = curBox.startCol(curBox.curY);
      const delCount = this.countRowCells(xterm, curBox.curY, rowMin, endCol);
      phase = 'deleting';
      awaitingSig = frameSig(curBox);
      bumpIdle();
      this._rawInput(sess.id, hSeq + '\x7f'.repeat(Math.max(1, delCount)));
    };

    const onFrame = () => {
      if (done || isSyncOutput()) return;
      const curBox = this.locateEditableInput(sess, xterm);
      if (!curBox) { finish(); return; }
      if (phase === 'moveVert') {
        const curRel = curBox.curY - curBox.startY;
        if (curRel !== endRelRow) return;
        kickEndRow(curBox);
        return;
      }
      if (phase === 'deleting') stepDeleteOnCurrentRow(curBox);
    };

    disp = xterm.onWriteParsed ? xterm.onWriteParsed(onFrame) : null;
    bumpIdle();
    if (phase === 'moveVert') {
      const vSeq = (pre + (sel.endY < box.curY ? 'A' : 'B')).repeat(Math.abs(sel.endY - box.curY));
      this._rawInput(sess.id, vSeq);
    } else {
      kickEndRow(box);
    }
    return true;
  },
  // ==== /二开: win-agy ====
  // ==== 二开: Devin 鼠标点击/划词保护 —— ~/bin/devin 为渲染底部状态栏包了一层 tmux（set -g mouse on），
  // 会触发 xterm 的 mouseTrackingMode="drag"：原生划词被禁用，左键点击/拖拽/双击全被 tmux copy-mode 吃掉，
  // 松手触发 copy-pipe-and-cancel 瞬间弹回底部输入框，且右键还会弹出 tmux 文本菜单。
  // Devin CLI 自身不依赖鼠标点击（只靠 tmux 接管滚轮翻历史），因此在 Devin 标签下强制走 xterm 原生选择，
  // 仅保留 wheel 走上方 SGR 滚轮上报链路，点击/划词/复制/链接/输入框落光标全数恢复正常。
  isDevinMouseGuard(sess, xterm) {
    if (!sess || sess.dead || !xterm) return false;
    if (sess.sessionAgent === 'devin') return true;
    try {
      const buf = xterm.buffer.active;
      const last = buf.getLine(buf.baseY + xterm.rows - 1);
      if (last && /^\[devin\]\s/.test(last.translateToString(true).trimStart())) {
        if (sess.host && !sess.host.classList.contains('is-devin')) sess.host.classList.add('is-devin');
        return true;
      }
    } catch { /* */ }
    return false;
  },
  bindDevinMouseGuard(sess) {
    if (!sess || !sess.xterm) return;
    const xterm = sess.xterm;
    const sel = xterm._core && xterm._core._selectionService;
    if (!sel || typeof sel.shouldForceSelection !== 'function' || sel._fbDevinGuarded) return;
    const origForce = sel.shouldForceSelection.bind(sel);
    sel._fbDevinGuarded = true;
    sel.shouldForceSelection = (ev) => {
      if (this.isDevinMouseGuard(sess, xterm)) return true;
      return origForce(ev);
    };
  },
  // ==== 二开: 终端光标与中文输入法防跳动保护（同步输出锚点锁 + 拼音首帧坐标对齐 + 屏蔽非标准制表位）====
  // 1) stray ESC H / C1 HTS(0x88) 会在 xterm buffer.tabs 永久钉入非 8 倍数幽灵制表位，
  //    导致 bubbletea/ultraviolet(agy) 发 CBT(\x1b[nZ]) 逢 8 倍数列向右偏 8 格悬空、下字弹回形成行内横跳；
  // 2) xterm 6 在 DEC Mode 2026 同步输出(\x1b[?2026h..l)期间锁了 WebGL 渲染但未锁 _syncTextArea/updateCompositionElements/handleCursorMove，
  //    agy 整屏重绘拆成 ~11 个 IPC 分片时会把 IME 锚点与拼音预览条满屏乱甩；
  // 3) CompositionHelper.compositionstart 切 active 时未刷新坐标，首帧会闪回上一次输入留下的旧 left/top。
  bindCursorImeGuard(sess) {
    const xterm = sess && sess.xterm;
    const core = xterm && xterm._core;
    if (!core || xterm._fbCursorImeGuarded) return;
    xterm._fbCursorImeGuarded = true;
    try {
      // ① 清理可能残留的非标准制表位，并屏蔽 stray ESC H / C1 HTS
      const step = (xterm.options && xterm.options.tabStopWidth) || 8;
      const bufs = core._bufferService && core._bufferService.buffers;
      for (const b of [bufs && bufs.normal, bufs && bufs.alt]) {
        if (!b || !b.tabs) continue;
        for (const k of Object.keys(b.tabs)) {
          if (Number(k) % step !== 0) delete b.tabs[k];
        }
      }
      if (core._inputHandler && typeof core._inputHandler.tabSet === 'function') {
        core._inputHandler.tabSet = () => true;
      }
      // ② 同步输出期间锁定 IME 锚点、拼音框更新与光标闪烁重置，帧尾落定后统一补齐
      const dm = core.coreService && core.coreService.decPrivateModes;
      const rs = core._renderService;
      const ch = core._compositionHelper;
      if (dm) {
        const isSync = () => !!dm.synchronizedOutput;
        let taDirty = false, compDirty = false, curDirty = false;
        const origSyncTA = typeof core._syncTextArea === 'function' ? core._syncTextArea.bind(core) : null;
        const origUpdateComp = ch && typeof ch.updateCompositionElements === 'function' ? ch.updateCompositionElements.bind(ch) : null;
        const origHandleCur = rs && typeof rs.handleCursorMove === 'function' ? rs.handleCursorMove.bind(rs) : null;
        if (origSyncTA) {
          core._syncTextArea = () => {
            if (isSync()) { taDirty = true; return; }
            return origSyncTA();
          };
        }
        if (origUpdateComp) {
          ch.updateCompositionElements = (dontRecurse) => {
            if (isSync()) { compDirty = true; return; }
            return origUpdateComp(dontRecurse);
          };
        }
        if (origHandleCur) {
          rs.handleCursorMove = () => {
            if (isSync()) { curDirty = true; return; }
            return origHandleCur();
          };
        }
        const flush = () => {
          if (isSync() || (!taDirty && !compDirty && !curDirty)) return;
          if (curDirty) { curDirty = false; if (origHandleCur) origHandleCur(); }
          if (taDirty) { taDirty = false; if (origSyncTA) origSyncTA(); }
          if (compDirty) { compDirty = false; if (origUpdateComp) origUpdateComp(true); }
        };
        if (typeof xterm.onRender === 'function') xterm.onRender(flush);
        if (typeof xterm.onWriteParsed === 'function') xterm.onWriteParsed(flush);
      }
      // ③ 拼音启动瞬间立刻对齐当前光标坐标，消除首帧残影闪回旧位置
      if (ch && typeof ch.compositionstart === 'function') {
        const origStart = ch.compositionstart.bind(ch);
        ch.compositionstart = () => {
          const r = origStart();
          try { if (typeof ch.updateCompositionElements === 'function') ch.updateCompositionElements(true); } catch { /* */ }
          return r;
        };
      }
    } catch { /* xterm 内部结构变化时静默降级 */ }
  },
  // ==== 二开: agy 内联模式多行输入撑高防吞行（保留历史滚屏 + 缩回/提交精准去重）====
  // 根因：agy(bubbletea/ultraviolet inline) 只维护 rows 高度的可见屏 diff；当多行输入撑高输入框时，
  // 它在 DEC 2026 帧内用 CSI nA 原地覆写可见屏顶行而不把被顶出的行推进 scrollback，导致历史区末尾与
  // 可见屏首行之间出现与新增行数等高的黑洞。提交或删行缩回时 agy 会重绘/刷出这些行。
  // 解法：在 DEC 2026 帧起止对比可见屏：
  // 1) 输入框真增高且 ybase 未涨、内容区上移 d 行 → 克隆被覆写的顶上 d 行插入 ybase（保留颜色/链接/软折行）；
  // 2) 输入框真缩回且 ybase 未涨、顶行与暂存尾部一致 → 从 ybase 前弹出对应行数防重复；
  // 3) 后续提交/刷新使 ybase 增长且紧随其后重绘了暂存行 → 原子去重；若未重绘且已翻过一屏则永久保留。
  bindAgyInlineScrollbackGuard(sess) {
    const xterm = sess && sess.xterm;
    const core = xterm && xterm._core;
    if (!core || xterm._fbAgyScrollbackGuarded) return;
    xterm._fbAgyScrollbackGuarded = true;
    try {
      const bs = core._bufferService;
      const ih = core._inputHandler;
      const dm = core.coreService && core.coreService.decPrivateModes;
      const normalBuf = bs && bs.buffers && bs.buffers.normal;
      if (!bs || !ih || !dm || !normalBuf || !normalBuf.lines || typeof normalBuf.lines.splice !== 'function') return;

      const isFullRule = (s, cols) => {
        const minLen = Math.min(cols, Math.max(20, Math.floor(cols * 0.75)));
        if (!s || s.length < minLen) return false;
        let bars = 0;
        for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 0x2500) bars++;
        return bars >= minLen;
      };
      const findInputBox = (texts, cols) => {
        for (let p = texts.length - 1; p >= 1; p--) {
          if (!/^>(\s|$)/.test(texts[p])) continue;
          let top = -1;
          for (let r = p - 1; r >= Math.max(0, p - 3); r--) {
            if (isFullRule(texts[r], cols)) top = r;
            else if (top !== -1) break;
          }
          if (top === -1) continue;
          let bottom = texts.length - 1;
          for (let b = p + 1; b < texts.length; b++) {
            if (isFullRule(texts[b], cols)) { bottom = b; break; }
          }
          return { top, bottom, height: bottom - top };
        }
        return null;
      };
      const isAgyTarget = (texts) => {
        if (sess.sessionAgent === 'agy') return true;
        if (sess.sessionAgent === 'claude' || sess.sessionAgent === 'devin' || sess.sessionAgent === 'codex') return false;
        if (sess.host && sess.host.classList.contains('is-agy') && !sess.host.classList.contains('is-devin') && !sess.host.classList.contains('is-codex')) return true;
        const tail = texts.slice(-3).join('\n');
        if (/\[devin\]|bypass permissions|\?\s*for shortcuts|OpenAI Codex/i.test(tail)) return false;
        return /Antigravity CLI|shift\+tab to cycle|Gemini\s+\d|·\s*(?:xhigh|high|medium|low)\b/i.test(tail);
      };
      const readVpTexts = (buf) => {
        const out = new Array(bs.rows);
        for (let r = 0; r < bs.rows; r++) {
          const l = buf.lines.get(buf.ybase + r);
          out[r] = l ? l.translateToString(true).trimEnd() : '';
        }
        return out;
      };

      const st = {
        frame: null,
        stash: [],
        stashBase: 0,
        stats: { stashed: 0, popped: 0, deduped: 0, committed: 0 },
      };
      xterm._fbAgyScrollbackState = st;

      const stashIntact = (buf) => {
        const k = st.stash.length;
        if (!k || st.stashBase < 0 || st.stashBase + k > buf.ybase) return false;
        for (let j = 0; j < k; j++) {
          const l = buf.lines.get(st.stashBase + j);
          if (!l || l.translateToString(true).trimEnd() !== st.stash[j]) return false;
        }
        return true;
      };
      const syncUi = (buf, fullRefresh) => {
        sess._outSeq = (sess._outSeq || 0) + 1;
        try { if (bs._onScroll && bs._onScroll.fire) bs._onScroll.fire(buf.ydisp); } catch { /* */ }
        try { if (ih._onRequestSyncScrollBar && ih._onRequestSyncScrollBar.fire) ih._onRequestSyncScrollBar.fire(); } catch { /* */ }
        try { if (core._viewport && typeof core._viewport.queueSync === 'function') core._viewport.queueSync(); } catch { /* */ }
        if (fullRefresh) { try { xterm.refresh(0, bs.rows - 1); } catch { /* */ } }
      };
      const clearStash = () => { st.frame = null; st.stash.length = 0; st.stashBase = 0; };

      if (typeof normalBuf.lines.onTrim === 'function') {
        normalBuf.lines.onTrim((amount) => {
          if (!st.stash.length) return;
          st.stashBase -= amount;
          if (st.stashBase < 0) {
            const drop = -st.stashBase;
            if (drop >= st.stash.length) { st.stash.length = 0; st.stashBase = 0; }
            else { st.stash.splice(0, drop); st.stashBase = 0; }
          }
        });
      }
      if (typeof xterm.onResize === 'function') {
        xterm.onResize(() => { clearStash(); });
      }

      const has2026 = (params) => {
        if (!params || !params.params) return false;
        for (let i = 0; i < params.length; i++) if (params.params[i] === 2026) return true;
        return false;
      };

      const origED = typeof ih.eraseInDisplay === 'function' ? ih.eraseInDisplay.bind(ih) : null;
      if (origED) {
        ih.eraseInDisplay = (params, isSelective) => {
          if (params && params.params && params.params[0] === 3) clearStash();
          return origED(params, isSelective);
        };
      }
      for (const resetFn of ['reset', 'fullReset']) {
        if (typeof ih[resetFn] === 'function') {
          const origFn = ih[resetFn].bind(ih);
          ih[resetFn] = (...args) => { clearStash(); return origFn(...args); };
        }
      }

      const origSet = typeof ih.setModePrivate === 'function' ? ih.setModePrivate.bind(ih) : null;
      const origReset = typeof ih.resetModePrivate === 'function' ? ih.resetModePrivate.bind(ih) : null;
      if (!origSet || !origReset) return;

      ih.setModePrivate = (params) => {
        try {
          if (term.scrollbackGuardEnabled() && has2026(params) && !dm.synchronizedOutput && bs.buffer === normalBuf) {
            const texts = readVpTexts(normalBuf);
            if (st.stash.length > 0 || isAgyTarget(texts)) {
              const box = findInputBox(texts, bs.cols);
              const lines = [];
              const cloneCount = box && box.top > 0 ? box.top : 0;
              for (let r = 0; r < cloneCount; r++) {
                const l = normalBuf.lines.get(normalBuf.ybase + r);
                lines.push(l && typeof l.clone === 'function' ? l.clone() : normalBuf.getBlankLine());
              }
              st.frame = {
                ybase: normalBuf.ybase,
                ydisp: normalBuf.ydisp,
                wasAtBottom: !bs.isUserScrolling && normalBuf.ydisp === normalBuf.ybase,
                rows: bs.rows,
                cols: bs.cols,
                box,
                texts,
                lines,
              };
            }
          }
        } catch { st.frame = null; }
        return origSet(params);
      };

      ih.resetModePrivate = (params) => {
        let needsSync = false;
        let needsRefresh = false;
        try {
          if (has2026(params) && dm.synchronizedOutput && st.frame) {
            const before = st.frame;
            st.frame = null;
            const buf = bs.buffer;
            if (buf === normalBuf && bs.rows === before.rows && bs.cols === before.cols) {
              const dy = buf.ybase - before.ybase;
              const afterTexts = readVpTexts(buf);
              const afterBox = findInputBox(afterTexts, bs.cols);
              const maxScrollback = Math.max(0, buf.lines.maxLength - bs.rows);

              if (dy === 0 && before.box && afterBox && before.box.top >= 0 && afterBox.top >= 0) {
                const d = before.box.top - afterBox.top;
                if (d > 0 && d <= maxScrollback && afterBox.height > before.box.height) {
                  // ① 输入框增高导致内容区上推 d 行且 ybase 未涨：把被覆写的顶上 d 行补写入历史区
                  let exact = true;
                  for (let r = 0; r < afterBox.top; r++) {
                    if (afterTexts[r] !== before.texts[r + d]) { exact = false; break; }
                  }
                  const hasNonEmpty = before.texts.slice(0, d).some((s) => s.length > 0);
                  const heightOk = afterBox.top >= 2 || (hasNonEmpty && (afterBox.height - before.box.height >= d - 1));
                  if (exact && heightOk) {
                    const clipped = before.lines.slice(0, d);
                    const insertAt = buf.ybase;
                    const lenBefore = buf.lines.length;
                    buf.lines.splice(insertAt, 0, ...clipped);
                    const grown = buf.lines.length - lenBefore;
                    const trimmed = d - grown;
                    buf.ybase += grown;
                    buf.ydisp = before.wasAtBottom ? buf.ybase : Math.max(0, before.ydisp - trimmed);
                    if (st.stash.length > 0 && st.stashBase + st.stash.length === buf.ybase - d) {
                      for (let j = 0; j < d; j++) st.stash.push(before.texts[j]);
                    } else {
                      st.stash = before.texts.slice(0, d);
                      st.stashBase = buf.ybase - d;
                    }
                    if (st.stashBase < 0) {
                      const drop = -st.stashBase;
                      if (drop >= st.stash.length) { st.stash.length = 0; st.stashBase = 0; }
                      else { st.stash.splice(0, drop); st.stashBase = 0; }
                    }
                    st.stats.stashed += d;
                    needsSync = true;
                    if (!before.wasAtBottom || trimmed > 0) needsRefresh = true;
                  }
                } else if (d < 0 && afterBox.height < before.box.height && st.stash.length > 0) {
                  // ② 输入框缩回导致内容区下移：若新露出的顶行与暂存尾部完全一致，原子弹出防重复
                  const down = -d;
                  const checkLen = Math.min(before.box.top, afterBox.top - down);
                  let shifted = before.box.top === 0 || checkLen >= 1;
                  for (let r = 0; r < checkLen; r++) {
                    if (afterTexts[r + down] !== before.texts[r]) { shifted = false; break; }
                  }
                  if (shifted && stashIntact(buf) && st.stashBase + st.stash.length === buf.ybase) {
                    const popCount = Math.min(down, st.stash.length);
                    let tailMatch = popCount > 0;
                    for (let j = 0; j < popCount; j++) {
                      const expected = st.stash[st.stash.length - popCount + j];
                      if (afterTexts[down - popCount + j] !== expected) { tailMatch = false; break; }
                    }
                    if (tailMatch) {
                      buf.lines.splice(buf.ybase - popCount, popCount);
                      buf.ybase -= popCount;
                      st.stash.length -= popCount;
                      buf.ydisp = before.wasAtBottom ? buf.ybase : Math.min(before.ydisp, buf.ybase);
                      st.stats.popped += popCount;
                      needsSync = true;
                      if (!before.wasAtBottom) needsRefresh = true;
                    }
                  }
                }
              } else if (dy > 0 && st.stash.length > 0) {
                // ③ 历史区自然推进（提交/清屏/重绘）：检测 agy 是否重绘了暂存行，有则去重，翻过一屏则永久保留
                if (!stashIntact(buf)) {
                  st.stash.length = 0;
                } else {
                  const k = st.stash.length;
                  const s0 = st.stashBase;
                  const sEnd = s0 + k;
                  const allBlank = st.stash.every((s) => s === '');
                  const maxScan = Math.min(buf.lines.length - k, Math.max(sEnd + 8, before.ybase + 6));
                  let dupAt = -1;
                  for (let start = sEnd; start <= maxScan; start++) {
                    if (allBlank && start !== sEnd) break;
                    let allEq = true;
                    for (let j = 0; j < k; j++) {
                      const l = buf.lines.get(start + j);
                      if (!l || l.translateToString(true).trimEnd() !== st.stash[j]) { allEq = false; break; }
                    }
                    if (allEq && allBlank) {
                      const anchor = before.texts[0] || '';
                      const nextL = buf.lines.get(start + k);
                      if (!anchor || !nextL || nextL.translateToString(true).trimEnd() !== anchor) allEq = false;
                    }
                    if (allEq) { dupAt = start; break; }
                  }
                  if (dupAt >= 0) {
                    buf.lines.splice(s0, k);
                    buf.ybase = Math.max(0, buf.ybase - k);
                    if (before.wasAtBottom) buf.ydisp = buf.ybase;
                    else if (buf.ydisp >= sEnd) buf.ydisp = Math.max(0, buf.ydisp - k);
                    else buf.ydisp = Math.min(buf.ydisp, buf.ybase);
                    st.stash.length = 0;
                    st.stats.deduped += k;
                    needsSync = true;
                    if (!before.wasAtBottom) needsRefresh = true;
                  } else if (buf.ybase - sEnd > bs.rows) {
                    st.stats.committed += k;
                    st.stash.length = 0;
                  }
                }
              }
            }
          }
        } catch { /* 静默降级，绝不中断 PTY 解析 */ }
        const ret = origReset(params);
        if (needsSync) syncUi(normalBuf, needsRefresh);
        return ret;
      };
    } catch { /* xterm 内部结构变化时静默降级 */ }
  },
  // ==== 二开 end ====
  // ==== 二开: 终端复制净化（去行尾填充空格 / 剥离 TUI 左边距顶格 / 还原按屏宽硬切的软折行）====
  // 根因：agy（glamour/bubbletea）用显式 0x20 空格把每行铺满到终端右边界（约 cols-3 列）并给正文/代码块加 2/4 格左边距，
  // 且按屏宽写入硬换行；xterm getTrimmedLength() 仅跳过空 cell (code=0) 不裁显式空格，导致复制后 60%+ 是尾随空格并夹带断行。
  scrollbackGuardEnabled() {
    try { return localStorage.getItem('fb_term_scrollback_guard') !== '0'; } catch { return true; }
  },
  setScrollbackGuard(on) {
    try { localStorage.setItem('fb_term_scrollback_guard', on ? '1' : '0'); } catch {}
  },
  cleanCopyEnabled() {
    try { return localStorage.getItem('fb_term_clean_copy') !== '0'; } catch { return true; }
  },
  setCleanCopy(on) {
    try { localStorage.setItem('fb_term_clean_copy', on ? '1' : '0'); } catch {}
  },
  getCleanedSelection(sess, xterm, opts) {
    if (!xterm || !xterm.hasSelection()) return '';
    const rawFallback = () => { try { return xterm.getSelection() || ''; } catch { return ''; } };
    if ((opts && opts.raw) || !this.cleanCopyEnabled()) return rawFallback();
    try {
      // 矩形列选（Alt+拖拽）保持列对齐语义，仅清行尾空白与 NBSP
      const selSvc = xterm._core && xterm._core._selectionService;
      if (selSvc && selSvc._activeSelectionMode === 3) {
        return rawFallback().replace(/\u00a0/g, ' ').split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n');
      }
      const pos = typeof xterm.getSelectionPosition === 'function' ? xterm.getSelectionPosition() : null;
      if (!pos || !pos.start || !pos.end || !xterm.buffer || !xterm.buffer.active) {
        return rawFallback().replace(/\u00a0/g, ' ').split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n');
      }
      return this.cleanBufferRange(sess, xterm, pos.start.x, pos.start.y, pos.end.x, pos.end.y, opts);
    } catch {
      return rawFallback();
    }
  },
  cleanBufferRange(sess, xterm, startX, startY, endX, endY, opts) {
    const buf = xterm && xterm.buffer && xterm.buffer.active;
    if (!buf) return '';
    const cols = xterm.cols || 80;
    const isAgy = !!(sess && sess.sessionAgent === 'agy');
    const unwrap = !(opts && opts.unwrap === false);

    const isBlankChar = (ch) => !ch || ch === ' ' || ch === '\u00a0' || ch === '\t';

    const TABLE_RE = /[│┃┆┇┊┋┌┐└┘├┤┬┴┼╭╮╰╯═║╔╗╚╝╠╣╦╩╬]/;
    const RULE_RE = /^[─━═_*·•=-]{3,}$/;
    const LIST_START_RE = /^(?:[-•●○◦▪▫▸▹►*+] |\d+[.)、] |\d+）|[（(]\d+[）)]|[①-⑳] |\(?[a-zA-Z0-9]\)[ \t]|\[[ xX]\] )/;
    const BARE_BULLET_RE = /^(?:[-•●○◦▪▫*+]|\d+[.)、）])$/;
    const BLOCK_START_RE = /^(?:[#>$❯❭›] ?|… |● |○ |▸ |✓ |✗ |⚠ )/;
    const CODE_START_RE = /^(?:def |class |function |async |const |let |var |import |from |export |return\b|if\s*\(|else\b|elif\b|for\s*\(|while\s*\(|switch\s*\(|case |try\b|catch\s*\(|except\b|finally\b|SELECT |FROM |WHERE |GROUP BY|ORDER BY|HAVING |JOIN |LEFT JOIN|INNER JOIN|CREATE |ALTER |INSERT |UPDATE |DELETE |\/\/|\/\*|\* |# |<!--|\}|\]|\)|"[^"]+"\s*:)/;
    const SENTENCE_END_RE = /[。！？：；][”’」』）)】"']?$/;
    const CJK_CHAR_RE = /[\u4e00-\u9fff]/;

    // 识别 agy（glamour）的排版外壳边距（不写死皮肤色，按 ANSI 色彩模式结构判定）：
    // - 代码块行：0..1 为 default 空格（2 格文档 margin）+ 2..3 为 RGB 空格（2 格代码块外壳）+ 4 为 256 色调色板且默认背景 → 剥 4 格，保留代码内真实缩进；
    // - 文档/表格行：0..1 为 default 空格且第 2 列进入文档色/非空内容/表格行 → 剥 2 格。
    const detectShellMargin = (line, rawLead, padEnd, textHint) => {
      if (rawLead < 2 || line.length < 3) return 0;
      const c0 = line.getCell(0), c1 = line.getCell(1), c2 = line.getCell(2);
      if (!c0 || !c1 || !c2) return 0;
      if (!(isBlankChar(c0.getChars()) && c0.isFgDefault() && c0.isBgDefault())) return 0;
      if (!(isBlankChar(c1.getChars()) && c1.isFgDefault() && c1.isBgDefault())) return 0;
      if (rawLead >= 4 && line.length >= 5) {
        const c3 = line.getCell(3), c4 = line.getCell(4);
        if (c3 && c4 &&
            isBlankChar(c2.getChars()) && c2.isFgRGB() && c2.isBgDefault() &&
            isBlankChar(c3.getChars()) && c3.isFgRGB() && c3.isBgDefault() &&
            c2.getFgColor() === c3.getFgColor() &&
            c4.isFgPalette() && c4.isBgDefault()) {
          return 4;
        }
      }
      if (isAgy || (padEnd >= cols - 8 && !c2.isFgDefault())) {
        if (!c2.isFgDefault() || !isBlankChar(c2.getChars()) || TABLE_RE.test(textHint)) return 2;
      }
      return 0;
    };

    const shouldUnwrap = (prev, curr) => {
      if (!prev.text || !curr.text) return null;
      if (curr.startRow !== prev.endRow + 1) return null;
      if (prev.shellMargin !== curr.shellMargin) return null;
      const aTrim = prev.text.trimEnd(), bTrim = curr.text.trimStart();
      if (!aTrim || !bTrim) return null;
      if (TABLE_RE.test(aTrim) || TABLE_RE.test(bTrim)) return null;
      if (RULE_RE.test(aTrim.trim()) || RULE_RE.test(bTrim)) return null;
      if (LIST_START_RE.test(bTrim) || BLOCK_START_RE.test(bTrim)) return null;
      if (CODE_START_RE.test(bTrim)) return null;
      const asciiCount = (aTrim.match(/[\x20-\x7e]/g) || []).length;
      if (asciiCount / aTrim.length > 0.85 && /[;{},\\]$/.test(aTrim)) return null;
      const prevTrimLead = aTrim.trimStart();
      const prevIsList = LIST_START_RE.test(prevTrimLead) || BARE_BULLET_RE.test(prevTrimLead);
      const indentDiff = curr.indent - prev.indent;
      if (indentDiff !== 0 && !(prevIsList && indentDiff > 0 && indentDiff <= 4)) return null;
      if (SENTENCE_END_RE.test(aTrim)) return null;
      // 标题保护：agy 文档区整行加粗标题不与下方普通正文误拼
      if (prev.isHeadingLike && !curr.isHeadingLike && prev.visEnd < prev.cols * 0.65) return null;
      const hasEdgePad = prev.padEnd >= prev.cols - 8 && prev.padEnd > prev.visEnd;
      const isAgyDoc = isAgy && prev.shellMargin >= 2;
      // agy（ultraviolet diff 渲染）仅在覆写旧长行时才铺满尾部空格，未覆写行 padEnd 可能停在 visEnd 或上次残影列（如 177），
      // 不能据此否认它是按屏宽折行；对 agy 文档区直接锚定 cols - 3，并靠严格溢出证明（visEnd + 1 + tokW >= wrapW）替代 55% 粗阈值。
      const wrapW = hasEdgePad ? prev.padEnd : (isAgyDoc ? (prev.cols - 3) : (prev.cols - 2));
      if (!isAgyDoc && !hasEdgePad && prev.visEnd < Math.floor(wrapW * 0.50)) return null;
      const tokW = curr.firstTokW || 0;
      const hardClipped = prev.visEnd >= wrapW - 2;
      if (!hardClipped && prev.visEnd + 1 + tokW < wrapW) return null;
      return { hardClipped, wrapW };
    };

    const joinUnwrapped = (a, b, info) => {
      const aEnd = a[a.length - 1];
      const bStart = b[0];
      if (info.hardClipped) {
        const cjkAsciiEdge = (CJK_CHAR_RE.test(aEnd) && /[A-Za-z0-9]/.test(bStart)) ||
          (/[A-Za-z0-9]/.test(aEnd) && CJK_CHAR_RE.test(bStart));
        if (cjkAsciiEdge || (/[,;:]/.test(aEnd) && /[A-Za-z0-9]/.test(bStart))) return a + ' ' + b;
        return a + b;
      }
      if ((aEnd === '-' || aEnd === '/') && /[A-Za-z0-9]/.test(bStart)) return a + b;
      if (aEnd === '.' && (/^[a-z0-9.]/.test(bStart) || /(?:\/|~|\.)\.$/.test(a))) return a + b;
      return a + ' ' + b;
    };

    const rows = [];
    for (let r = startY; r <= endY; r++) {
      const line = buf.getLine(r);
      if (!line) continue;
      const isFirst = r === startY;
      const isLast = r === endY;
      const colFrom = isFirst ? startX : 0;
      const colTo = isLast ? endX : line.length;
      if (isLast && !isFirst && endX === 0) continue;

      let rawLead = -1, visEnd = 0, lastVisCol = -1, padEnd = 0, firstTokW = 0;
      for (let x = 0; x < line.length; x++) {
        const c = line.getCell(x);
        if (c && !isBlankChar(c.getChars())) { rawLead = x; break; }
      }
      // 末行只拖到下一行左侧边距空白处（未触及该行任何内容），跳过避免末尾多出假空行
      if (isLast && !isFirst && rawLead >= 0 && colTo <= rawLead) continue;
      if (rawLead >= 0) {
        for (let x = rawLead; x < line.length; x++) {
          const c = line.getCell(x);
          if (!c) break;
          const w = c.getWidth();
          if (w === 0) continue;
          if (isBlankChar(c.getChars())) break;
          firstTokW += w;
        }
      }
      for (let x = line.length - 1; x >= 0; x--) {
        const c = line.getCell(x);
        if (!c) continue;
        const w = c.getWidth() || 1;
        if (!padEnd && c.getCode() !== 0) padEnd = x + w;
        if (!visEnd && !isBlankChar(c.getChars())) { visEnd = x + w; lastVisCol = x; break; }
      }

      const slice = line.translateToString(true, colFrom, colTo).replace(/\u00a0/g, ' ');
      const shellMargin = rawLead >= 0 ? detectShellMargin(line, rawLead, padEnd, slice) : 0;
      let isHeadingLike = false;
      if (shellMargin === 2 && rawLead >= 0 && lastVisCol >= rawLead) {
        const fc = line.getCell(rawLead), lc = line.getCell(lastVisCol);
        if (fc && lc && fc.isFgPalette() && fc.isBold() && lc.isFgPalette() && lc.isBold() && fc.getFgColor() === lc.getFgColor()) {
          isHeadingLike = true;
        }
      }
      if (!isFirst && line.isWrapped && rows.length > 0) {
        const prev = rows[rows.length - 1];
        prev.slice += slice;
        prev.endRow = r;
        prev.visEnd = visEnd;
        prev.padEnd = padEnd;
        prev.colTo = colTo;
        if (prev.empty && slice.trim().length > 0) prev.empty = false;
      } else {
        rows.push({
          startRow: r, endRow: r, cols, colFrom, colTo,
          rawLead, visEnd, padEnd, firstTokW, shellMargin, isHeadingLike, slice,
          empty: slice.trim().length === 0,
        });
      }
    }
    if (!rows.length) return '';

    // 单逻辑行：行内半句选区保留用户手选边缘；拖到行尾空白或整行选中则清理填充空格与左边距
    if (rows.length === 1) {
      const row = rows[0];
      let s = row.slice;
      if (row.colTo >= row.visEnd) s = s.replace(/[ \t]+$/, '');
      if (row.colFrom === 0 && row.colTo >= row.visEnd && s.trim().length > 0) {
        s = s.replace(/^[ \t]+/, '');
      } else if (row.shellMargin > row.colFrom && row.rawLead >= row.shellMargin) {
        const strip = row.shellMargin - row.colFrom;
        const m = s.match(/^ */)[0].length;
        s = s.slice(Math.min(strip, m));
      }
      return s;
    }

    // 多逻辑行：先按行剥离 agy 排版外壳，再对剩余真实缩进取最小公共左缩进整体顶格（保留相对缩进与层级）
    let commonRem = Infinity;
    for (const row of rows) {
      if (row.empty || row.rawLead < 0) continue;
      const rem = Math.max(0, row.rawLead - row.shellMargin);
      if (rem < commonRem) commonRem = rem;
    }
    if (!Number.isFinite(commonRem)) commonRem = 0;

    const items = rows.map((row) => {
      if (row.empty) return { ...row, text: '', indent: 0 };
      const totalDrop = row.shellMargin + commonRem;
      const needDrop = Math.max(0, totalDrop - row.colFrom);
      let s = row.slice.replace(/[ \t]+$/, '');
      if (needDrop > 0) {
        const curLead = s.match(/^ */)[0].length;
        s = s.slice(Math.min(needDrop, curLead));
      }
      const indent = Math.max(0, row.rawLead - totalDrop);
      return { ...row, text: s, indent };
    });

    if (!unwrap) return items.map((it) => it.text).join('\n');

    const merged = [];
    for (const it of items) {
      if (merged.length > 0) {
        const prev = merged[merged.length - 1];
        const info = shouldUnwrap(prev, it);
        if (info) {
          prev.text = joinUnwrapped(prev.text, it.text.trimStart(), info);
          prev.endRow = it.endRow;
          prev.visEnd = it.visEnd;
          prev.padEnd = it.padEnd;
          continue;
        }
      }
      merged.push({ ...it });
    }
    return merged.map((it) => it.text).join('\n');
  },
  // ==== 二开 end ====
  // 轮到你了：终端边缘呼吸几秒，余光可感（agent 干完一段、把球踢回给你）
  awaitGlow() {
    const p = $('#terminal-panel');
    if (!p || p.classList.contains('hidden')) return;
    p.classList.add('term-awaiting');
    clearTimeout(this._awaitT);
    this._awaitT = setTimeout(() => p.classList.remove('term-awaiting'), 6500);
  },
  ensureStatusTick() {
    if (this._statusTimer) return;
    this._statusTimer = setInterval(() => {
      const now = Date.now(); let anyBusy = false;
      this.sessions.forEach((s) => {
        if (s.status !== 'busy') return;
        this.atlasCare(now); // 忙满 5 分钟清一次图集，长中文输出中途也能自愈
        const quiet = now - (s.lastData || 0);
        if (quiet <= 2500) { anyBusy = true; return; } // claude/codex 忙碌心跳约 1s 一帧，容差太紧会闪断误报
        const tail = this.tailText(s);
        // 假静默护栏：页脚仍挂着「esc to interrupt」说明 agent 还在跑（失焦降频/网络卡顿），30s 内不判收工
        if (quiet < 30000 && /esc to interrupt/i.test(tail)) { anyBusy = true; return; }
        const dur = (s.lastReal || 0) - (s.busyStart || 0); // 工时只数自发输出：回显续命不算，免得打字把琐碎回显养肥成「真任务」
        s.status = 'idle';
        this.atlasCare(now, true); // 收工间隙兜底再清一次（距上次 >60s 才动手）
        this.renderTabs();
        this.refreshCwd(s); // 干完一段活，标题对齐终端真实目录
        // 阶段性收工不报喜：底部状态行还挂着后台任务（「1 shell, 1 monitor still running」/「· 1 shell ·」），
        // agent 跑完会被自动唤醒接着干——这会儿弹「完成」是误报。圆点照常变空闲，提醒全部按下，等真收工再响
        const foot = this.tailText(s, 8);
        if (/\bstill running\b/i.test(foot) || /·\s*\d+\s+(shells?|monitors?|tasks?|agents?)\b/i.test(foot)) return;
        const ask = dur > 600 && TERM_ASK_RE.test(tail); // 停在审批/确认界面：等你拍板（不设 4s 门槛，审批常来得很快）
        if (ask || dur > 1500) this.awaitGlow();
        // ==== 二开: win-agy —— 已绑定 agy/codex Tab 由 SQLite 权威状态迁移作为唯一响铃/通知源，杜绝双响 ====
        if ((s.sessionAgent === 'agy' || s.sessionAgent === 'codex') && s.claudeSessionId) return;
        if (ask) {
          playChime('ask'); // 非 done → 单音，和「完成」的双音区分开
          if (!document.hasFocus() || s.id !== this.active) this.notify(s, '等待你确认 · ' + (s.title || 'shell'), this.lastReplyExcerpt(s) || (s.title || 'shell') + ' 在等你拍板');
        } else if (dur > 4000) { // 跑了一会儿的真任务完成：文件区涟漪 + 极轻提示音 + 必要时系统通知
          rippleFileArea();
          playChime('done');
          if (!document.hasFocus() || s.id !== this.active) this.notify(s, 'agent 任务完成 · ' + (s.title || 'shell'), this.lastReplyExcerpt(s) || (s.title || 'shell') + ' 已空闲');
        }
      });
      if (!anyBusy) { clearInterval(this._statusTimer); this._statusTimer = null; }
    }, 600);
  },
  // 收工时从缓冲区捞 agent 最后说的话，做通知预览：剥掉 TUI 框线/输入框/页脚状态行，留正文
  lastReplyExcerpt(s, maxLen = 160) {
    const JUNK = /esc to interrupt|\? for shortcuts|for commands|bypass|auto-accept|accept edits|plan mode|shift\+tab|context left|tokens used|still running|·\s*\d+\s+(shells?|monitors?|tasks?|agents?)\b/i;
    const lines = [];
    for (const raw of this.tailText(s, 40).split('\n')) {
      const t = raw.replace(/^[\s│┃]+|[\s│┃]+$/g, '').replace(/^[⏺●◉>]\s+/, '').trim();
      if (!t) continue;
      if (/^[╭╰╮╯├┤─━┄┆┈·•．.…*=_-]+$/.test(t)) continue; // 纯框线/分隔线
      if (JUNK.test(t)) continue;
      lines.push(t);
    }
    const text = lines.slice(-3).join(' ').replace(/\s+/g, ' ').trim();
    return text.length > maxLen ? text.slice(0, maxLen) + '…' : text;
  },
  notify(s, title, body) {
    if (state.muted) return; // 关掉右上角铃铛后一并屏蔽桌面系统通知（免打扰）
    // 优先走主进程原生 Electron Notification（Windows 配合 AUMID 稳定弹通知气泡，点击按 sid 精准找回活 Tab）
    if (window.fanboxNotify && typeof window.fanboxNotify.show === 'function') {
      window.fanboxNotify.show({
        title: String(title || 'FanBox'),
        body: String(body || ''),
        sid: (s && s.claudeSessionId) || '',
        tabId: (s && s.id) || '',
      }).catch(() => {});
      return;
    }
    try {
      if (typeof Notification === 'undefined') return;
      const fire = () => {
        const n = new Notification(title, { body });
        // 点通知：app 拉回前台 + 切到对应终端标签——多项目并行时直达要操作的那个环境
        n.onclick = () => {
          try { if (window.fanboxWin) window.fanboxWin.focus(); else window.focus(); } catch { /* */ }
          if (s && this.sessions.includes(s)) { this.open(); this.activate(s.id); }
          try { n.close(); } catch { /* */ }
        };
      };
      if (Notification.permission === 'granted') fire();
      else if (Notification.permission !== 'denied') Notification.requestPermission().then((p) => { if (p === 'granted') fire(); });
    } catch { /* 通知不可用就算了 */ }
  },
  // ==== 二开: tab 分组（右键移动到组 + 分组 Tab 收拢 + 单击下拉浮层 + 拖拽入组/整组排序）====
  GROUP_COLORS: ['#4c8dff', '#a78bfa', '#3fb950', '#ff9f43', '#f472b6', '#2dd4bf', '#eab308'],
  groups: null,
  _groupPop: null, // { gid, el, anchor }
  _groupPopBound: false,
  // ==== 二开: tab-schedules —— agy 定时任务快照同步、过期静默过滤与重启顶部确认条一键错峰重挂 ====
  isScheduleExpired(task, now = Date.now()) {
    if (!task) return true;
    if (task.kind === 'timer') return !task.targetAtMs || task.targetAtMs <= now + 15000;
    if (task.kind === 'cron') {
      if (!task.cronExpression) return true;
      // 一次性 cron（MaxIterations=1）若原定触发时刻已过，静默跳过避免误排到明年同日
      if (task.targetAtMs > 0 && task.targetAtMs <= now + 5000) return true;
      return false;
    }
    return true;
  },
  filterPendingSchedules(list, now = Date.now()) {
    if (!Array.isArray(list) || !list.length) return [];
    const seen = new Set();
    const out = [];
    for (const t of list) {
      if (this.isScheduleExpired(t, now)) continue;
      const key = t.taskId || `${t.kind}:${t.cronExpression || t.targetAtMs}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(t);
    }
    return out;
  },
  scheduleMatchesActive(pending, activeList) {
    if (!pending || !Array.isArray(activeList) || !activeList.length) return false;
    return activeList.some((a) => {
      if (a.kind !== pending.kind) return false;
      if (pending.kind === 'cron') return a.cronExpression === pending.cronExpression;
      if (pending.kind === 'timer') return a.targetAtMs > 0 && pending.targetAtMs > 0 && Math.abs(a.targetAtMs - pending.targetAtMs) <= 120000;
      return false;
    });
  },
  formatScheduleWhen(t, now = Date.now()) {
    const pad = (n) => String(n).padStart(2, '0');
    const fmtTs = (ms) => {
      const d = new Date(ms);
      return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    };
    if (t.kind === 'timer' && t.targetAtMs) {
      const remMin = Math.max(1, Math.round((t.targetAtMs - now) / 60000));
      const hh = Math.floor(remMin / 60), mm = remMin % 60;
      return `倒计时 → ${fmtTs(t.targetAtMs)} (${hh ? hh + 'h' : ''}${mm}m)`;
    }
    if (t.kind === 'cron') {
      const suf = t.targetAtMs ? ` → ${fmtTs(t.targetAtMs)}` : (t.maxIterations > 0 ? ` (${t.maxIterations}次)` : ' (周期)');
      return `Cron ${t.cronExpression}${suf}`;
    }
    return '定时任务';
  },
  async syncSessionSchedules() {
    if (this._restoring || this._schedSyncBusy) return;
    const targets = this.sessions.filter((s) => !s.dead && s.sessionAgent === 'agy' && s.claudeSessionId);
    if (!targets.length) return;
    this._schedSyncBusy = true;
    try {
      const ids = [...new Set(targets.map((s) => s.claudeSessionId))];
      const r = await api('/api/session-schedules?ids=' + encodeURIComponent(ids.join(',')));
      if (!r || !r.ok || !r.schedules) return;
      let dirty = false, pendingChanged = false;
      for (const s of targets) {
        const list = Array.isArray(r.schedules[s.claudeSessionId]) ? r.schedules[s.claudeSessionId] : [];
        const prevKey = JSON.stringify(s._activeSchedules || []);
        const nextKey = JSON.stringify(list);
        if (prevKey !== nextKey) { s._activeSchedules = list; dirty = true; }
        // 若用户已手动重新挂上，自动从待确认队列消重并刷新顶部确认条
        if (s._pendingSchedules && s._pendingSchedules.length && list.length) {
          const rest = s._pendingSchedules.filter((p) => !this.scheduleMatchesActive(p, list));
          if (rest.length !== s._pendingSchedules.length) {
            s._pendingSchedules = rest.length ? rest : null;
            pendingChanged = true;
            dirty = true;
          }
        }
      }
      if (dirty) this.persistTabs();
      if (pendingChanged) this.refreshScheduleRestoreBar();
    } catch { /* 老后端不支持或暂不可达时静默跳过 */ }
    finally { this._schedSyncBusy = false; }
  },
  collectPendingSchedules() {
    const now = Date.now();
    const entries = [];
    for (const s of this.sessions) {
      if (s.dead || !s._pendingSchedules || !s._pendingSchedules.length) continue;
      const valid = this.filterPendingSchedules(s._pendingSchedules, now);
      if (!valid.length) { s._pendingSchedules = null; continue; }
      s._pendingSchedules = valid;
      entries.push({ sess: s, tasks: valid });
    }
    return entries;
  },
  refreshScheduleRestoreBar() {
    const panel = $('#terminal-panel');
    let bar = $('#sched-restore-bar');
    if (this._schedRestoring) return;
    const entries = this.collectPendingSchedules();
    const totalTasks = entries.reduce((sum, e) => sum + e.tasks.length, 0);
    if (!panel || !totalTasks) {
      if (bar) bar.remove();
      return;
    }
    const expanded = !!(bar && bar.dataset.expanded === '1');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'sched-restore-bar';
      bar.className = 'sched-restore-bar';
      panel.appendChild(bar);
    }
    bar.dataset.expanded = expanded ? '1' : '0';
    const now = Date.now();
    const rowsHtml = entries.flatMap(({ sess, tasks }) => {
      const grp = sess.groupId ? this.groupById(sess.groupId) : null;
      const grpHtml = grp ? `<span class="sched-restore-grp" style="border-color:${escapeHtml(grp.color)}55;color:${escapeHtml(grp.color)}">${escapeHtml(grp.name)}</span>` : '';
      return tasks.map((t, idx) => `
        <div class="sched-restore-item">
          ${grpHtml}
          <span class="sched-restore-tab" title="${escapeHtml(sess.title || '')}">${escapeHtml(sess.title || baseOf(sess.cwd || '') || sess.id)}</span>
          <span class="sched-restore-when">${escapeHtml(this.formatScheduleWhen(t, now))}</span>
          <span class="sched-restore-preview" title="${escapeHtml(t.promptPreview || '')}">${escapeHtml(t.promptPreview || t.shortTaskId || '')}</span>
          <button class="sched-restore-drop" data-tid="${escapeHtml(sess.id)}" data-idx="${idx}" title="移除此条">×</button>
        </div>
      `);
    }).join('');
    bar.innerHTML = `
      <div class="sched-restore-row">
        <span class="sched-restore-dot"></span>
        <span class="sched-restore-msg">检测到 <b>${totalTasks}</b> 个定时任务待重挂（${entries.length} 个标签）</span>
        <button class="sched-restore-btn" id="sched-restore-toggle">${expanded ? '收起 ▴' : '明细 ▾'}</button>
        <button class="sched-restore-btn primary" id="sched-restore-go">一键恢复</button>
        <button class="sched-restore-x" id="sched-restore-dismiss" title="忽略本次重挂">✕</button>
      </div>
      <div class="sched-restore-list${expanded ? '' : ' hidden'}" id="sched-restore-list">${rowsHtml}</div>
    `;
    const toggleBtn = bar.querySelector('#sched-restore-toggle');
    const listEl = bar.querySelector('#sched-restore-list');
    if (toggleBtn && listEl) {
      toggleBtn.onclick = () => {
        const next = bar.dataset.expanded !== '1';
        bar.dataset.expanded = next ? '1' : '0';
        listEl.classList.toggle('hidden', !next);
        toggleBtn.textContent = next ? '收起 ▴' : '明细 ▾';
      };
    }
    const goBtn = bar.querySelector('#sched-restore-go');
    if (goBtn) goBtn.onclick = () => this.runPendingScheduleRestore();
    const dismissBtn = bar.querySelector('#sched-restore-dismiss');
    if (dismissBtn) {
      dismissBtn.onclick = () => {
        this.sessions.forEach((s) => { s._pendingSchedules = null; });
        this.persistTabs();
        bar.remove();
      };
    }
    bar.querySelectorAll('.sched-restore-drop').forEach((btn) => {
      btn.onclick = () => {
        const tid = btn.dataset.tid;
        const idx = Number(btn.dataset.idx);
        const s = this.sessions.find((x) => x.id === tid);
        if (s && Array.isArray(s._pendingSchedules)) {
          s._pendingSchedules.splice(idx, 1);
          if (!s._pendingSchedules.length) s._pendingSchedules = null;
          this.persistTabs();
        }
        this.refreshScheduleRestoreBar();
      };
    });
  },
  isAgyPromptReady(sess) {
    if (!sess || sess.dead || !sess.xterm || !sess.xterm.buffer) return false;
    if (Date.now() - (sess._lastOutputAt || 0) < 1200) return false;
    const buf = sess.xterm.buffer.active;
    if (!buf || buf.length < 4) return false;
    const start = Math.max(0, buf.length - 18);
    let hasRule = false, hasPrompt = false, hasStatus = false;
    const sidPrefix = sess.claudeSessionId ? sess.claudeSessionId.slice(0, 8) : '';
    for (let i = start; i < buf.length; i++) {
      const ln = buf.getLine(i);
      if (!ln) continue;
      const t = ln.translateToString(true);
      if (/[─━]{10,}/.test(t)) hasRule = true;
      if (/^\s*[>❯❭]\s*$/.test(t) || /^\s*[>❯❭]\s/.test(t)) hasPrompt = true;
      if ((sidPrefix && t.includes(sidPrefix)) || /(Gemini|Claude|Opus|Sonnet|Neon|Carbon)/.test(t)) hasStatus = true;
    }
    return hasRule && hasPrompt && hasStatus;
  },
  async waitForAgyReady(sess, timeoutMs = 45000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!sess || sess.dead || !this.sessions.includes(sess)) return false;
      try {
        const h = await api('/api/session-host?id=' + encodeURIComponent(sess.claudeSessionId || '') + '&agent=agy');
        if (h && h.ok && h.open && h.termId === sess.id && this.isAgyPromptReady(sess)) return true;
      } catch { /* 继续等 */ }
      await new Promise((r) => setTimeout(r, 600));
    }
    return false;
  },
  buildScheduleRearmPrompt(tasks, now = Date.now()) {
    const pad = (n) => String(n).padStart(2, '0');
    const fmtFull = (ms) => {
      const d = new Date(ms);
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    };
    const descOne = (t) => {
      const ref = t.shortTaskId ? `历史记录中 ${t.shortTaskId}` : '上一轮';
      if (t.kind === 'cron') {
        const ps = [`CronExpression="${t.cronExpression}"`];
        if (t.exactTiming) ps.push('ExactTiming=true');
        if (t.isDaemon) ps.push('IsDaemon=true');
        if (t.maxIterations > 0) ps.push(`MaxIterations=${t.maxIterations}`);
        return `原样复用${ref}的完整 Prompt 参数，按参数（${ps.join(', ')}）重新挂上定时任务`;
      }
      const remSec = Math.max(15, Math.round((t.targetAtMs - now) / 1000));
      const cond = t.timerCondition || 'never';
      return `原样复用${ref}的完整 Prompt 参数，按原定触发时间 ${fmtFull(t.targetAtMs)} 重新挂上倒计时（DurationSeconds=${remSec}, TimerCondition="${cond}"）`;
    };
    if (tasks.length === 1) {
      return `刚才终端 agy 进程重启过，之前内存里的定时任务已随旧进程销毁。请现在只调一次 schedule 工具，${descOne(tasks[0])}，不要执行其他命令，挂好后一句话确认即可。`;
    }
    const items = tasks.map((t, i) => `${i + 1}. ${descOne(t)}`).join('；');
    return `刚才终端 agy 进程重启过，之前内存里的定时任务已随旧进程销毁。请现在调用 ${tasks.length} 次 schedule 工具分别重新挂上：${items}。不要执行其他命令，全部挂好后一句话确认即可。`;
  },
  async runPendingScheduleRestore() {
    if (this._schedRestoring) return;
    const entries = this.collectPendingSchedules();
    if (!entries.length) { this.refreshScheduleRestoreBar(); return; }
    this._schedRestoring = true;
    const bar = $('#sched-restore-bar');
    const msgEl = bar && bar.querySelector('.sched-restore-msg');
    const goBtn = bar && bar.querySelector('#sched-restore-go');
    const dismissBtn = bar && bar.querySelector('#sched-restore-dismiss');
    if (goBtn) { goBtn.disabled = true; goBtn.textContent = '恢复中…'; }
    if (dismissBtn) dismissBtn.disabled = true;
    let sentTabs = 0, sentTasks = 0, skippedDup = 0, failedTabs = 0;
    try {
      for (let i = 0; i < entries.length; i++) {
        const { sess } = entries[i];
        if (!this.sessions.includes(sess) || sess.dead) continue;
        const fresh = this.filterPendingSchedules(sess._pendingSchedules || []);
        if (!fresh.length) { sess._pendingSchedules = null; continue; }
        if (msgEl) msgEl.innerHTML = `正在重挂 <b>${i + 1}/${entries.length}</b>：${escapeHtml(sess.title || sess.id)}…`;
        const ready = await this.waitForAgyReady(sess, 45000);
        if (!ready) { failedTabs++; continue; }
        // ==== 二开: win-agy —— 前置查询失败中止不盲发 + 进程代次校验 + 确认落库后再移出队列 ====
        let need = fresh;
        let preLive = [];
        try {
          const cur = await api('/api/session-schedules?ids=' + encodeURIComponent(sess.claudeSessionId));
          if (!cur || !cur.ok) throw new Error('schedule precheck failed');
          preLive = (cur.schedules && cur.schedules[sess.claudeSessionId]) || [];
          need = fresh.filter((p) => !this.scheduleMatchesActive(p, preLive));
          skippedDup += fresh.length - need.length;
        } catch {
          // 前置查询失败：中止该条重挂并保留在确认条，绝不盲发
          failedTabs++;
          continue;
        }
        if (!need.length) {
          sess._pendingSchedules = null;
          this.persistTabs();
          continue;
        }
        // 校验目标 Tab 进程代次未换代
        if (window.fanboxPty && typeof window.fanboxPty.registrySnapshot === 'function') {
          try {
            const snap = await window.fanboxPty.registrySnapshot();
            const meta = snap && snap.entries && snap.entries[sess.id];
            if (meta && meta.sid && meta.sid !== sess.claudeSessionId) { failedTabs++; continue; }
            if (meta && sess.agyPid && meta.agyPid && (meta.agyPid !== sess.agyPid || (sess.agyCreatedAt && meta.agyCreatedAt && meta.agyCreatedAt !== sess.agyCreatedAt))) {
              failedTabs++;
              continue;
            }
          } catch { /* */ }
        }
        const prompt = this.buildScheduleRearmPrompt(need, Date.now());
        this.input(sess.id, '\x1b[200~' + prompt + '\x1b[201~');
        await new Promise((r) => setTimeout(r, 180));
        this.input(sess.id, '\r');
        // 等待 3–8s 轮询 SQLite 确认新 schedule 步（step_type=132, status=2）已落库后再清队列
        let remaining = need;
        for (let attempt = 0; attempt < 4; attempt++) {
          await new Promise((r) => setTimeout(r, attempt === 0 ? 3000 : 1800));
          try {
            const chk = await api('/api/session-schedules?ids=' + encodeURIComponent(sess.claudeSessionId));
            if (chk && chk.ok && chk.schedules) {
              const nowLive = chk.schedules[sess.claudeSessionId] || [];
              remaining = remaining.filter((p) => !this.scheduleMatchesActive(p, nowLive));
              if (!remaining.length) break;
            }
          } catch { /* 继续重试直到窗口结束 */ }
        }
        if (!remaining.length) {
          sess._pendingSchedules = null;
          sentTabs++;
          sentTasks += need.length;
        } else {
          sess._pendingSchedules = remaining;
          if (remaining.length < need.length) {
            sentTabs++;
            sentTasks += (need.length - remaining.length);
          }
          failedTabs++;
        }
        this.persistTabs();
        // ==== /二开: win-agy ====
        // 错峰 2.5s 防多标签并发打爆模型限流
        if (i + 1 < entries.length) await new Promise((r) => setTimeout(r, 2500));
      }
    } finally {
      this._schedRestoring = false;
      this.persistTabs();
      this.refreshScheduleRestoreBar();
      setTimeout(() => this.syncSessionSchedules(), 12000);
    }
    const parts = [];
    if (sentTasks) parts.push(`已向 ${sentTabs} 个标签发送 ${sentTasks} 个定时任务重挂指令`);
    if (skippedDup) parts.push(`${skippedDup} 个已在运行跳过`);
    if (failedTabs) parts.push(`${failedTabs} 个标签未就绪待重试`);
    if (parts.length) toast(parts.join('，'), failedTabs > 0 && !sentTasks);
  },
  // ==== /二开: tab-schedules ====
  loadGroups(fallback) {
    if (Array.isArray(this.groups) && (this.groups.length || !Array.isArray(fallback) || !fallback.length)) return this.groups;
    let list = null;
    try { list = JSON.parse(localStorage.getItem('fb_term_groups') || 'null'); } catch { list = null; }
    const usedFallback = (!Array.isArray(list) || !list.length) && Array.isArray(fallback) && fallback.length;
    if (usedFallback) list = fallback;
    this.groups = Array.isArray(list)
      ? list.filter((g) => g && typeof g.id === 'string' && g.id && typeof g.name === 'string' && g.name.trim())
            .map((g, idx) => ({ id: g.id, name: g.name.trim(), color: g.color || this.GROUP_COLORS[idx % this.GROUP_COLORS.length] }))
      : [];
    if (usedFallback && this.groups.length) {
      try { localStorage.setItem('fb_term_groups', JSON.stringify(this.groups)); } catch { /* */ }
    }
    return this.groups;
  },
  saveGroups() {
    this.loadGroups();
    try { localStorage.setItem('fb_term_groups', JSON.stringify(this.groups)); } catch { /* */ }
    this.persistTabs();
  },
  validGroupId(gid) {
    if (!gid) return '';
    const gs = this.loadGroups();
    return gs.some((g) => g.id === gid) ? gid : '';
  },
  groupById(gid) {
    if (!gid) return null;
    return this.loadGroups().find((g) => g.id === gid) || null;
  },
  createGroup(name, color) {
    const clean = String(name || '').trim();
    if (!clean) return null;
    const gs = this.loadGroups();
    const dup = gs.find((g) => g.name === clean);
    if (dup) return dup;
    const id = 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    const col = color || this.GROUP_COLORS[gs.length % this.GROUP_COLORS.length];
    const grp = { id, name: clean, color: col };
    gs.push(grp);
    this.saveGroups();
    return grp;
  },
  renameGroup(gid, newName) {
    const clean = String(newName || '').trim();
    const g = this.groupById(gid);
    if (!g || !clean) return false;
    g.name = clean;
    this.saveGroups();
    this.renderTabs();
    return true;
  },
  setGroupColor(gid, color) {
    const g = this.groupById(gid);
    if (!g || !color) return false;
    g.color = color;
    this.saveGroups();
    this.renderTabs();
    return true;
  },
  deleteGroup(gid) {
    const gs = this.loadGroups();
    const idx = gs.findIndex((g) => g.id === gid);
    if (idx < 0) return 0;
    gs.splice(idx, 1);
    let released = 0;
    this.sessions.forEach((s) => { if (s.groupId === gid) { s.groupId = ''; released++; } });
    if (this._groupPop && this._groupPop.gid === gid) this.closeGroupPop();
    this.saveGroups();
    this.renderTabs();
    return released;
  },
  moveTabToGroup(tid, gid) {
    const s = this.sessions.find((x) => x.id === tid);
    if (!s) return false;
    const target = this.validGroupId(gid);
    if ((s.groupId || '') === target) return false;
    s.groupId = target;
    this.renderTabs();
    return true;
  },
  reorderGroupTo(srcGid, targetIdx, before) {
    const members = this.sessions.filter((x) => x.groupId === srcGid);
    if (!members.length) return;
    const anchor = this.sessions[targetIdx];
    if (!anchor || anchor.groupId === srcGid) return;
    const rest = this.sessions.filter((x) => x.groupId !== srcGid);
    const pos = rest.indexOf(anchor);
    if (pos < 0) return;
    rest.splice(before ? pos : pos + 1, 0, ...members);
    this.sessions = rest;
    this.renderTabs();
  },
  tabMeta(s) {
    let dotState = s.dead ? 'dead' : (s.status === 'busy' ? 'busy' : 'idle');
    let dotTitle = s.dead ? '进程已退出' : (s.status === 'busy' ? 'agent 运行中' : '空闲');
    let sessAg = !s.dead ? (s.sessionAgent || '') : '';
    if (!s.dead && s.claudeSessionId && typeof sessUI !== 'undefined') {
      const info = sessUI.projects.flatMap((p) => p.sessions).find((x) => x.id === s.claudeSessionId);
      if (info && info.agent && !sessAg) sessAg = info.agent;
      const st = info && SESS_STATUS[info.status];
      if (st) { dotState = st.cls; dotTitle = st.label; }
    }
    const followed = follow.on && follow.sid === s.id;
    const hue = this.hueOf(s.cwd || s.startDir);
    const eye = followed ? `<span class="tab-eye" title="文件跟随盯着它">${ic('eye', 'currentColor', 11)}</span>` : '';
    const zap = s.agentTouch && Date.now() - s.agentTouch < 8000 ? '<span class="tab-zap" title="正被 agent 控制">⚡</span>' : '';
    const tabIc = sessAg ? `<img class="tab-agent-ic" src="${sessAgentMeta(sessAg).icon}" alt="">` : ic('term', `hsl(${hue} 62% 48%)`, 12);
    return { dotState, dotTitle, sessAg, followed, eye, zap, tabIc };
  },
  groupAggStatus(members) {
    const prio = { 'st-waiting': 6, 'st-running': 5, busy: 4, 'st-background': 3, 'st-done': 2, idle: 1, dead: 0 };
    const counts = new Map();
    let best = { dotState: 'idle', dotTitle: '空闲', p: -1 };
    members.forEach((m) => {
      const meta = this.tabMeta(m);
      const p = prio[meta.dotState] ?? 1;
      counts.set(meta.dotTitle, (counts.get(meta.dotTitle) || 0) + 1);
      if (p > best.p) best = { dotState: meta.dotState, dotTitle: meta.dotTitle, p };
    });
    const summary = [...counts.entries()].map(([k, v]) => `${k} ${v}`).join(' · ');
    return { dotState: best.dotState, dotTitle: summary || best.dotTitle };
  },
  ensureGroupPopEvents() {
    if (this._groupPopBound) return;
    this._groupPopBound = true;
    document.addEventListener('mousedown', (e) => {
      if (!this._groupPop) return;
      if (e.target.closest('#tab-group-pop') || e.target.closest('#context-menu') || e.target.closest('.input-overlay')) return;
      const gTab = e.target.closest('.term-group-tab');
      if (gTab && gTab.dataset.gid === this._groupPop.gid) return; // 让分组 Tab 的 onclick 自己 toggle
      this.closeGroupPop();
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this._groupPop && !$('#context-menu') && !document.querySelector('.input-overlay')) {
        e.preventDefault();
        e.stopPropagation();
        this.closeGroupPop();
      }
    }, true);
    window.addEventListener('blur', () => this.closeGroupPop());
  },
  closeGroupPop() {
    if (!this._groupPop) return;
    const gid = this._groupPop.gid;
    try { this._groupPop.el.remove(); } catch { /* */ }
    this._groupPop = null;
    const gTab = document.querySelector(`.term-group-tab[data-gid="${CSS.escape(gid)}"]`);
    if (gTab) gTab.classList.remove('pop-open');
  },
  toggleGroupPop(gid, anchorEl) {
    if (this._groupPop && this._groupPop.gid === gid) { this.closeGroupPop(); return; }
    this.openGroupPop(gid, anchorEl);
  },
  positionGroupPop(pop, anchorEl) {
    const r = anchorEl.getBoundingClientRect();
    const pw = pop.offsetWidth || 260;
    const ph = pop.offsetHeight || 200;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - pw - 8));
    let top = r.bottom + 4;
    if (top + ph > window.innerHeight - 8 && r.top - ph - 4 >= 8) top = r.top - ph - 4;
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
  },
  openGroupPop(gid, anchorEl) {
    this.ensureGroupPopEvents();
    this.closeGroupPop();
    closeContextMenu();
    const grp = this.groupById(gid);
    const members = this.sessions.filter((x) => x.groupId === gid);
    if (!grp || !members.length) return;
    const pop = document.createElement('div');
    pop.id = 'tab-group-pop';
    pop.className = 'tab-group-pop';
    pop.style.setProperty('--grp-c', grp.color);
    document.body.appendChild(pop);
    this._groupPop = { gid, el: pop, anchor: anchorEl };
    if (anchorEl) anchorEl.classList.add('pop-open');
    this.fillGroupPop(pop, grp, members);
    if (anchorEl && anchorEl.isConnected) this.positionGroupPop(pop, anchorEl);
  },
  refreshGroupPop() {
    if (!this._groupPop) return;
    const { gid, el } = this._groupPop;
    const grp = this.groupById(gid);
    const members = this.sessions.filter((x) => x.groupId === gid);
    if (!grp || !members.length || !el.isConnected) { this.closeGroupPop(); return; }
    el.style.setProperty('--grp-c', grp.color);
    this.fillGroupPop(el, grp, members);
    const gTab = document.querySelector(`.term-group-tab[data-gid="${CSS.escape(gid)}"]`);
    if (gTab) {
      gTab.classList.add('pop-open');
      this._groupPop.anchor = gTab;
      this.positionGroupPop(el, gTab);
    }
  },
  fillGroupPop(pop, grp, members) {
    pop.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'tgp-head';
    head.innerHTML = `<span class="tgp-dot" style="background:${escapeHtml(grp.color)}"></span><span class="tgp-name">${escapeHtml(grp.name)}</span><span class="tgp-cnt">${members.length}</span>`;
    const acts = document.createElement('div');
    acts.className = 'tgp-acts';
    const addBtn = document.createElement('button');
    addBtn.className = 'tgp-btn';
    addBtn.textContent = '＋';
    addBtn.title = '在此分组新建终端';
    addBtn.onclick = (e) => { e.stopPropagation(); this.closeGroupPop(); this.newTab(undefined, undefined, grp.id); };
    const renBtn = document.createElement('button');
    renBtn.className = 'tgp-btn';
    renBtn.textContent = '✎';
    renBtn.title = '重命名分组';
    renBtn.onclick = async (e) => {
      e.stopPropagation();
      const nm = await inputDialog('重命名分组', grp.name, '输入新的分组名称');
      if (nm) this.renameGroup(grp.id, nm);
    };
    const moreBtn = document.createElement('button');
    moreBtn.className = 'tgp-btn';
    moreBtn.textContent = '⋯';
    moreBtn.title = '更多分组操作（换色 / 解散）';
    moreBtn.onclick = (e) => { e.stopPropagation(); this.openGroupMenu(e, grp); };
    acts.append(addBtn, renBtn, moreBtn);
    head.appendChild(acts);
    pop.appendChild(head);

    const list = document.createElement('div');
    list.className = 'tgp-list';
    members.forEach((m) => {
      const meta = this.tabMeta(m);
      const row = document.createElement('div');
      row.className = 'tgp-item' + (m.id === this.active ? ' active' : '') + (m.unread ? ' unread' : '');
      row.title = (m.title || '') + (m.cwd ? `
${m.cwd}` : '');
      row.innerHTML = `<span class="tab-dot ${meta.dotState}" title="${escapeHtml(meta.dotTitle)}"></span>${meta.eye}${meta.zap}${meta.tabIc}<span class="tgp-title">${escapeHtml(m.title)}</span>`;
      const rowActs = document.createElement('span');
      rowActs.className = 'tgp-row-acts';
      const outBtn = document.createElement('button');
      outBtn.className = 'tgp-row-btn';
      outBtn.textContent = '↗';
      outBtn.title = '移回默认（取消分组）';
      outBtn.onclick = (e) => { e.stopPropagation(); this.moveTabToGroup(m.id, ''); };
      const closeBtn = document.createElement('button');
      closeBtn.className = 'tgp-row-btn danger';
      closeBtn.textContent = '✕';
      closeBtn.title = '关闭此终端';
      closeBtn.onclick = (e) => { e.stopPropagation(); this.closeTab(m.id); };
      rowActs.append(outBtn, closeBtn);
      row.appendChild(rowActs);
      row.onclick = () => { this.activate(m.id); this.closeGroupPop(); };
      row.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); this.openTabMenu(e, m); };
      list.appendChild(row);
    });
    pop.appendChild(list);
  },
  openTabMenu(ev, sess) {
    ev.preventDefault();
    ev.stopPropagation();
    closeContextMenu();
    const menu = document.createElement('div');
    menu.id = 'context-menu';
    menu.className = 'context-menu tab-ctx-menu';

    // 1. 「移动到组 ▸」+ hover 展开二级子菜单
    const moveRow = document.createElement('div');
    moveRow.className = 'ctx-item ctx-sub-trigger';
    moveRow.innerHTML = '<span>移动到组</span><span class="ctx-arrow">▸</span>';
    let sub = null, hideTimer = null;
    const closeSub = () => { if (sub) { sub.remove(); sub = null; } moveRow.classList.remove('sub-open'); };
    const cancelHide = () => { if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; } };
    const scheduleHide = () => { cancelHide(); hideTimer = setTimeout(closeSub, 180); };
    const renderSub = () => {
      cancelHide();
      if (sub) sub.remove();
      sub = document.createElement('div');
      sub.className = 'context-menu ctx-submenu';
      sub.addEventListener('mouseenter', cancelHide);
      sub.addEventListener('mouseleave', scheduleHide);

      // 默认（不可删除）
      const defRow = document.createElement('div');
      defRow.className = 'ctx-item ctx-grp-item' + (!sess.groupId ? ' is-cur' : '');
      defRow.innerHTML = `<span class="ctx-chk">${!sess.groupId ? '✓' : ''}</span><span class="ctx-grp-name">默认</span>`;
      defRow.title = '移回默认列表（平铺展示，不可删除）';
      defRow.onclick = (e) => { e.stopPropagation(); closeContextMenu(); this.moveTabToGroup(sess.id, ''); };
      sub.appendChild(defRow);

      const gs = this.loadGroups();
      if (gs.length) {
        const sep = document.createElement('div'); sep.className = 'ctx-sep'; sub.appendChild(sep);
        gs.forEach((g) => {
          const cnt = this.sessions.filter((x) => x.groupId === g.id).length;
          const isCur = sess.groupId === g.id;
          const row = document.createElement('div');
          row.className = 'ctx-item ctx-grp-item' + (isCur ? ' is-cur' : '');
          row.innerHTML = `<span class="ctx-chk">${isCur ? '✓' : ''}</span><span class="ctx-grp-dot" style="background:${escapeHtml(g.color)}"></span><span class="ctx-grp-name">${escapeHtml(g.name)}</span><span class="ctx-grp-cnt">${cnt}</span>`;
          const del = document.createElement('button');
          del.className = 'ctx-grp-del';
          del.textContent = '×';
          del.title = `删除分组「${g.name}」（不关闭终端）`;
          del.onclick = async (e) => {
            e.stopPropagation();
            if (cnt > 0) {
              closeContextMenu();
              const ok = await confirmDialog(`删除分组「${g.name}」？组内 ${cnt} 个终端不会关闭，将移回默认列表。`);
              if (!ok) return;
              const n = this.deleteGroup(g.id);
              toast(`已删除分组「${g.name}」，${n} 个终端已移回默认`);
            } else {
              this.deleteGroup(g.id);
              renderSub(); // 空组直接删并原地刷新二级菜单
            }
          };
          row.appendChild(del);
          row.onclick = (e) => { e.stopPropagation(); closeContextMenu(); this.moveTabToGroup(sess.id, g.id); };
          sub.appendChild(row);
        });
      }

      const sep2 = document.createElement('div'); sep2.className = 'ctx-sep'; sub.appendChild(sep2);
      const addRow = document.createElement('div');
      addRow.className = 'ctx-item ctx-grp-add';
      addRow.innerHTML = '<span class="ctx-chk">＋</span><span>新建分组…</span>';
      addRow.onclick = async (e) => {
        e.stopPropagation();
        closeContextMenu();
        const nm = await inputDialog('新建分组', '', '输入分组名（如 BAA / 调研 / 日常）');
        if (!nm) return;
        const g = this.createGroup(nm);
        if (g) this.moveTabToGroup(sess.id, g.id);
      };
      sub.appendChild(addRow);

      menu.appendChild(sub); // 挂在 #context-menu 下，外部点击 / Esc 自动一并清理
      moveRow.classList.add('sub-open');
      // .context-menu 启用了 backdrop-filter（会创建新 containing block），用相对 menu 的坐标避免双倍偏移
      const pr = menu.getBoundingClientRect();
      const mr = moveRow.getBoundingClientRect();
      const sw = sub.offsetWidth || 190;
      const sh = sub.offsetHeight || 160;
      let vLeft = pr.right + 2;
      if (vLeft + sw > window.innerWidth - 8) vLeft = Math.max(8, pr.left - sw - 2);
      let vTop = mr.top - 5;
      if (vTop + sh > window.innerHeight - 8) vTop = Math.max(8, window.innerHeight - sh - 8);
      sub.style.left = (vLeft - pr.left) + 'px';
      sub.style.top = (vTop - pr.top) + 'px';
    };
    moveRow.addEventListener('mouseenter', renderSub);
    moveRow.addEventListener('mouseleave', scheduleHide);
    moveRow.onclick = (e) => { e.stopPropagation(); renderSub(); };
    menu.appendChild(moveRow);

    if (sess.groupId) {
      const outRow = document.createElement('div');
      outRow.className = 'ctx-item';
      outRow.textContent = '移出当前分组';
      outRow.onclick = () => { closeContextMenu(); this.moveTabToGroup(sess.id, ''); };
      menu.appendChild(outRow);
    }

    const sep = document.createElement('div'); sep.className = 'ctx-sep'; menu.appendChild(sep);
    const closeRow = document.createElement('div');
    closeRow.className = 'ctx-item danger';
    closeRow.textContent = '关闭终端';
    closeRow.onclick = () => { closeContextMenu(); this.closeTab(sess.id); };
    menu.appendChild(closeRow);

    document.body.appendChild(menu);
    const mw = menu.offsetWidth, mh = menu.offsetHeight;
    menu.style.left = Math.min(ev.clientX, window.innerWidth - mw - 8) + 'px';
    menu.style.top = Math.min(ev.clientY, window.innerHeight - mh - 8) + 'px';
  },
  openGroupMenu(ev, grp) {
    ev.preventDefault();
    ev.stopPropagation();
    closeContextMenu();
    const menu = document.createElement('div');
    menu.id = 'context-menu';
    menu.className = 'context-menu tab-ctx-menu';

    const addItem = (label, fn, danger = false) => {
      const b = document.createElement('div');
      b.className = 'ctx-item' + (danger ? ' danger' : '');
      b.textContent = label;
      b.onclick = () => { closeContextMenu(); fn(); };
      menu.appendChild(b);
    };
    addItem('在此组新建终端', () => { this.closeGroupPop(); this.newTab(undefined, undefined, grp.id); });
    addItem('重命名分组…', async () => {
      const nm = await inputDialog('重命名分组', grp.name, '输入新的分组名称');
      if (nm) this.renameGroup(grp.id, nm);
    });

    const swRow = document.createElement('div');
    swRow.className = 'ctx-colors';
    this.GROUP_COLORS.forEach((c) => {
      const dot = document.createElement('button');
      dot.className = 'ctx-color-dot' + (grp.color === c ? ' active' : '');
      dot.style.background = c;
      dot.title = '切换分组颜色';
      dot.onclick = (e) => { e.stopPropagation(); closeContextMenu(); this.setGroupColor(grp.id, c); };
      swRow.appendChild(dot);
    });
    menu.appendChild(swRow);

    const sep = document.createElement('div'); sep.className = 'ctx-sep'; menu.appendChild(sep);
    addItem('解散分组（终端移回默认）', async () => {
      const cnt = this.sessions.filter((x) => x.groupId === grp.id).length;
      if (cnt > 0) {
        const ok = await confirmDialog(`解散分组「${grp.name}」？组内 ${cnt} 个终端不会关闭，将移回默认列表。`);
        if (!ok) return;
      }
      const n = this.deleteGroup(grp.id);
      toast(`已解散分组「${grp.name}」${n ? `，${n} 个终端已移回默认` : ''}`);
    }, true);

    document.body.appendChild(menu);
    const mw = menu.offsetWidth, mh = menu.offsetHeight;
    menu.style.left = Math.min(ev.clientX, window.innerWidth - mw - 8) + 'px';
    menu.style.top = Math.min(ev.clientY, window.innerHeight - mh - 8) + 'px';
  },
  renderTabs() {
    this.loadGroups();
    // 归一化孤儿 groupId（防止历史残留）
    this.sessions.forEach((s) => { if (s.groupId && !this.validGroupId(s.groupId)) s.groupId = ''; });
    this.persistTabs(); // 标签的增删/切换/换目录都路过这里，顺手落快照供下次启动还原
    const bar = $('#term-tabs');
    bar.innerHTML = '';
    const renderedGroups = new Set();
    const clearDragMarks = () => bar.querySelectorAll('.tab-drop-side, .tab-drop-into').forEach((x) => x.classList.remove('tab-drop-side', 'left', 'right', 'tab-drop-into'));

    this.sessions.forEach((s) => {
      const meta = this.tabMeta(s);
      this.applyAgentStyle(s, meta.sessAg);

      // ==== 分组 Tab：同组 N 个 tab 收拢为 1 个专属样式的分组 Tab ====
      if (s.groupId) {
        if (renderedGroups.has(s.groupId)) return;
        renderedGroups.add(s.groupId);
        const grp = this.groupById(s.groupId);
        if (!grp) return;
        const members = this.sessions.filter((x) => x.groupId === grp.id);
        const activeMem = members.find((x) => x.id === this.active) || null;
        const agg = this.groupAggStatus(members);
        const anyUnread = members.some((x) => x.unread && x.id !== this.active);
        const isPopOpen = !!(this._groupPop && this._groupPop.gid === grp.id);

        const gEl = document.createElement('div');
        gEl.className = 'term-tab term-group-tab' + (activeMem ? ' active' : '') + (anyUnread ? ' unread' : '') + (isPopOpen ? ' pop-open' : '');
        gEl.style.setProperty('--grp-c', grp.color);
        gEl.dataset.gid = grp.id;
        gEl.title = `分组「${grp.name}」（${members.length} 个终端 · ${agg.dotTitle}）
单击展开切换 · 右键管理 · 可拖入标签`;
        const stackIc = `<svg class="tab-grp-ic" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 12 12 17 22 12"/><polyline points="2 17 12 22 22 17"/></svg>`;
        const activeSub = activeMem ? `<span class="tab-grp-sep">·</span><span class="tab-grp-cur">${escapeHtml(activeMem.title)}</span>` : '';
        gEl.innerHTML = `<span class="tab-dot ${agg.dotState}" title="${escapeHtml(agg.dotTitle)}"></span>${stackIc}<span class="tab-grp-name">${escapeHtml(grp.name)}</span>${activeSub}<span class="tab-grp-cnt">${members.length}</span><span class="tab-grp-caret">▾</span>`;
        gEl.onclick = (e) => { e.stopPropagation(); this.toggleGroupPop(grp.id, gEl); };
        gEl.oncontextmenu = (e) => this.openGroupMenu(e, grp);

        // 拖拽支持：拖普通 tab 到分组 Tab 上 = 移入该组；拖分组 Tab 到其他位置 = 整组排序
        gEl.draggable = true;
        gEl.addEventListener('dragstart', (e) => {
          this.closeGroupPop();
          e.dataTransfer.setData('application/x-fanbox-tab-group', grp.id);
          e.dataTransfer.effectAllowed = 'move';
          gEl.classList.add('tab-dragging');
        });
        gEl.addEventListener('dragend', () => { gEl.classList.remove('tab-dragging'); clearDragMarks(); });
        gEl.addEventListener('dragover', (e) => {
          const types = [...e.dataTransfer.types];
          const isTab = types.includes('application/x-fanbox-tab');
          const isGrp = types.includes('application/x-fanbox-tab-group');
          if (!isTab && !isGrp) return;
          e.preventDefault(); e.stopPropagation();
          e.dataTransfer.dropEffect = 'move';
          if (isTab) {
            gEl.classList.remove('tab-drop-side', 'left', 'right');
            gEl.classList.add('tab-drop-into');
          } else {
            gEl.classList.remove('tab-drop-into');
            const before = e.offsetX < gEl.offsetWidth / 2;
            gEl.classList.add('tab-drop-side'); gEl.classList.toggle('left', before); gEl.classList.toggle('right', !before);
          }
        });
        gEl.addEventListener('dragleave', () => gEl.classList.remove('tab-drop-side', 'left', 'right', 'tab-drop-into'));
        gEl.addEventListener('drop', (e) => {
          const srcTab = e.dataTransfer.getData('application/x-fanbox-tab');
          const srcGrp = e.dataTransfer.getData('application/x-fanbox-tab-group');
          clearDragMarks();
          if (srcTab) {
            e.preventDefault(); e.stopPropagation();
            this.moveTabToGroup(srcTab, grp.id);
            return;
          }
          if (srcGrp && srcGrp !== grp.id) {
            e.preventDefault(); e.stopPropagation();
            const before = e.offsetX < gEl.offsetWidth / 2;
            const targetIdx = before
              ? this.sessions.findIndex((x) => x.groupId === grp.id)
              : this.sessions.map((x, idx) => (x.groupId === grp.id ? idx : -1)).filter((x) => x >= 0).pop();
            if (targetIdx >= 0) this.reorderGroupTo(srcGrp, targetIdx, before);
          }
        });
        bar.appendChild(gEl);
        return;
      }

      // ==== 普通 Tab（默认组平铺展示）====
      const t = document.createElement('div');
      t.className = 'term-tab' + (s.id === this.active ? ' active' : '') + (s.unread ? ' unread' : '') + (meta.followed ? ' following' : '');
      t.title = meta.followed ? '文件跟随正盯着这个终端 · 双击跳到它所在目录 · 右键分组' : '双击：文件区跳到该终端所在目录 · 右键：移动到组';
      t.innerHTML = `<span class="tab-dot ${meta.dotState}" title="${escapeHtml(meta.dotTitle)}"></span>${meta.eye}${meta.zap}${meta.tabIc}<span>${escapeHtml(s.title)}</span><span class="tab-x" title="关闭">✕</span>`;
      t.onclick = (e) => { this.closeGroupPop(); if (e.target.classList.contains('tab-x')) { this.closeTab(s.id); return; } this.activate(s.id); };
      t.ondblclick = (e) => { if (e.target.classList.contains('tab-x')) return; this.locateCwd(); };
      t.oncontextmenu = (e) => this.openTabMenu(e, s);
      // ==== 二开: tab 拖拽排序（HTML5 drag，只重排 sessions 数组，PTY/xterm 实例不动）====
      t.draggable = true;
      t.dataset.tid = s.id;
      t.addEventListener('dragstart', (e) => {
        this.closeGroupPop();
        e.dataTransfer.setData('application/x-fanbox-tab', s.id);
        e.dataTransfer.effectAllowed = 'move';
        t.classList.add('tab-dragging');
      });
      t.addEventListener('dragend', () => { t.classList.remove('tab-dragging'); clearDragMarks(); });
      t.addEventListener('dragover', (e) => {
        const types = [...e.dataTransfer.types];
        if (!types.includes('application/x-fanbox-tab') && !types.includes('application/x-fanbox-tab-group')) return;
        e.preventDefault(); e.stopPropagation(); // 别让终端面板的「插入路径」高亮抢戏
        e.dataTransfer.dropEffect = 'move';
        const before = e.offsetX < t.offsetWidth / 2;
        t.classList.add('tab-drop-side'); t.classList.toggle('left', before); t.classList.toggle('right', !before);
      });
      t.addEventListener('dragleave', () => t.classList.remove('tab-drop-side', 'left', 'right'));
      t.addEventListener('drop', (e) => {
        const srcId = e.dataTransfer.getData('application/x-fanbox-tab');
        const srcGrp = e.dataTransfer.getData('application/x-fanbox-tab-group');
        clearDragMarks();
        if (srcGrp) {
          e.preventDefault(); e.stopPropagation();
          const to = this.sessions.findIndex((x) => x.id === s.id);
          if (to >= 0) this.reorderGroupTo(srcGrp, to, e.offsetX < t.offsetWidth / 2);
          return;
        }
        if (!srcId || srcId === s.id) return;
        e.preventDefault(); e.stopPropagation();
        const from = this.sessions.findIndex((x) => x.id === srcId);
        let to = this.sessions.findIndex((x) => x.id === s.id);
        if (from === -1 || to === -1) return;
        const before = e.offsetX < t.offsetWidth / 2;
        const [moved] = this.sessions.splice(from, 1);
        to = this.sessions.findIndex((x) => x.id === s.id); // splice 后重新定位
        this.sessions.splice(before ? to : to + 1, 0, moved);
        this.renderTabs();
      });
      bar.appendChild(t);
    });
    // 若分组浮层正开着，原地同步成员状态与高亮（不闪关；组空则自动关）
    if (this._groupPop) this.refreshGroupPop();
    // ==== 二开: cockpit ==== tab 的开/关/换目录都路过这里，顺手翻新侧栏 session 高亮
    try { refreshSessionOpenState(); } catch { /* init 早期侧栏还没渲染 */ }
  },
  // 换主题后 WebGL 图集里缓存的还是旧配色字形，且 CJK 宽字符偶发图集损坏（#37/#45）：清一次图集强制重栅格化。
  // try/catch 兜住 GPU 故障，别让单个 session 的渲染异常连累其它 session 或拖垮渲染进程（#35）。
  // ==== 二开: agy / devin 专版舒适阅读排版（行高 1.42 + 垫图柔暗）；codex 保持 1.2 行高仅挂 .is-codex 底条优化，Claude Code 零触碰 ====
  // 踩坑根因：① xterm WebGL 的 _handleOptionsChanged 在动态改 lineHeight 时漏调了 GlyphRenderer.setDimensions，
  // 只调 clearTextureAtlas 会拿旧 24px 顶点框切新 28px 图集导致整屏花屏乱码；② 若退回 DOM 渲染器，xterm 会给汉字强塞
  // letter-spacing:3.6px/标点 12.3px 导致打字松散怪异，且流式弯引号累加超宽会裁掉行尾汉字。
  // 正解：继续走 WebGL 绝对网格逐格绘制，但在切换 lineHeight 时完整 dispose 并重装该标签的 WebglAddon，从零对齐全部尺寸。
  applyAgentStyle(s, agentHint) {
    if (!s || !s.xterm || !s.host) return;
    const ag = agentHint || s.sessionAgent;
    const isComfort = !s.dead && (ag === 'agy' || ag === 'devin');
    const wasCodex = s.host.classList.contains('is-codex');
    const isCodex = !s.dead && ag === 'codex';
    s.host.classList.toggle('is-devin', !s.dead && ag === 'devin');
    s.host.classList.toggle('is-codex', isCodex);
    if (wasCodex !== isCodex) { try { s.xterm.refresh(0, s.xterm.rows - 1); } catch {} }
    if (!!s._agyStyled === isComfort) return; // 幂等：Claude Code / Codex / 裸 shell 首行即退，完全不碰 xterm 配置与图集
    s._agyStyled = isComfort;
    s.host.classList.toggle('is-agy', isComfort);
    try {
      s.xterm.options.lineHeight = isComfort ? 1.42 : 1.2;
      if (s.webgl || s._webglNeedsRecover) {
        this.disposeWebgl(s.webgl);
        s.webgl = null;
        this.mountWebgl(s);
      }
    } catch { /* */ }
    if (s.fit && s.host.classList.contains('show')) {
      try { s.fit.fit(); } catch { /* */ }
    }
  },
  retheme() { const th = this.effTheme(); this.sessions.forEach((s) => { try { s.xterm.options.theme = th; s.webgl?.clearTextureAtlas?.(); } catch { /* */ } }); },
};
// ==== 二开: input-box-editor —— 暴露给 electron/main.js 原生编辑菜单的路由入口 ====
window.__fbMenuEdit = (action) => term.dispatchMenuEdit(action);
// ==== /二开: input-box-editor ====

// ==== 二开: term-search —— 单 Tab / 跨全部已开 Tab 终端全文检索与点击精准跳转 ====
// 设计要点：
// 1. 悬浮面板挂在 #terminal-panel 右上角，零改动 index.html、零布局重排、零 SIGWINCH；
// 2. 扫描期按 Tab 缓存已合并软折行的逻辑行快照（由 _outSeq/bufLen/baseY/cols/type 五元组校验零脏读），
//    并以 10ms 时间片分帧扫描（当前 Tab 优先出结果），20,000 行长会话连续打字续搜 < 5ms，关闭即释内存；
// 3. 跳转时按 CJK 宽字符逐 cell 精确映射列范围（跨软折行同样准确），叠加整行柔光 + 命中词高对比 Decoration
//    与静默选区（_suppressAutoCopy 防污染剪贴板），且切 Tab 预览时不抢走输入框焦点。
const termSearch = {
  _el: null,
  _open: false,
  _scope: 'current', // 'current' | 'all'
  _caseSensitive: false,
  _listExpanded: false, // 'current' 模式下是否展开命中明细列表（'all' 模式默认展开）
  _query: '',
  _composing: false,
  _debounceT: null,
  _seq: 0,
  _scanning: false,
  _cache: new Map(), // tabId -> { sig, lines: [{ text, lower, segs: [{ row, start, len }] }] }
  _groups: [], // [{ tabId, title, isCurrent, groupName, groupColor, meta, hits, truncated, collapsed, limit }]
  _flatHits: [], // 扁平化命中序列，供 ↑/↓/Enter/⌘G 顺序翻跳
  _activeIdx: -1,
  _decos: [], // [{ marker, deco }]
  _keepFocus: false,
  _PER_TAB_MAX: 500,
  _RENDER_CHUNK: 40,

  init() {
    this.mountButton();
  },

  isOpen() {
    return !!(this._open && this._el && !this._el.classList.contains('hidden'));
  },

  mountButton() {
    if ($('#term-search-btn')) return;
    const actions = $('.term-actions');
    if (!actions) return;
    const btn = document.createElement('button');
    btn.id = 'term-search-btn';
    btn.className = 'term-search-trigger';
    btn.title = '检索终端对话（⌘F 当前 Tab · ⌘⇧F 全部 Tab）';
    btn.innerHTML = ic('search', 'currentColor', 13);
    btn.onclick = (e) => {
      e.stopPropagation();
      if (this.isOpen() && this._scope === 'all') this.close(true);
      else this.open('all');
    };
    actions.insertBefore(btn, actions.firstChild);
  },

  ensureDom() {
    if (this._el && document.body.contains(this._el)) return this._el;
    const host = $('#terminal-panel');
    if (!host) return null;
    const el = document.createElement('div');
    el.id = 'term-search';
    el.className = 'term-search hidden';
    el.innerHTML = `
      <div class="ts-bar">
        <span class="ts-ic">${ic('search', 'currentColor', 13)}</span>
        <input id="ts-input" class="ts-input" type="text" placeholder="搜当前 Tab…" autocomplete="off" spellcheck="false" />
        <div class="ts-scope" role="tablist" title="切换检索范围（Tab 键）">
          <button type="button" class="ts-scope-btn" data-scope="current">当前</button>
          <button type="button" class="ts-scope-btn" data-scope="all">全部</button>
        </div>
        <button type="button" class="ts-opt" id="ts-case" title="区分大小写">Aa</button>
        <button type="button" class="ts-count" id="ts-count" title="点击展开/收起命中列表"></button>
        <div class="ts-nav">
          <button type="button" class="ts-btn" id="ts-prev" title="上一处（⇧↵ / ⌘⇧G）">↑</button>
          <button type="button" class="ts-btn" id="ts-next" title="下一处（↵ / ⌘G）">↓</button>
          <button type="button" class="ts-btn ts-close" id="ts-close" title="关闭（Esc）">✕</button>
        </div>
      </div>
      <div class="ts-meta hidden" id="ts-meta"></div>
      <div class="ts-list hidden" id="ts-list"></div>
    `;
    host.appendChild(el);
    this._el = el;

    const inp = el.querySelector('#ts-input');
    inp.addEventListener('compositionstart', () => { this._composing = true; });
    inp.addEventListener('compositionend', () => {
      this._composing = false;
      this.scheduleSearch(0);
    });
    inp.addEventListener('input', () => {
      if (this._composing) return;
      this.scheduleSearch(60);
    });
    inp.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation();
        this.close(true);
      } else if (e.key === 'Tab') {
        e.preventDefault(); e.stopPropagation();
        this.setScope(this._scope === 'current' ? 'all' : 'current');
      } else if (e.key === 'Enter') {
        e.preventDefault(); e.stopPropagation();
        if (!this._flatHits.length && inp.value.trim()) this.runSearch(true);
        else if (this._activeIdx >= 0 && this._flatHits[this._activeIdx] && this._flatHits[this._activeIdx].tabId !== term.active) {
          // 跨 Tab 尚未切过去的首条：Enter 直接跳到当前高亮项，再按 Enter 才跳下一条
          this.jumpTo(this._activeIdx, { keepFocus: true });
        } else {
          this.step(e.shiftKey ? -1 : 1, true);
        }
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (this._flatHits.length) {
          e.preventDefault(); e.stopPropagation();
          this.step(e.key === 'ArrowDown' ? 1 : -1, true);
        }
      }
    });

    el.querySelectorAll('.ts-scope-btn').forEach((b) => {
      b.onclick = () => this.setScope(b.dataset.scope);
    });
    el.querySelector('#ts-case').onclick = () => {
      this._caseSensitive = !this._caseSensitive;
      el.querySelector('#ts-case').classList.toggle('on', this._caseSensitive);
      this.runSearch(true);
      inp.focus();
    };
    el.querySelector('#ts-count').onclick = () => {
      if (this._scope === 'current') {
        this._listExpanded = !this._listExpanded;
        this.renderMeta();
        this.renderList();
      }
      inp.focus();
    };
    el.querySelector('#ts-prev').onclick = () => this.step(-1, true);
    el.querySelector('#ts-next').onclick = () => this.step(1, true);
    el.querySelector('#ts-close').onclick = () => this.close(true);

    // 结果列表事件委托：点分组头折叠 / 点命中项跳转 / 点展开更多
    el.querySelector('#ts-list').addEventListener('click', (e) => {
      const moreBtn = e.target.closest('.ts-more-btn');
      if (moreBtn) {
        const g = this._groups.find((x) => x.tabId === moreBtn.dataset.tid);
        if (g) { g.limit += 80; this.renderList(); }
        return;
      }
      const head = e.target.closest('.ts-grp-head');
      if (head) {
        const g = this._groups.find((x) => x.tabId === head.dataset.tid);
        if (g) { g.collapsed = !g.collapsed; this.renderList(); }
        return;
      }
      const row = e.target.closest('.ts-hit');
      if (row) {
        const idx = Number(row.dataset.idx);
        if (Number.isInteger(idx) && idx >= 0 && idx < this._flatHits.length) {
          this.jumpTo(idx, { keepFocus: false, fromClick: true });
        }
      }
    });
    return el;
  },

  open(scope) {
    if (!term.available() || !term.sessions.length) return;
    if ($('#terminal-panel').classList.contains('hidden')) term.open();
    const el = this.ensureDom();
    if (!el) return;
    const wasOpen = this.isOpen();
    this._open = true;
    if (scope === 'all' || scope === 'current') this._scope = scope;
    el.classList.remove('hidden');
    const trigger = $('#term-search-btn');
    if (trigger) trigger.classList.add('active');

    // 从终端按 ⌘F/⌘⇧F 时，若用户划选了单行短文本，顺手预填进搜索框
    const inp = el.querySelector('#ts-input');
    if (!wasOpen) {
      const cur = term.sessions.find((s) => s.id === term.active);
      const sel = cur && cur.xterm && cur.xterm.hasSelection() ? cur.xterm.getSelection().trim() : '';
      if (sel && sel.length <= 80 && !/[\r\n]/.test(sel)) {
        inp.value = sel;
      }
    }
    this.syncHeaderUi();
    inp.focus();
    inp.select();
    if (inp.value.trim()) this.runSearch(true);
    else {
      this._groups = [];
      this._flatHits = [];
      this._activeIdx = -1;
      this.clearDecorations();
      this.renderMeta();
      this.renderList();
    }
  },

  close(focusTerm) {
    this._seq++;
    this._scanning = false;
    if (this._debounceT) { clearTimeout(this._debounceT); this._debounceT = null; }
    this._open = false;
    this._keepFocus = false;
    this.clearDecorations();
    this._cache.clear(); // 关闭即释放快照内存，零常驻开销
    if (this._el) this._el.classList.add('hidden');
    const trigger = $('#term-search-btn');
    if (trigger) trigger.classList.remove('active');
    if (focusTerm) {
      const cur = term.sessions.find((s) => s.id === term.active);
      if (cur && cur.xterm) setTimeout(() => cur.xterm.focus(), 0);
    }
  },

  setScope(scope) {
    if (scope !== 'current' && scope !== 'all') return;
    if (this._scope === scope && this.isOpen()) return;
    this._scope = scope;
    this.syncHeaderUi();
    const inp = this._el && this._el.querySelector('#ts-input');
    if (inp) inp.focus();
    this.runSearch(true);
  },

  syncHeaderUi() {
    if (!this._el) return;
    const n = term.sessions.length;
    this._el.classList.toggle('is-all', this._scope === 'all');
    const inp = this._el.querySelector('#ts-input');
    inp.placeholder = this._scope === 'all' ? `搜全部 ${n} 个 Tab…` : '搜当前 Tab…';
    this._el.querySelectorAll('.ts-scope-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.scope === this._scope);
      if (b.dataset.scope === 'all') b.textContent = `全部(${n})`;
    });
    this._el.querySelector('#ts-case').classList.toggle('on', this._caseSensitive);
  },

  onTabClosed(tabId) {
    this._cache.delete(tabId);
    if (!this.isOpen()) return;
    if (!term.sessions.length) { this.close(false); return; }
    this.syncHeaderUi();
    this.runSearch(false);
  },

  scheduleSearch(delay = 60) {
    if (this._debounceT) clearTimeout(this._debounceT);
    this._debounceT = setTimeout(() => {
      this._debounceT = null;
      this.runSearch(true);
    }, delay);
  },

  // 构造单 Tab 的逻辑行快照（按需时间片分帧提取，缓存键由 5 项运行时特征校验，零脏读）
  sigOf(s) {
    const b = s && s.xterm && s.xterm.buffer && s.xterm.buffer.active;
    if (!b) return '';
    return `${s._outSeq || 0}:${b.length}:${b.baseY}:${s.xterm.cols}:${b.type}`;
  },

  async getLogicalLines(s, mySeq) {
    const buf = s && s.xterm && s.xterm.buffer && s.xterm.buffer.active;
    if (!buf) return [];
    const sig = this.sigOf(s);
    const cached = this._cache.get(s.id);
    if (cached && cached.sig === sig) return cached.lines;

    const lines = [];
    const total = buf.length;
    let cur = null;
    const flush = () => {
      if (cur && cur.text.trim()) {
        cur.lower = cur.text.toLowerCase();
        lines.push(cur);
      }
      cur = null;
    };

    const BUDGET_MS = 10;
    let tSlice = performance.now();
    for (let y = 0; y < total; y++) {
      if ((y & 255) === 0 && y > 0 && performance.now() - tSlice >= BUDGET_MS) {
        await new Promise((r) => requestAnimationFrame(r));
        if (mySeq !== this._seq || !this._open) return null;
        tSlice = performance.now();
      }
      const ln = buf.getLine(y);
      if (!ln) continue;
      const str = ln.translateToString(true);
      if (ln.isWrapped && cur) {
        const start = cur.text.length;
        cur.text += str;
        cur.segs.push({ row: y, start, len: str.length });
      } else {
        flush();
        cur = { text: str, lower: '', segs: [{ row: y, start: 0, len: str.length }] };
      }
    }
    flush();

    if (mySeq !== this._seq || !this._open) return null;
    // 校验提取期间是否被新输出改写；未改写才落缓存
    if (this.sigOf(s) === sig) this._cache.set(s.id, { sig, lines });
    return lines;
  },

  matchLines(tabId, lines, query, caseSensitive, maxHits) {
    const needle = caseSensitive ? query : query.toLowerCase();
    const nLen = needle.length;
    const hits = [];
    let truncated = false;
    if (!nLen) return { hits, truncated };

    for (let i = 0; i < lines.length; i++) {
      const item = lines[i];
      const hay = caseSensitive ? item.text : item.lower;
      let pos = 0;
      while ((pos = hay.indexOf(needle, pos)) !== -1) {
        if (hits.length >= maxHits) { truncated = true; return { hits, truncated }; }
        // 找到该匹配起始字符所属的物理行
        let segIdx = 0;
        for (let k = 0; k < item.segs.length; k++) {
          const sg = item.segs[k];
          if (pos < sg.start + sg.len || k === item.segs.length - 1) { segIdx = k; break; }
        }
        const physRow = item.segs[segIdx].row;
        hits.push({
          tabId,
          physRow,
          start: pos,
          end: pos + nLen,
          text: item.text,
          segs: item.segs,
        });
        pos += nLen;
      }
    }
    return { hits, truncated };
  },

  async runSearch(autoJump) {
    const mySeq = ++this._seq;
    const inp = this._el && this._el.querySelector('#ts-input');
    const q = inp ? inp.value : '';
    this._query = q;
    if (!q.trim()) {
      this._scanning = false;
      this._groups = [];
      this._flatHits = [];
      this._activeIdx = -1;
      this.clearDecorations();
      this.renderMeta();
      this.renderList();
      return;
    }

    // 目标 Tab 列表：当前激活 Tab 排第一，立即出结果，其余按 Tab 栏顺序依次扫
    const curSess = term.sessions.find((s) => s.id === term.active);
    const targets = this._scope === 'current'
      ? (curSess ? [curSess] : [])
      : (curSess ? [curSess, ...term.sessions.filter((s) => s.id !== curSess.id)] : [...term.sessions]);

    this._scanning = true;
    this._groups = [];
    this._flatHits = [];
    this._activeIdx = -1;
    this.renderMeta();

    let jumped = false;
    let lastPaintAt = performance.now();
    for (let ti = 0; ti < targets.length; ti++) {
      const s = targets[ti];
      const lines = await this.getLogicalLines(s, mySeq);
      if (lines === null || mySeq !== this._seq || !this._open) return;

      const { hits, truncated } = this.matchLines(s.id, lines, q, this._caseSensitive, this._PER_TAB_MAX);
      if (hits.length) {
        const baseFlat = this._flatHits.length;
        for (let hi = 0; hi < hits.length; hi++) {
          hits[hi].flatIdx = baseFlat + hi;
          this._flatHits.push(hits[hi]);
        }
        const grp = s.groupId ? term.groupById(s.groupId) : null;
        this._groups.push({
          tabId: s.id,
          title: s.title || baseOf(s.cwd || s.startDir) || s.id,
          isCurrent: s.id === term.active,
          groupName: grp ? grp.name : '',
          groupColor: grp ? grp.color : '',
          meta: term.tabMeta(s),
          hits,
          truncated,
          collapsed: false,
          limit: this._RENDER_CHUNK,
        });
      }

      if (autoJump && !jumped && this._flatHits.length) {
        const initIdx = this.pickInitialHitIndex();
        const targetHit = this._flatHits[initIdx];
        if (targetHit && targetHit.tabId === term.active) {
          // 命中在当前 Tab：立即高亮滚动定位
          jumped = true;
          this.jumpTo(initIdx, { keepFocus: true });
        } else if (this._scope === 'all' && this._activeIdx < 0) {
          // 跨 Tab 打字中且当前 Tab 无命中：先标亮列表第 0 条，不擅自切走当前 Tab；点击或按 ↵/↓ 即刻跳转
          this._activeIdx = 0;
        }
      }
      // 节流中间态渲染：缓存全命中时仅在结尾渲染 1 次（< 5ms），冷扫长会话每 ~80ms 渐进刷新
      const now = performance.now();
      if (ti < targets.length - 1 && (now - lastPaintAt >= 80)) {
        lastPaintAt = now;
        this.renderMeta();
        this.renderList();
      }
    }

    if (mySeq !== this._seq || !this._open) return;
    this._scanning = false;
    if (!this._flatHits.length) this.clearDecorations();
    this.renderMeta();
    this.renderList();
  },

  // 当前 Tab 内搜索默认落在最接近当前视口的命中（否则最后一条）；跨 Tab 时优先当前 Tab
  pickInitialHitIndex() {
    if (!this._flatHits.length) return -1;
    const cur = term.sessions.find((s) => s.id === term.active);
    if (!cur || !cur.xterm) return 0;
    const curHits = this._flatHits.filter((h) => h.tabId === cur.id);
    if (!curHits.length) return 0;
    const vpBottom = cur.xterm.buffer.active.viewportY + cur.xterm.rows - 1;
    for (let i = curHits.length - 1; i >= 0; i--) {
      if (curHits[i].physRow <= vpBottom) return curHits[i].flatIdx;
    }
    return curHits[0].flatIdx;
  },

  renderMeta() {
    if (!this._el) return;
    const cntEl = this._el.querySelector('#ts-count');
    const metaEl = this._el.querySelector('#ts-meta');
    const prevBtn = this._el.querySelector('#ts-prev');
    const nextBtn = this._el.querySelector('#ts-next');
    const q = this._query.trim();
    const total = this._flatHits.length;
    const anyTrunc = this._groups.some((g) => g.truncated);

    if (!q) {
      cntEl.textContent = '';
      cntEl.classList.remove('has-hits', 'no-hits');
      prevBtn.disabled = true;
      nextBtn.disabled = true;
      metaEl.classList.add('hidden');
      return;
    }
    prevBtn.disabled = total === 0;
    nextBtn.disabled = total === 0;

    if (total === 0) {
      cntEl.textContent = this._scanning ? '扫描中…' : '无结果';
      cntEl.classList.remove('has-hits');
      cntEl.classList.toggle('no-hits', !this._scanning);
    } else {
      const curNum = this._activeIdx >= 0 ? (this._activeIdx + 1) : 0;
      const suffix = (anyTrunc ? '+' : '') + (this._scope === 'current' ? (this._listExpanded ? ' ▴' : ' ▾') : '');
      cntEl.textContent = `${curNum}/${total}${suffix}`;
      cntEl.classList.add('has-hits');
      cntEl.classList.remove('no-hits');
    }

    if (this._scope === 'all' || this._listExpanded) {
      const gCount = this._groups.length;
      const status = this._scanning ? '扫描中… ' : '';
      const tip = total
        ? `${status}命中 <b>${total}${anyTrunc ? '+' : ''}</b> 处${this._scope === 'all' ? ` · 分布在 <b>${gCount}</b> 个 Tab` : ''} · 点击条目直达对应行`
        : (this._scanning ? '正在扫描已开 Tab…' : '未找到匹配内容');
      metaEl.innerHTML = `<span class="ts-meta-txt">${tip}</span><span class="ts-meta-keys">Tab 切范围 · ↑↓/↵ 翻跳</span>`;
      metaEl.classList.remove('hidden');
    } else {
      metaEl.classList.add('hidden');
    }
  },

  buildSnippetHtml(hit) {
    const raw = hit.text;
    const ms = hit.start, me = hit.end;
    const leadWs = (raw.match(/^[ \t]*/) || [''])[0].length;
    const trimStart = Math.min(leadWs, ms);
    const BEFORE = 34, AFTER = 62;
    const winStart = Math.max(trimStart, ms - BEFORE);
    const winEnd = Math.min(raw.length, me + AFTER);
    const prefix = (winStart > trimStart ? '…' : '') + raw.slice(winStart, ms);
    const match = raw.slice(ms, me);
    const suffix = raw.slice(me, winEnd) + (winEnd < raw.length ? '…' : '');
    return `${escapeHtml(prefix)}<mark>${escapeHtml(match)}</mark>${escapeHtml(suffix)}`;
  },

  renderList() {
    if (!this._el) return;
    const listEl = this._el.querySelector('#ts-list');
    const showList = this._query.trim() && (this._scope === 'all' || this._listExpanded);
    if (!showList) {
      listEl.classList.add('hidden');
      listEl.innerHTML = '';
      return;
    }
    listEl.classList.remove('hidden');
    if (!this._groups.length) {
      listEl.innerHTML = `<div class="ts-empty">${this._scanning ? '正在扫描已开 Tab…' : '没有找到匹配文字'}</div>`;
      return;
    }

    const parts = [];
    for (const g of this._groups) {
      const showHeader = this._scope === 'all';
      const grpBadge = g.groupName
        ? `<span class="ts-grp-tag" style="--gc:${escapeHtml(g.groupColor || 'var(--accent)')}">${escapeHtml(g.groupName)}</span>`
        : '';
      const curTag = g.isCurrent ? '<span class="ts-cur-tag">当前</span>' : '';
      const cntLabel = `${g.hits.length}${g.truncated ? '+' : ''}`;
      if (showHeader) {
        parts.push(
          `<div class="ts-grp-head${g.collapsed ? ' collapsed' : ''}" data-tid="${escapeHtml(g.tabId)}">` +
          `<span class="ts-grp-chev">${g.collapsed ? '▸' : '▾'}</span>` +
          `<span class="tab-dot ${g.meta.dotState}" title="${escapeHtml(g.meta.dotTitle)}"></span>` +
          `${g.meta.tabIc}` +
          `<span class="ts-grp-title">${escapeHtml(g.title)}</span>` +
          `${curTag}${grpBadge}` +
          `<span class="ts-grp-cnt">${cntLabel}</span>` +
          `</div>`
        );
      }
      if (!g.collapsed) {
        const visible = g.hits.slice(0, g.limit);
        for (const h of visible) {
          const act = h.flatIdx === this._activeIdx ? ' active' : '';
          parts.push(
            `<div class="ts-hit${act}" data-idx="${h.flatIdx}">` +
            `<span class="ts-ln">L${h.physRow + 1}</span>` +
            `<span class="ts-snip">${this.buildSnippetHtml(h)}</span>` +
            `</div>`
          );
        }
        if (g.hits.length > g.limit) {
          const rest = g.hits.length - g.limit;
          parts.push(`<button type="button" class="ts-more-btn" data-tid="${escapeHtml(g.tabId)}">展开其余 ${rest} 条命中…</button>`);
        }
      }
    }
    listEl.innerHTML = parts.join('');
    this.scrollActiveListItem();
  },

  scrollActiveListItem() {
    if (!this._el || this._activeIdx < 0) return;
    const item = this._el.querySelector(`.ts-hit[data-idx="${this._activeIdx}"]`);
    if (item && item.scrollIntoView) item.scrollIntoView({ block: 'nearest' });
  },

  step(delta, keepFocus = true) {
    const n = this._flatHits.length;
    if (!n) return;
    const next = this._activeIdx < 0
      ? (delta > 0 ? 0 : n - 1)
      : (this._activeIdx + delta + n) % n;
    this.jumpTo(next, { keepFocus });
  },

  // 把逻辑行里的 [charStart, charEnd) 精确映射到终端单元格坐标 spans: [{ row, col, width }]
  // 逐 cell 处理 CJK 双宽字符（width=2）与占位格（width=0），并兼容跨软折行
  mapMatchToCellSpans(xterm, hit) {
    const buf = xterm.buffer.active;
    const spans = [];
    for (let k = 0; k < hit.segs.length; k++) {
      const sg = hit.segs[k];
      const segEnd = sg.start + sg.len;
      if (segEnd <= hit.start || sg.start >= hit.end) continue;
      const localStart = Math.max(0, hit.start - sg.start);
      const localEnd = Math.min(sg.len, hit.end - sg.start);
      if (localEnd <= localStart) continue;

      const ln = buf.getLine(sg.row);
      if (!ln) continue;
      const span = this.mapRowCharsToCols(ln, localStart, localEnd);
      if (span) spans.push({ row: sg.row, col: span.col, width: span.width });
    }
    return spans;
  },

  mapRowCharsToCols(ln, startCh, endCh) {
    let chIdx = 0, startCol = -1, endCol = -1;
    for (let col = 0; col < ln.length; col++) {
      const cell = ln.getCell(col);
      if (!cell) break;
      const w = cell.getWidth();
      if (w === 0) continue; // 宽字符第二格占位
      const ch = cell.getChars() || ' ';
      const nextIdx = chIdx + ch.length;
      if (startCol === -1 && nextIdx > startCh) startCol = col;
      if (nextIdx >= endCh) { endCol = col + w; break; }
      chIdx = nextIdx;
    }
    if (startCol < 0) return null;
    if (endCol <= startCol) endCol = startCol + 1;
    return { col: startCol, width: endCol - startCol };
  },

  clearDecorations() {
    for (const d of this._decos) {
      try { d.deco && d.deco.dispose(); } catch { /* */ }
      try { d.marker && d.marker.dispose(); } catch { /* */ }
    }
    this._decos = [];
  },

  applyHighlight(sess, hit) {
    if (!sess || !sess.xterm) return;
    const xterm = sess.xterm;
    const buf = xterm.buffer.active;
    this.clearDecorations();

    // 滚动到目标行（放在视口偏上 1/3 处，上下文一目了然）
    const targetRow = Math.max(0, Math.min(hit.physRow, buf.length - 1));
    const scrollTop = Math.max(0, targetRow - Math.floor(xterm.rows / 3));
    xterm.scrollToLine(scrollTop);

    // 计算精确的单元格列坐标
    const spans = this.mapMatchToCellSpans(xterm, hit);
    if (spans.length) {
      // 1. 静默选区高亮（不触发选中即复制）
      const first = spans[0], last = spans[spans.length - 1];
      const totalCols = (last.row - first.row) * xterm.cols + (last.col + last.width - first.col);
      term._suppressAutoCopy = true;
      try { xterm.select(first.col, first.row, Math.max(1, totalCols)); }
      catch { /* */ }
      finally { term._suppressAutoCopy = false; }

      // 2. 叠加整行淡光带 + 命中词高对比框（WebGL / DOM 均生效，224 列超宽屏一眼锁定）
      if (typeof xterm.registerMarker === 'function' && typeof xterm.registerDecoration === 'function') {
        const curAbs = buf.baseY + buf.cursorY;
        for (const sp of spans) {
          const offset = sp.row - curAbs;
          const mRow = xterm.registerMarker(offset);
          if (mRow) {
            const dRow = xterm.registerDecoration({ marker: mRow, x: 0, width: xterm.cols, layer: 'bottom' });
            if (dRow) {
              let pulsed = false;
              dRow.onRender((el) => {
                el.classList.add('ts-deco-row');
                if (!pulsed) { pulsed = true; el.classList.add('ts-deco-pulse'); }
              });
              this._decos.push({ marker: mRow, deco: dRow });
            } else mRow.dispose();
          }
          const mHit = xterm.registerMarker(offset);
          if (mHit) {
            const dHit = xterm.registerDecoration({ marker: mHit, x: sp.col, width: sp.width, layer: 'top' });
            if (dHit) {
              dHit.onRender((el) => { el.classList.add('ts-deco-hit'); });
              this._decos.push({ marker: mHit, deco: dHit });
            } else mHit.dispose();
          }
        }
      }
    }
  },

  jumpTo(idx, opts = {}) {
    if (idx < 0 || idx >= this._flatHits.length) return;
    const hit = this._flatHits[idx];
    const sess = term.sessions.find((s) => s.id === hit.tabId);
    if (!sess || !sess.xterm) return;

    this._activeIdx = idx;
    const grp = this._groups.find((g) => g.tabId === hit.tabId);
    let needRerender = false;
    if (grp) {
      if (grp.collapsed) { grp.collapsed = false; needRerender = true; }
      const localPos = grp.hits.indexOf(hit);
      if (localPos >= grp.limit) { grp.limit = localPos + 20; needRerender = true; }
    }
    this.renderMeta();
    if (needRerender) this.renderList();
    else if (this._el) {
      const prev = this._el.querySelector('.ts-hit.active');
      if (prev) prev.classList.remove('active');
      const curEl = this._el.querySelector(`.ts-hit[data-idx="${idx}"]`);
      if (curEl) curEl.classList.add('active');
      this.scrollActiveListItem();
    }

    const switching = term.active !== sess.id;
    const keepFocus = opts.keepFocus !== false;
    if (switching) {
      this._keepFocus = keepFocus;
      term.activate(sess.id);
      requestAnimationFrame(() => {
        if (!this._open || this._activeIdx !== idx) return;
        this.applyHighlight(sess, hit);
        if (keepFocus) {
          const inp = this._el && this._el.querySelector('#ts-input');
          if (inp && document.activeElement !== inp) inp.focus();
        }
      });
    } else {
      this.applyHighlight(sess, hit);
      if (keepFocus) {
        const inp = this._el && this._el.querySelector('#ts-input');
        if (inp && document.activeElement !== inp) inp.focus();
      }
    }
  },
};
// ==== /二开: term-search ====


// ---------- Agent 用量面板（侧栏常驻，可开合）----------
// Claude Code 是官方限额窗口（5h/周，OAuth 接口）+ 本地 token 统计兜底，Codex 是官方配额快照（来自其会话日志）
const usagePanel = {
  timer: null,
  fmtTok(n) {
    if (n >= 1e9) return (n / 1e9).toFixed(n < 1e10 ? 1 : 0) + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(n < 1e7 ? 1 : 0) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(0) + 'k';
    return String(n);
  },
  fmtReset(sec) {
    if (!sec) return '';
    const d = new Date(sec * 1000);
    const sameDay = d.toDateString() === new Date().toDateString();
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    return (sameDay ? '' : '周' + '日一二三四五六'[d.getDay()] + ' ') + hm + ' 重置';
  },
  ago(ms) {
    const m = Math.round((Date.now() - ms) / 60000);
    if (m < 2) return '刚刚';
    if (m < 60) return m + ' 分钟前';
    if (m < 1440) return Math.round(m / 60) + ' 小时前';
    return Math.round(m / 1440) + ' 天前';
  },
  bar(label, pct, extra) {
    const v = Math.max(0, Math.min(100, Math.round(pct)));
    const danger = v >= 85 ? ' danger' : '';
    return `<div class="usage-row"><span class="usage-label">${label}</span>
      <span class="usage-bar"><i class="${danger.trim()}" style="width:${v}%"></i></span>
      <span class="usage-num${danger}">${v}%</span></div>
      ${extra ? `<div class="usage-sub">${extra}</div>` : ''}`;
  },
  render(d) {
    const box = $('#usage-body');
    if (!d || !d.ok) { box.innerHTML = '<div class="usage-sub">读取失败</div>'; return; }
    let h = '';
    if (d.codex) {
      const c = d.codex;
      h += `<div class="usage-agent">Codex${c.planType ? ` <i class="usage-plan">${escapeHtml(c.planType)}</i>` : ''}</div>`;
      if (c.primary) h += this.bar('5h 窗口', c.primary.usedPercent, c.primary.stale ? '窗口已重置，跑一次 Codex 才有新数' : '');
      if (c.secondary) h += this.bar('周配额', c.secondary.usedPercent, c.secondary.stale ? '窗口已重置，跑一次 Codex 才有新数' : this.fmtReset(c.secondary.resetsAt));
      h += `<div class="usage-sub">快照：${this.ago(c.capturedAt)}的 Codex 会话</div>`;
    }
    if (d.claude) {
      const c = d.claude;
      h += `<div class="usage-agent">Claude Code</div>`;
      if (c.official) {
        // 官方限额窗口（和 Claude Code /usage 面板同源）：5h 滚动窗口 + 周配额，优先展示
        if (c.official.fiveHour) h += this.bar('5h 窗口', c.official.fiveHour.usedPercent, this.fmtReset(c.official.fiveHour.resetsAt));
        if (c.official.sevenDay) h += this.bar('周配额', c.official.sevenDay.usedPercent, this.fmtReset(c.official.sevenDay.resetsAt));
      }
      if (c.last5h) {
        // 本地 token 统计照常保留（拿不到官方数据时就只剩这块）
        h += `<div class="usage-trio">
          <span><b>${this.fmtTok(c.last5h.total)}</b>近5h</span>
          <span><b>${this.fmtTok(c.today.total)}</b>今日</span>
          <span><b>${this.fmtTok(c.week.total)}</b>本周</span>
        </div>
        <div class="usage-sub">token 总量 · 本地会话日志统计</div>`;
      }
    }
    if (!d.codex && !d.claude) h = '<div class="usage-sub">没找到 Claude Code / Codex 的本机会话记录</div>';
    box.innerHTML = h;
  },
  async refresh() {
    try { this.render(await api('/api/agent-usage')); }
    catch { this.render(null); }
  },
  open() { return localStorage.getItem('fb_usage_open') === '1'; },
  apply() {
    const on = this.open();
    $('#usage-body').classList.toggle('hidden', !on);
    $('#usage-arrow').textContent = on ? '▾' : '▸';
    clearInterval(this.timer); this.timer = null;
    if (on) { this.refresh(); this.timer = setInterval(() => this.refresh(), 60000); }
  },
  bind() {
    $('#usage-toggle').onclick = () => {
      localStorage.setItem('fb_usage_open', this.open() ? '0' : '1');
      this.apply();
    };
    this.apply();
  },
};

// ---------- Skills 透视（主区全屏视图）----------
const skillsView = {
  data: null, filter: 'all', sort: 'hits', open: new Set(),
  async show() {
    state.skillsMode = true; state.recentMode = false; state.cursor = -1;
    renderBreadcrumb();
    $('#file-area').innerHTML = '<div class="cmdk-loading">扫描本机 skills…</div>';
    try { this.data = await apiPost('/api/skills/refresh', { cwd: state.cwd }); } catch { $('#file-area').innerHTML = '<div class="nav-empty">扫描失败</div>'; return; }
    this.render();
  },
  async reload() {
    try { this.data = await api('/api/skills'); if (state.skillsMode) this.render(); } catch { /* */ }
  },
  srcTag(it) {
    const cls = { claude: '', codex: ' codex', agents: ' codex', plugin: ' plugin', project: ' proj' }[it.source] || '';
    return `<span class="sk-src${cls}">${escapeHtml(it.label)}</span>`;
  },
  ago(t) {
    if (!t) return '—';
    const m = Math.round((Date.now() - t) / 60000);
    if (m < 60) return m < 2 ? '刚刚' : m + ' 分钟前';
    if (m < 1440) return Math.round(m / 60) + ' 小时前';
    return Math.round(m / 1440) + ' 天前';
  },
  rows() {
    let arr = (this.data.items || []).slice();
    const f = this.filter;
    if (f === 'dup') arr = arr.filter((x) => x.copies);
    else if (f === 'bad') arr = arr.filter((x) => x.issues.length);
    else if (f === 'project') arr = arr.filter((x) => x.source === 'project');
    else if (f === 'codex') arr = arr.filter((x) => x.source === 'codex' || x.source === 'agents');
    else if (f !== 'all') arr = arr.filter((x) => x.source === f);
    const ho = (x) => (x.residue || x.issues.length ? 0 : x.disabled ? 1 : 2);
    if (this.sort === 'hits') arr.sort((a, b) => b.hits - a.hits || b.last - a.last || a.name.localeCompare(b.name));
    if (this.sort === 'recent') arr.sort((a, b) => b.last - a.last || b.hits - a.hits);
    if (this.sort === 'health') arr.sort((a, b) => ho(a) - ho(b) || b.hits - a.hits);
    if (this.sort === 'name') arr.sort((a, b) => a.name.localeCompare(b.name));
    return arr;
  },
  render() {
    const o = this.data.overview;
    const items = this.data.items || [];
    const cnt = (fn) => items.filter(fn).length;
    const over = o.budgetChars > o.budgetLimit;
    const ratio = (o.budgetChars / o.budgetLimit).toFixed(1);
    let h = `<div class="sk-wrap">
      <div class="sk-stats">
        <div class="sk-stat"><div class="sk-num">${o.unique}<small>/${o.total}</small></div><div class="sk-lbl">全部 skills</div><div class="sk-note">唯一 / 含跨端副本</div></div>
        <div class="sk-stat"><div class="sk-num good">${o.active}</div><div class="sk-lbl">45 天内活跃</div><div class="sk-note">共 ${o.totalHits} 次触发</div></div>
        <div class="sk-stat dust"><div class="sk-num">${o.dust}</div><div class="sk-lbl">在吃灰</div><div class="sk-note">45 天零触发</div></div>
        <div class="sk-stat ${o.issues ? 'alert' : ''}"><div class="sk-num">${o.issues}</div><div class="sk-lbl">有问题</div><div class="sk-note">截断 / 缺 frontmatter / 残留</div></div>
        <div class="sk-budget">
          <div class="sk-lbl" style="display:flex;justify-content:space-between"><span>Claude 常驻预算（描述总量）</span>${over ? `<b class="bad-t">≈超限 ${ratio}×</b>` : ''}</div>
          <div class="sk-bar"><i style="width:${Math.min(100, o.budgetChars / o.budgetLimit * 41)}%"></i><em></em></div>
          <div class="sk-cap"><span>${o.budgetChars.toLocaleString()} 字符 / 预算约 ${o.budgetLimit.toLocaleString()}（估算）</span><span>${over ? '超出部分被静默丢弃，对应 skill 不会触发' : ''}</span></div>
        </div>
      </div>
      <div class="sk-tools">
        <div class="sk-chips">
          ${[['all', '全部', items.length],
             ['claude', 'Claude 全局', cnt((x) => x.source === 'claude')],
             ['project', '项目', cnt((x) => x.source === 'project')],
             ['plugin', '插件', cnt((x) => x.source === 'plugin')],
             ['codex', 'Codex', cnt((x) => x.source === 'codex' || x.source === 'agents')],
             ['dup', '跨端重复', cnt((x) => x.copies)],
             ['bad', '仅看问题', o.issues]]
            .map(([k, lbl, n]) => `<button class="sk-chip ${this.filter === k ? 'on' : ''}" data-f="${k}">${lbl} <i>${n}</i></button>`).join('')}
        </div>
        <select class="sk-sort" id="sk-sort">
          <option value="hits" ${this.sort === 'hits' ? 'selected' : ''}>按触发次数</option>
          <option value="recent" ${this.sort === 'recent' ? 'selected' : ''}>按最后触发</option>
          <option value="health" ${this.sort === 'health' ? 'selected' : ''}>按健康度</option>
          <option value="name" ${this.sort === 'name' ? 'selected' : ''}>按名称</option>
        </select>
      </div>
      <div class="sk-thead"><span></span><span>Skill</span><span>来源</span><span class="r">45 天触发</span><span class="r">最后触发</span><span class="r">启用</span><span></span></div>`;
    let dustMarked = false;
    this.rows().forEach((it) => {
      if (this.sort === 'hits' && this.filter === 'all' && !dustMarked && it.hits === 0) {
        h += `<div class="sk-mark">以下 ${o.dust} 个 45 天零触发——启用中的描述仍在每次会话占用预算</div>`;
        dustMarked = true;
      }
      const key = it.dir;
      const dot = it.issues.length ? (it.residue || it.issues.some((s) => s.includes('缺')) ? 'bad' : 'warn') : 'ok';
      h += `<div class="sk-row ${this.open.has(key) ? 'expanded' : ''} ${it.disabled ? 'off' : ''}" data-dir="${escapeHtml(key)}" draggable="true">
        <span class="sk-dot ${dot}"></span>
        <div class="sk-name">
          <div class="nm">${escapeHtml(it.name)}${it.copies ? ` <i class="sk-dup">${it.copies.length} 处副本</i>` : ''}${it.disabled ? ' <i class="sk-offtag">已停用</i>' : ''}</div>
          <div class="ds">${escapeHtml(it.issues[0] || it.desc || '')}</div>
        </div>
        ${this.srcTag(it)}
        <div class="sk-hits ${it.hits ? '' : 'zero'}">${it.hits || '· 0 ·'}</div>
        <div class="sk-last">${this.ago(it.last)}</div>
        ${it.residue
          ? '<div class="sk-last r">残留</div>'
          : `<label class="sk-switch ${it.disabled ? '' : 'on'}" data-act="toggle" title="${it.disabled ? '启用（移回 skills 目录）' : '停用（移入 _disabled/，不删文件，立即对模型不可见）'}"><i></i></label>`}
        <span class="sk-chev">▸</span>
      </div>`;
      if (this.open.has(key)) {
        const cut = this.data.overview.descCut;
        h += `<div class="sk-detail">
          <div>
            <div class="fd">${escapeHtml(it.desc || '（无 description）')}${it.descLen > 240 ? '…' : ''}</div>
            ${it.descLen > cut ? `<div class="fd-cut">⚠ description 共 ${it.descLen.toLocaleString()} 字符，第 ${cut.toLocaleString()} 字符之后模型看不见——靠后段触发词的场景不会触发</div>` : ''}
            ${it.issues.map((s) => `<div class="fd-cut">⚠ ${escapeHtml(s)}</div>`).join('')}
            <div class="fd-acts">
              ${it.residue ? '' : '<button data-act="invoke" class="primary">▶ 终端调用</button>'}
              <button data-act="reveal">在文件区显示</button>
              ${it.residue ? '' : '<button data-act="edit">编辑 SKILL.md</button>'}
              <button data-act="trash" class="danger">移到废纸篓</button>
            </div>
          </div>
          <dl class="fd-meta">
            <dt>描述体积</dt><dd>${it.descLen.toLocaleString()} 字符${it.descLen > cut ? ' · 超截断线' : ''}</dd>
            <dt>路径</dt><dd class="mono">${escapeHtml(tilde(it.dir))}</dd>
            ${it.copies ? `<dt>全部副本</dt><dd class="mono">${it.copies.map(escapeHtml).join('<br>')}</dd>` : ''}
          </dl>
        </div>`;
      }
    });
    h += '</div>';
    const area = $('#file-area');
    area.innerHTML = h;
    this.bind(area);
  },
  bind(area) {
    area.querySelector('.sk-chips').onclick = (e) => {
      const c = e.target.closest('.sk-chip'); if (!c) return;
      this.filter = c.dataset.f; this.render();
    };
    area.querySelector('#sk-sort').onchange = (e) => { this.sort = e.target.value; this.render(); };
    area.querySelector('.sk-wrap').addEventListener('click', async (e) => {
      const row = e.target.closest('.sk-row');
      const detail = e.target.closest('.sk-detail');
      const act = e.target.closest('[data-act]');
      const dir = row ? row.dataset.dir : detail ? detail.previousElementSibling.dataset.dir : null;
      if (!dir) return;
      const it = this.data.items.find((x) => x.dir === dir);
      if (act && it) {
        e.stopPropagation();
        if (act.dataset.act === 'toggle') {
          const r = await apiPost('/api/skills/toggle', { dir, enable: it.disabled });
          if (r.ok) { toast(it.disabled ? '已启用 ' + it.name : '已停用 ' + it.name + '（文件还在，随时可启用）'); this.reload(); }
          else toast('操作失败：' + (r.error || ''), true);
        } else if (act.dataset.act === 'invoke') {
          invokeSkillInTerm(it.name);
        } else if (act.dataset.act === 'reveal') {
          navigate(dirOf(it.dir));
        } else if (act.dataset.act === 'edit') {
          await navigate(it.dir);
          const e2 = state.entries.find((x) => x.name === 'SKILL.md');
          if (e2) { state.selected = e2.path; openPreview(e2); renderFiles(); }
        } else if (act.dataset.act === 'trash') {
          const ok = await confirmDialog(`把「${it.name}」移到废纸篓？（系统废纸篓里随时可恢复）`);
          if (!ok) return;
          const r = await apiPost('/api/skills/trash', { dir });
          if (r.ok) { toast('已移到废纸篓'); this.open.delete(dir); this.reload(); }
          else toast('删除失败：' + (r.error || ''), true);
        }
        return;
      }
      if (row) { this.open.has(dir) ? this.open.delete(dir) : this.open.add(dir); this.render(); }
    });
    // 拖 skill 行 → 终端：带 skill 名专用类型；text/plain 给外部目标
    area.querySelectorAll('.sk-row').forEach((r) => {
      r.addEventListener('dragstart', (ev) => {
        const it = this.data.items.find((x) => x.dir === r.dataset.dir);
        if (!it) return;
        ev.dataTransfer.setData('application/x-fanbox-skill', it.name);
        ev.dataTransfer.setData('text/plain', '/' + it.name);
        ev.dataTransfer.effectAllowed = 'copy';
      });
    });
  },
};

// 把 skill 注入当前终端：claude 会话用 /name，codex 会话用 $name；裸 shell 提示先启动 agent
async function invokeSkillInTerm(name) {
  if (typeof term === 'undefined' || !term.available()) { toast('需要桌面版的内嵌终端', true); return; }
  if ($('#terminal-panel').classList.contains('hidden')) term.open();
  const s = term.sessions.find((x) => x.id === term.active);
  if (!s || s.dead) { toast('先开一个终端并启动 agent', true); return; }
  let prefix = '/';
  try {
    const r = await window.fanboxPty.proc(s.id);
    const pn = String((r && r.proc) || '').split('/').pop().replace(/^-/, '').toLowerCase();
    if (pn.includes('codex')) prefix = '$';
    else if (['zsh', 'bash', 'fish', 'sh', 'dash', 'tcsh', 'nu'].includes(pn)) {
      toast('终端里还没启动 agent——先点 Claude / Codex 启动按钮', true);
      s.xterm.focus();
      return;
    }
  } catch { /* 判断不了就按 claude 的 / 语法 */ }
  term.input(s.id, prefix + name + ' ');
  s.xterm.focus();
  toast(`已注入 ${prefix}${name}，接着补一句话回车`);
}

// ---------- Monaco 编辑器（本地 vendor，离线可用；加载失败回退 textarea）----------
const mona = {
  editor: null, _p: null,
  themeFor: { terminal: 'fb-dark', warm: 'fb-paper', editorial: 'fb-editorial', adeberry: 'fb-adeberry' },
  themeName() { return this.themeFor[state.theme] || 'fb-dark'; },
  // 散文类（md/txt/字幕）默认软换行，代码不换行
  wraps(ex) { return ['md', 'markdown', 'txt', 'log', 'srt', 'vtt', 'ass'].includes(ex); },
  lang(ex) {
    const m = {
      js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript',
      json: 'json', json5: 'json', jsonc: 'json', md: 'markdown', markdown: 'markdown', html: 'html', htm: 'html', vue: 'html',
      css: 'css', scss: 'scss', less: 'less', py: 'python', go: 'go', rs: 'rust', java: 'java', rb: 'ruby', php: 'php',
      c: 'c', cpp: 'cpp', cc: 'cpp', h: 'cpp', hpp: 'cpp', cs: 'csharp', sh: 'shell', bash: 'shell', zsh: 'shell',
      yml: 'yaml', yaml: 'yaml', toml: 'ini', ini: 'ini', conf: 'ini', xml: 'xml', sql: 'sql', swift: 'swift', lua: 'lua', kt: 'kotlin', dart: 'dart', r: 'r',
    };
    return m[ex] || 'plaintext';
  },
  load() {
    if (this._p) return this._p;
    if (window.__noMonaco) return Promise.resolve(null);
    this._p = new Promise((resolve) => {
      if (window.monaco) { resolve(window.monaco); return; }
      // 语言服务 worker 走 blob 代理（同源），无 worker 也能用基础高亮
      window.MonacoEnvironment = {
        getWorkerUrl() {
          return URL.createObjectURL(new Blob([
            `self.MonacoEnvironment={baseUrl:'${location.origin}/vendor/monaco/'};importScripts('${location.origin}/vendor/monaco/vs/base/worker/workerMain.js');`,
          ], { type: 'text/javascript' }));
        },
      };
      const s = document.createElement('script');
      s.src = '/vendor/monaco/vs/loader.js';
      s.onload = () => {
        try {
          window.require.config({ paths: { vs: '/vendor/monaco/vs' } });
          window.require(['vs/editor/editor.main'], () => { this.defineThemes(window.monaco); resolve(window.monaco); }, () => resolve(null));
        } catch { resolve(null); }
      };
      s.onerror = () => { window.__noMonaco = 1; resolve(null); };
      document.head.appendChild(s);
    });
    return this._p;
  },
  // 三皮肤各配一套编辑器配色，和文件区、终端区同呼吸
  defineThemes(m) {
    m.editor.defineTheme('fb-dark', { base: 'vs-dark', inherit: true, rules: [], colors: { 'editor.background': '#0b0c0a', 'editor.foreground': '#d6dac9', 'editorLineNumber.foreground': '#4a4d42', 'editorCursor.foreground': '#cdf24b', 'editor.selectionBackground': '#cdf24b33', 'editor.lineHighlightBackground': '#ffffff08' } });
    m.editor.defineTheme('fb-paper', { base: 'vs', inherit: true, rules: [], colors: { 'editor.background': '#ece2d2', 'editor.foreground': '#4a3f30', 'editorLineNumber.foreground': '#b3a589', 'editorCursor.foreground': '#cc785c', 'editor.selectionBackground': '#cc785c33', 'editor.lineHighlightBackground': '#00000008' } });
    m.editor.defineTheme('fb-editorial', { base: 'vs', inherit: true, rules: [], colors: { 'editor.background': '#eae5d8', 'editor.foreground': '#1a1a1a', 'editorLineNumber.foreground': '#9a958a', 'editorCursor.foreground': '#ff433d', 'editor.selectionBackground': '#ff433d22', 'editor.lineHighlightBackground': '#00000008' } });
    m.editor.defineTheme('fb-adeberry', { base: 'vs-dark', inherit: true, rules: [], colors: { 'editor.background': '#1d2022', 'editor.foreground': '#e4eef5', 'editorLineNumber.foreground': '#4a5257', 'editorCursor.foreground': '#6c96b4', 'editor.selectionBackground': '#6c96b433', 'editor.lineHighlightBackground': '#ffffff08' } });
  },
  retheme() { if (this.editor && window.monaco) window.monaco.editor.setTheme(this.themeName()); },
  // 只读并排 diff：HEAD 版本 vs 工作区当前内容，复用 editor 槽位让 disposeIfAny 统一回收
  openDiff(host, original, modified, ex) {
    const monaco = window.monaco;
    const lang = this.lang(ex);
    const orig = monaco.editor.createModel(original || '', lang);
    const mod = monaco.editor.createModel(modified || '', lang);
    const de = monaco.editor.createDiffEditor(host, {
      theme: this.themeName(), readOnly: true, automaticLayout: true, renderSideBySide: true,
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim() || 'monospace',
      fontSize: 12.5, lineHeight: 1.6, minimap: { enabled: false }, scrollBeyondLastLine: false,
    });
    de.setModel({ original: orig, modified: mod });
    this._models = [orig, mod];
    this.editor = de;
    return de;
  },
  disposeIfAny() {
    if (this.editor) { try { this.editor.dispose(); } catch { /* */ } this.editor = null; }
    if (this._models) { this._models.forEach((m) => { try { m.dispose(); } catch { /* */ } }); this._models = null; }
  },
};

// ---------- Milkdown Crepe（Notion 式所见即所得 Markdown；本地 vendor，离线可用）----------
const crepe = {
  editor: null, _p: null,
  load() {
    if (this._p) return this._p;
    if (window.__noCrepe) return Promise.resolve(null);
    this._p = new Promise((resolve) => {
      if (window.FanboxCrepe) { resolve(window.FanboxCrepe); return; }
      const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = '/vendor/milkdown/milkdown.css';
      document.head.appendChild(link);
      const s = document.createElement('script'); s.src = '/vendor/milkdown/milkdown.js';
      s.onload = () => resolve(window.FanboxCrepe || null);
      s.onerror = () => { window.__noCrepe = 1; resolve(null); };
      document.head.appendChild(s);
    });
    return this._p;
  },
  disposeIfAny() { if (this.editor) { try { this.editor.destroy(); } catch { /* */ } this.editor = null; } },
};

// ---------- 变更收件箱（本会话 agent 改了哪些文件，可回看 / 看 diff）----------
// 构建/依赖目录 + macOS 系统噪声目录（Library/缓存/废纸篓 后台无时无刻在写，不是 agent 干活，必须过滤）
const CHANGE_IGNORE = new Set(['.git', 'node_modules', '.next', 'dist', 'build', '.cache', '.venv', 'venv', '__pycache__', '.DS_Store', 'target', '.turbo', '.expo', 'Library', 'Caches', '.Trash', 'CloudStorage', '.cocoapods', 'DerivedData']);
// 这次变更是不是该被忽略的系统/构建噪声（高亮、刷新、收件箱共用一套判断）
function isNoisyChange(filename) {
  const segs = String(filename).split('/');
  // 隐藏文件/目录一律算噪声：agent 写 .git、各种 .config 时用户什么都没的看（.DS_Store/.com.apple. 也被这条覆盖）
  if (segs.some((s) => CHANGE_IGNORE.has(s) || s.startsWith('.'))) return true;
  const name = segs[segs.length - 1];
  return !name || name.endsWith('~') || name.endsWith('.swp')
    || /\.(tmp|part|crdownload|lock)(\.|$)|-(journal|shm|wal)$/i.test(name); // .tmp 可能在中段：原子写 foo.swift.tmp.<pid>.<hex>，sqlite 等后台 App 的临时 sidecar
}
function recordChange(dir, filename) {
  if (isNoisyChange(filename)) return; // 过滤构建/依赖/系统噪声
  const segs = filename.split('/');
  const name = segs[segs.length - 1];
  const full = dir.replace(/\/$/, '') + '/' + filename;
  const now = Date.now();
  state.changeTimeline.push({ path: full, name, ts: now }); // 每次写入都记一笔，供会话回放
  if (state.changeTimeline.length > 3000) state.changeTimeline.shift();
  const existing = state.changeLog.find((c) => c.path === full);
  if (existing) { existing.ts = now; existing.count++; }
  else state.changeLog.unshift({ path: full, name, dir, ts: now, count: 1 });
  // 最新置顶；已存在的移到队首
  state.changeLog.sort((a, b) => b.ts - a.ts);
  if (state.changeLog.length > 100) state.changeLog.length = 100;
  renderChangesBadge();
}
function renderChangesBadge() {
  const b = $('#changes-badge'); if (!b) return;
  b.classList.toggle('hidden', state.changeLog.length === 0);
}
function fmtClock(ms) { const d = new Date(ms); const p = (x) => String(x).padStart(2, '0'); return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; }
function toggleChangesPanel() {
  const existing = $('#changes-pop');
  if (existing) { existing.remove(); return; }
  const pop = document.createElement('div');
  pop.id = 'changes-pop';
  pop.className = 'changes-pop';
  if (!state.changeLog.length) {
    pop.innerHTML = '<div class="cp-head">本会话变更</div><div class="cp-empty">还没有捕捉到文件变更。<br>跑起 agent，它改的文件会实时出现在这里。</div>';
  } else {
    const rows = state.changeLog.slice(0, 60).map((c) => {
      const inRepoHint = '';
      return `<div class="cp-row" data-path="${escapeHtml(c.path)}">
        <span class="cp-name">${escapeHtml(c.name)}${c.count > 1 ? ` <em>×${c.count}</em>` : ''}</span>
        <span class="cp-dir">${escapeHtml(c.dir.replace(state.home, '~'))}</span>
        <span class="cp-time">${fmtClock(c.ts)}</span>
      </div>`;
    }).join('');
    pop.innerHTML = `<div class="cp-head">本会话变更 · ${state.changeLog.length}<span class="cp-head-btns"><button id="cp-replay" class="ghost-btn">▶ 回放</button><button id="cp-clear" class="ghost-btn">清空</button></span></div><div class="cp-list">${rows}</div>`;
  }
  document.body.appendChild(pop);
  const btn = $('#btn-changes'); const r = btn.getBoundingClientRect();
  pop.style.top = (r.bottom + 6) + 'px';
  pop.style.right = (window.innerWidth - r.right) + 'px';
  const clear = $('#cp-clear'); if (clear) clear.onclick = (ev) => { ev.stopPropagation(); state.changeLog = []; state.changeTimeline = []; renderChangesBadge(); pop.remove(); };
  const rep = $('#cp-replay'); if (rep) rep.onclick = (ev) => { ev.stopPropagation(); pop.remove(); openReplay(); };
  pop.querySelectorAll('.cp-row').forEach((row) => {
    row.onclick = async () => {
      const p = row.dataset.path;
      pop.remove();
      await navigate(dirOf(p));
      const e = state.entries.find((x) => x.path === p) || { path: p, name: baseOf(p), kind: kindFromName(p), isDir: false };
      applySelection(p); openPreview(e); recordRecent(p);
    };
  });
  // 点其它地方关闭
  setTimeout(() => {
    const close = (ev) => { if (!ev.target.closest('#changes-pop') && !ev.target.closest('#btn-changes')) { pop.remove(); document.removeEventListener('click', close); } };
    document.addEventListener('click', close);
  }, 0);
}
// WOW2 会话回放：像刷视频一样拖时间轴，重现这段时间 agent 一步步改了哪些文件
function openReplay() {
  const tl = state.changeTimeline.slice();
  if (tl.length < 2) { toast('变更太少，先让 agent 多改几下再回放', true); return; }
  const t0 = tl[0].ts, t1 = tl[tl.length - 1].ts;
  const span = Math.max(1000, t1 - t0);
  const ov = document.createElement('div');
  ov.className = 'replay-ov';
  ov.innerHTML =
    `<div class="replay-panel">
      <div class="replay-head"><span>会话回放 · ${tl.length} 次写入 · 跨 ${fmtDur(span)}</span><button class="replay-close ghost-btn">关闭 (Esc)</button></div>
      <div class="replay-now"><span class="rn-label">此刻 agent 正在改</span><span class="rn-file" id="replay-now">—</span></div>
      <div class="replay-track" id="replay-track"><div class="replay-fill" id="replay-fill"></div><div class="replay-playhead" id="replay-playhead"></div></div>
      <div class="replay-ctl"><button id="replay-play" class="primary">▶ 播放</button><input type="range" id="replay-range" min="0" max="1000" value="1000"><span id="replay-count" class="replay-count"></span></div>
      <div class="replay-list" id="replay-list"></div>
    </div>`;
  document.body.appendChild(ov);
  const track = ov.querySelector('#replay-track');
  tl.forEach((e) => { const t = document.createElement('i'); t.className = 'replay-tick'; t.style.left = ((e.ts - t0) / span * 100) + '%'; track.appendChild(t); });
  const range = ov.querySelector('#replay-range');
  const playBtn = ov.querySelector('#replay-play');
  let raf = null, playing = false, startWall = 0, startFrac = 0;
  const DURATION = Math.min(20000, Math.max(6000, span / 3)); // 把真实时长压缩到 6–20 秒
  const render = (frac) => {
    const at = t0 + span * frac;
    let lastIdx = -1;
    for (let i = 0; i < tl.length; i++) { if (tl[i].ts <= at) lastIdx = i; else break; }
    const done = lastIdx + 1;
    ov.querySelector('#replay-fill').style.width = (frac * 100) + '%';
    ov.querySelector('#replay-playhead').style.left = (frac * 100) + '%';
    ov.querySelector('#replay-now').textContent = lastIdx >= 0 ? tl[lastIdx].name : '—';
    ov.querySelector('#replay-count').textContent = `${done}/${tl.length}`;
    const recent = tl.slice(Math.max(0, lastIdx - 5), lastIdx + 1).reverse();
    ov.querySelector('#replay-list').innerHTML = recent.map((e, i) => `<div class="rl-row${i === 0 ? ' rl-now' : ''}"><span>${escapeHtml(e.name)}</span><span class="rl-t">${fmtClock(e.ts)}</span></div>`).join('');
  };
  const stop = () => { playing = false; if (raf) cancelAnimationFrame(raf); raf = null; playBtn.textContent = '▶ 播放'; };
  const step = () => {
    const elapsed = perfNow() - startWall;
    let frac = startFrac + elapsed / DURATION;
    if (frac >= 1) { frac = 1; render(frac); range.value = 1000; stop(); playBtn.textContent = '↻ 重播'; return; }
    range.value = String(Math.round(frac * 1000));
    render(frac);
    raf = requestAnimationFrame(step);
  };
  playBtn.onclick = () => {
    if (playing) { stop(); return; }
    let frac = Number(range.value) / 1000; if (frac >= 1) frac = 0;
    startFrac = frac; startWall = perfNow(); playing = true; playBtn.textContent = '⏸ 暂停';
    raf = requestAnimationFrame(step);
  };
  range.oninput = () => { stop(); render(Number(range.value) / 1000); };
  const close = () => { stop(); ov.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  ov.querySelector('.replay-close').onclick = close;
  ov.onclick = (e) => { if (e.target === ov) close(); };
  render(1); // 默认停在最终态
}
function fmtDur(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return s + ' 秒';
  const m = Math.round(s / 60);
  return m < 60 ? m + ' 分钟' : (m / 60).toFixed(1) + ' 小时';
}
function perfNow() { return (window.performance && performance.now) ? performance.now() : Date.now(); }
// 从文件名粗判类型（变更项可能不在当前 entries 里）
function kindFromName(p) {
  const e = (p.split('.').pop() || '').toLowerCase();
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif', 'heic', 'heif', 'tiff', 'tif'].includes(e)) return 'image';
  if (['mp4', 'webm', 'mov', 'm4v'].includes(e)) return 'video';
  if (e === 'pdf') return 'pdf';
  return 'text';
}

// ---------- 文件跟随（agent 改哪个文件，文件区 + 预览就跟到哪）----------
// 代码文件实时滚动到刚写入的行并高亮；html 边写边出实时网页（双缓冲换页不白闪）；
// md 边写边渲染。任何手动浏览/编辑 = 接管，跟随立即自动停，想跟再点按钮。
const follow = {
  on: false,
  sid: null,         // 开启时绑定的终端会话 id——只跟这个 agent 项目目录里的写入
  label: '',         // 绑定终端的项目名，给 UI 显示「在跟哪个 agent」
  path: null,        // 正在跟随的文件（绝对路径）
  lastContent: null, // 上次渲染的文本内容，用于定位本次改动行
  pendingPath: null, // 节流窗口内最新的待切换目标
  navving: false,    // 跟随自己发起的 navigate，不触发「手动接管即停」
  swapping: false,   // html 双缓冲换页进行中
  swapDirty: false,  // 换页期间又来了新写入，换完补刷一次
  timers: {},
};
const isHtmlName = (n) => /\.(html?|xhtml)$/i.test(String(n || ''));
// 「产物」= agent 编译/打包出来的东西，不是写给人实时看的源码：二进制、库、压缩包、安装包。
// 跟随到这些时不抢实时渲染，改成一张干净的产物卡片（而不是死板的「无法预览」）。
const ARTIFACT_EXT = new Set(['app', 'dylib', 'so', 'o', 'a', 'node', 'wasm', 'bin', 'exe', 'dll', 'class', 'pyc', 'pyo',
  'dmg', 'pkg', 'deb', 'rpm', 'msi', 'framework', 'jar', 'war', 'ipa', 'apk', 'lib', 'obj', 'zip', 'tar', 'gz', 'tgz',
  'bz2', 'xz', '7z', 'rar', 'iso', 'bundle', 'xcarchive']);
// 无扩展名但其实是文本、值得跟的常见配置/构建文件（白名单外的无扩展名一律按二进制产物处理）
const NOEXT_TEXT = new Set(['Makefile', 'Dockerfile', 'LICENSE', 'README', 'CHANGELOG', 'Procfile', 'Gemfile',
  'Rakefile', 'Brewfile', 'Caddyfile', 'Justfile', 'Vagrantfile', 'Jenkinsfile']);
function isFollowArtifact(name) {
  const base = baseOf(String(name || ''));
  const segs = String(name).split('/');
  if (segs.some((s) => /\.(app|framework|xcarchive|bundle)$/i.test(s))) return true; // .app 等「包」内部的一切都算产物
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return !NOEXT_TEXT.has(base); // 无扩展名：白名单外当二进制（编译出的可执行多半没扩展名）
  return ARTIFACT_EXT.has(base.slice(dot + 1).toLowerCase());
}
function setFileFollow(on, offMsg) {
  if (follow.on === on) return;
  // 开启：把跟随死死锚定到一个活着的终端 tab——只盯这个 agent，别的 tab 一律不串。
  // 桌面有终端却没有活动 tab 时直接拒绝（否则退化成「全文件系统跟随」，正是要根治的乱源）。
  if (on && typeof term !== 'undefined' && term.available()) {
    const sid = term.sessions.some((x) => x.id === term.active) ? term.active : null;
    if (!sid) { toast('先点开一个终端 tab，跟随才知道盯哪个 agent', true); $('#file-follow')?.classList.remove('on'); return; }
    follow.sid = sid;
    const s = term.sessions.find((x) => x.id === sid);
    if (s) term.refreshCwd(s, true).catch(() => {}); // 立刻校准 cwd，scope 从第一笔就准（不靠回车后的延迟轮询）
    follow.label = s ? (baseOf(s.cwd || s.startDir || '') || s.title || '') : '';
  } else {
    follow.sid = null; follow.label = ''; // 浏览器版无终端：维持旧口径（全跟）
  }
  follow.on = on;
  $('#file-follow')?.classList.toggle('on', on);
  clearTimeout(follow.timers.sw); clearTimeout(follow.timers.rd);
  stopFollowNarration(); // 清掉上一轮旁白轮询（interval 不能靠下面的 timers={} 回收）
  follow.timers = {};
  follow.path = null; follow.pendingPath = null; follow.lastContent = null;
  follow.swapping = false; follow.swapDirty = false;
  if (typeof term !== 'undefined') term.renderTabs(); // 给绑定的 tab 标上/撤掉「跟随中」标记
  if (!on) $('#preview-title')?.querySelector('.live-badge')?.remove(); // 留住最后画面，只摘掉「跟随中」
  toast(on ? (follow.label ? `文件跟随已开 · 盯着「${follow.label}」这个终端` : '文件跟随已开：agent 改哪个文件就看哪个') : (offMsg || '文件跟随已停'));
  // 一开就有得看：5 分钟内有过范围内的变更就直接跟上，不用干等 agent 下一笔
  if (on) {
    startFollowNarration(); // 底部过程旁白：实时说 agent 在干嘛
    const recent = state.changeLog.find((c) => Date.now() - c.ts < 300000 && inFollowScope(c.path));
    if (recent) followSwitch(recent.path);
  }
}
// 跟随范围 = 绑定终端「现在」所在的项目目录（cwd 随 agent cd 走）；没绑终端则保持旧口径全跟
function followScopeRoot() {
  if (!follow.sid || typeof term === 'undefined') return null;
  const s = term.sessions.find((x) => x.id === follow.sid);
  if (!s) return null;
  return (s.cwd || s.startDir || '').replace(/\/$/, '') || null;
}
function inFollowScope(full) {
  if (!follow.sid) return typeof term === 'undefined' || !term.available(); // 只有无终端(浏览器)才全跟；桌面没绑=不跟
  const root = followScopeRoot();
  if (!root) return false;
  return full === root || full.startsWith(root + '/');
}
// 归属硬化：文件事件本身不带「谁写的」，靠「绑定 tab 此刻在不在干活」消歧。
// 别的 tab 在重叠目录里写东西时，绑定 tab 多半是空闲的，于是这笔不会被误当成它的产出。
function boundAgentActive() {
  if (!follow.sid || typeof term === 'undefined') return true; // 没绑(浏览器降级)不设此关
  const s = term.sessions.find((x) => x.id === follow.sid);
  if (!s) return false;
  return s.status === 'busy' || (Date.now() - (s.lastData || 0) < 8000);
}
// 看头优先级：html/md 这种「写给人看的」> 代码 > 其它（图片/数据）> 产物（二进制/压缩包，最不该抢屏）
const followPrio = (p) => isFollowArtifact(p) ? 0 : ((isHtmlName(p) || isMdName(p)) ? 3 : (kindFromName(p) === 'text' ? 2 : 1));
// 变更事件入口（已过噪声/自打开过滤）：同一文件继续写 → 只刷视图；换了文件 → 节流切目标
function followChange(dir, sub) {
  if (!follow.on) return;
  // 绑定的终端 tab 被关掉：跟随失去对象，全部动作就地停
  if (follow.sid && typeof term !== 'undefined' && !term.sessions.some((x) => x.id === follow.sid)) {
    setFileFollow(false, '绑定的终端已关闭，文件跟随已停');
    return;
  }
  const full = dir.replace(/\/$/, '') + '/' + sub;
  if (!inFollowScope(full)) return; // 别的项目/别的 App 写的文件，不归这次跟随管
  if (!boundAgentActive()) return;  // 绑定的 agent 此刻没在干活——这笔多半是别的 tab 写的，不抢屏
  if (full === follow.path) { scheduleFollowRender(); return; }
  if (dirtyCheck || autosaveFlush || imgEditState) return; // 编辑器开着就不抢屏，等用户收工
  // 已排队的目标更值得看（html/md）时，不被低优先级写入顶掉
  if (follow.timers.sw && follow.pendingPath && followPrio(follow.pendingPath) > followPrio(full)) return;
  follow.pendingPath = full;
  // 节流而非防抖：agent 在多个文件间快速轮写时，定时器只设一次，到点取最新目标，
  // 防抖会被连续事件无限顺延、永远切不过去
  if (!follow.timers.sw) {
    const wait = follow.path ? 900 : 120; // 还没跟上任何文件时秒切，已在跟随时稳住节奏
    follow.timers.sw = setTimeout(() => { follow.timers.sw = null; followSwitch(follow.pendingPath); }, wait);
  }
}
async function followSwitch(full) {
  if (!follow.on || !full) return;
  if (dirtyCheck || autosaveFlush || imgEditState) return;
  follow.switching = true; // 切换期间压住 scheduleFollowRender，末尾的整体渲染会兜住
  follow.path = full; follow.lastContent = null; follow.pendingPath = null;
  follow.swapping = false; follow.swapDirty = false;
  try {
    const dir = dirOf(full);
    if (dir !== state.cwd || state.recentMode) {
      follow.navving = true;
      try { await navigate(dir, false); } finally { follow.navving = false; }
      if (!follow.on || state.cwd !== dir) { follow.path = null; return; } // 目录打不开/期间被停掉
    }
    let e = state.entries.find((x) => x.path === full);
    if (!e) { await refresh(); e = state.entries.find((x) => x.path === full); } // 新文件刚出现，列表还没刷出来
    if (e && e.isDir) { follow.path = null; return; } // mkdir 之类的目录变更不跟
    if (!e) e = { path: full, name: baseOf(full), kind: kindFromName(full), isDir: false };
    applySelection(full);
    await followRender(e, true);
  } finally { follow.switching = false; }
}
function scheduleFollowRender() {
  if (follow.timers.rd) return;
  follow.timers.rd = setTimeout(() => {
    follow.timers.rd = null;
    if (!follow.on || !follow.path || follow.switching) return;
    const e = state.entries.find((x) => x.path === follow.path)
      || { path: follow.path, name: baseOf(follow.path), kind: kindFromName(follow.path), isDir: false };
    followRender(e, false);
  }, 300);
}
async function followRender(e, first) {
  if (!follow.on || follow.path !== e.path) return;
  const kind = e.kind || kindFromName(e.path);
  // 产物（二进制/压缩包/包内容）或服务端识别为不可预览的：不实时渲染，给一张干净的产物卡片
  if (isFollowArtifact(e.name) || !['text', 'image', 'video', 'audio', 'pdf'].includes(kind)) {
    return followArtifactCard(e);
  }
  if (kind === 'text') {
    if (first) followChrome(e);
    if (isHtmlName(e.name)) return liveHtml(e, first);
    if (isMdName(e.name) && window.marked && !window.__noMarked) return liveMd(e, first);
    return liveCode(e, first);
  }
  // 图片/视频/PDF 等：走常规预览，塞新鲜 mtime 破缓存，每次写入整个换新
  await openPreview({ ...e, mtime: Date.now() });
  if (follow.on && follow.path === e.path) followBadge(e);
}
// 跟随视图的外框：面板 + 标题徽标 + 动作条（不复用 openPreview，避免 md 被它转进编辑器）
function followChrome(e) {
  mona.disposeIfAny(); crepe.disposeIfAny(); imgEditState = null;
  showPreviewPanel();
  followBadge(e);
  renderPreviewActions(e);
  renderPreviewFoot(e);
  $('#preview-body').innerHTML = '<div class="cmdk-loading">加载中…</div>';
}
// 产物卡片：agent 编译/打包出来的成品，没法实时渲染，给一张「已生成」的交付态卡片，比「无法预览」有用得多
function followArtifactCard(e) {
  followChrome(e);
  const body = $('#preview-body');
  const real = state.entries.find((x) => x.path === e.path) || e;
  const sizeStr = real.size ? fmtSize(real.size) : '';
  body.innerHTML =
    `<div class="empty-state artifact-card">
      <div class="big">${iconSvg(real, 48)}</div>
      <div class="art-name">${escapeHtml(e.name)}</div>
      <div class="art-sub">agent 刚生成${sizeStr ? ' · ' + sizeStr : ''}</div>
      <div class="art-btns"><button class="ghost-btn" data-act="reveal">在访达显示</button><button class="ghost-btn" data-act="open">打开</button></div>
    </div>`;
  body.querySelector('[data-act="reveal"]').onclick = () => openWith(e.path, 'reveal');
  body.querySelector('[data-act="open"]').onclick = () => openFromPreview(e.path, 'default'); // ==== 二开: 产物卡打开本机应用后同步收起预览 ====
}
function followBadge(e) {
  const art = isFollowArtifact(e.name);
  const where = follow.label ? `<span class="live-where">${escapeHtml(follow.label)}</span>` : '';
  $('#preview-title').innerHTML = `<span class="live-badge${art ? ' done' : ''}"><i></i>${art ? '已生成' : '跟随中'}</span>${where}${escapeHtml(e.name)}`;
}
// ===== 阶段二「过程旁白」：结果是主视图，底部一行实时说 agent 此刻在干嘛 =====
// 工具调用动词 → 人话（Claude Code 2.x 工具行：「⏺ Update(file)」「⏺ Bash(cmd)」「⏺ Web Search(q)」…）
const ACTION_VERB = { Read: '读', Edit: '写', Update: '写', Write: '写', MultiEdit: '写', NotebookEdit: '写',
  Bash: '跑', Grep: '搜', Glob: '找', Search: '搜', Task: '子任务', TodoWrite: '理清单', Fetch: '抓取' };
// 从绑定终端的输出尾巴里捞最近一条「干了什么」。尽量稳健：认 ⏺/● 圆点工具行，认 Web Search，
// 都没有就看是不是在思考（页脚挂着 esc to interrupt）。提炼失败返回空串（旁白只显示文件侧）。
function latestAgentAction(s) {
  const txt = term.tailText(s, 40);
  if (!txt) return '';
  const lines = txt.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const ln = lines[i];
    let m = ln.match(/(?:web\s*search|websearch)[\s(:]+["“]?([^"”)\n]{1,40})/i);
    if (m) return '联网搜 ' + m[1].trim();
    m = ln.match(/[⏺●·]\s*([A-Z][A-Za-z]+)\s*\(([^)]*)\)/);
    if (m) {
      const verb = ACTION_VERB[m[1]] || m[1];
      let arg = (m[2] || '').trim().replace(/^["']|["']$/g, '');
      if (['读', '写'].includes(verb) && arg.includes('/')) arg = baseOf(arg);
      if (arg.length > 30) arg = arg.slice(0, 30) + '…';
      return arg ? `${verb} ${arg}` : verb;
    }
  }
  if (/esc to interrupt/i.test(txt)) return '思考中…';
  return '';
}
function renderFollowNarration() {
  const el = $('#follow-narration');
  if (!el) return;
  if (!follow.on) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  const s = follow.sid && typeof term !== 'undefined' ? term.sessions.find((x) => x.id === follow.sid) : null;
  const busy = !!(s && (s.status === 'busy' || Date.now() - (s.lastData || 0) < 8000));
  const action = s ? latestAgentAction(s) : '';
  // 结果已在主视图 + 标题徽标里；这条只说「过程」：优先 agent 的终端动作，
  // 没动作就退回「在写哪个文件」，agent 闲下来则报一句平静的收尾。
  let main, live = busy;
  if (busy && action) main = action;
  else if (busy && follow.path) main = (isFollowArtifact(baseOf(follow.path)) ? '生成 ' : '写 ') + baseOf(follow.path);
  else if (action && action !== '思考中…') main = action; // 刚停手，留住最后动作
  // 跟随已开但绑的终端还没写文件：明说「等待…」，别把旁白栏藏起来让用户以为跟随坏了（#30）
  else { main = follow.path ? '停在 ' + baseOf(follow.path) : (follow.label ? `等待「${follow.label}」写文件…` : '等待 agent 写文件…'); live = false; }
  if (!main) { el.classList.add('hidden'); return; }
  el.classList.remove('hidden');
  const lead = live ? 'agent 正在 ' : '';
  el.innerHTML = `<span class="fn-dot${live ? ' live' : ''}"></span>${escapeHtml(lead)}<span class="fn-term">${escapeHtml(main)}</span>`;
}
function startFollowNarration() { stopFollowNarration(); follow.timers.narr = setInterval(renderFollowNarration, 1200); renderFollowNarration(); }
function stopFollowNarration() { if (follow.timers.narr) { clearInterval(follow.timers.narr); follow.timers.narr = null; } const el = $('#follow-narration'); if (el) { el.classList.add('hidden'); el.innerHTML = ''; } }
// 找出新内容相对旧内容的变动行区间（首尾共同前后缀夹逼，够准且 O(n)）
function changedRange(oldStr, newStr) {
  const a = oldStr.split('\n'), b = newStr.split('\n');
  const min = Math.min(a.length, b.length);
  let s = 0;
  while (s < min && a[s] === b[s]) s++;
  let e1 = a.length - 1, e2 = b.length - 1;
  while (e1 >= s && e2 >= s && a[e1] === b[e2]) { e1--; e2--; }
  if (e2 < s) return { start: Math.min(s, b.length - 1), end: Math.min(s, b.length - 1) }; // 纯删除：指向删除位置
  return { start: s, end: e2 };
}
// 把 hljs 输出按行切开：跨行的 span 行尾闭合、下一行重开，每行都是闭合 HTML
function splitHighlighted(html) {
  const out = []; const open = []; let cur = ''; let last = 0; let m;
  const re = /<span[^>]*>|<\/span>|\n/g;
  while ((m = re.exec(html)) !== null) {
    cur += html.slice(last, m.index); last = re.lastIndex;
    if (m[0] === '\n') { out.push(cur + '</span>'.repeat(open.length)); cur = open.join(''); }
    else if (m[0] === '</span>') { if (open.length) { open.pop(); cur += '</span>'; } }
    else { open.push(m[0]); cur += m[0]; }
  }
  out.push(cur + html.slice(last));
  return out;
}
function highlightLines(content, ext) {
  if (window.hljs && !window.__noHljs && ext && window.hljs.getLanguage(ext)) {
    try { return splitHighlighted(window.hljs.highlight(content, { language: ext, ignoreIllegals: true }).value); }
    catch { /* 高亮失败退纯文本 */ }
  }
  return content.split('\n').map(escapeHtml);
}
// 代码实时流：每次写入重读全文，逐行渲染，本次改动的行闪一下并平滑滚过去
async function liveCode(e, first) {
  const data = await api('/api/read?path=' + encodeURIComponent(e.path));
  if (!follow.on || follow.path !== e.path) return; // 拉取期间已切走/停掉
  const body = $('#preview-body');
  if (data.error || data.tooLarge) {
    body.innerHTML = `<div class="empty-state">${escapeHtml(data.tooLarge ? '文件太大，跟随暂不渲染内容' : (data.error || '读取失败'))}</div>`;
    follow.lastContent = null;
    return;
  }
  const content = data.content || '';
  if (!first && content === follow.lastContent) return;
  const range = follow.lastContent == null ? null : changedRange(follow.lastContent, content);
  const lines = highlightLines(content, (data.ext || '').toLowerCase());
  let host = body.querySelector('.follow-code');
  if (!host) { body.innerHTML = '<pre class="follow-code"></pre>'; host = body.querySelector('.follow-code'); }
  host.innerHTML = lines.map((ln, i) =>
    `<div class="cl${range && i >= range.start && i <= range.end ? ' cl-new' : ''}">${ln}</div>`).join('');
  follow.lastContent = content;
  // 首次（不知道改了哪）滚到底——正被写的文件大概率在长尾巴；之后跟着改动行走
  const target = range ? host.children[Math.min(range.end, host.children.length - 1)] : host.lastElementChild;
  if (target) target.scrollIntoView({ block: 'center', behavior: first ? 'auto' : 'smooth' });
}
// md 实时渲染：变更在尾部就贴底滚动（agent 通常从上往下写），改中间则保持视口不跳
async function liveMd(e, first) {
  const data = await api('/api/read?path=' + encodeURIComponent(e.path));
  if (!follow.on || follow.path !== e.path) return;
  const body = $('#preview-body');
  if (data.error || data.tooLarge) return liveCode(e, first); // 复用其错误/超限展示
  const content = data.content || '';
  if (!first && content === follow.lastContent) return;
  const range = follow.lastContent == null ? null : changedRange(follow.lastContent, content);
  const nearEnd = !range || range.end >= content.split('\n').length - 4;
  const keep = body.scrollTop;
  body.innerHTML = '';
  body.appendChild(mdReadBody(content, e.path));
  follow.lastContent = content;
  if (nearEnd) body.scrollTo({ top: body.scrollHeight, behavior: first ? 'auto' : 'smooth' });
  else body.scrollTop = keep;
}
// html 实时网页：新 iframe 隐身加载、onload 后换掉旧的（双缓冲），白屏闪烁为零；
// 半截 html 浏览器本来就能渐进渲染，正好呈现「网页长出来」的过程
function liveHtml(e, first) {
  const body = $('#preview-body');
  let wrap = body.querySelector('.follow-html');
  if (first || !wrap) {
    body.innerHTML = `<div class="follow-html"><iframe class="iframe-preview" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals" src="${fsUrl(e.path, Date.now())}"></iframe></div>`;
    return;
  }
  if (follow.swapping) { follow.swapDirty = true; return; } // 正在换页，攒一次换完补刷
  follow.swapping = true;
  const next = document.createElement('iframe');
  next.className = 'iframe-preview follow-next';
  next.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups allow-modals'); // 与常规 html 预览同口径：经隔离端口给 same-origin（跨源于 App，接管不了）
  let swapped = false;
  const swap = () => {
    if (swapped) return;
    swapped = true;
    follow.swapping = false;
    if (!next.isConnected) return;
    if (!follow.on || follow.path !== e.path) { next.remove(); return; } // 换页途中跟随被停/切走：丢弃，别抢屏
    wrap.querySelectorAll('iframe').forEach((f) => { if (f !== next) f.remove(); });
    next.classList.remove('follow-next');
    if (follow.swapDirty) { follow.swapDirty = false; scheduleFollowRender(); }
  };
  next.onload = swap;
  setTimeout(swap, 2500); // onload 不来（死循环脚本等）也强制换，跟随不卡死
  next.src = fsUrl(e.path, Date.now());
  wrap.appendChild(next);
}

// WOW4 环境感知：完成时文件区荡开一圈大涟漪 + 极轻提示音（Web Audio 当场合成，无需音频文件）
function rippleFileArea() {
  const host = $('#content') || $('#file-area');
  if (!host) return;
  const rect = host.getBoundingClientRect();
  const r = document.createElement('div');
  r.className = 'area-ripple';
  r.style.left = (rect.left + rect.width / 2) + 'px';
  r.style.top = (rect.top + rect.height / 2) + 'px';
  document.body.appendChild(r);
  r.addEventListener('animationend', () => r.remove(), { once: true });
  setTimeout(() => r.remove(), 1400);
}
let _audioCtx = null;
function playChime(type) {
  if (state.muted) return;
  try {
    _audioCtx = _audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const ctx = _audioCtx; const now = ctx.currentTime;
    const notes = type === 'done' ? [659.25, 987.77] : [523.25]; // 完成是 E5→B5 上行小叮，其它单音
    notes.forEach((f, i) => {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      o.connect(g); g.connect(ctx.destination);
      const t = now + i * 0.11;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.11, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.4);
      o.start(t); o.stop(t + 0.45);
    });
  } catch { /* 音频不可用就算了 */ }
}

// WOW1 活的仪表盘：每次写入，让对应文件卡片当场荡开涟漪 + 弹一下 + 按热度发光，agent 写到哪光走到哪
function igniteCard(top, count) {
  const area = $('#file-area');
  if (!area || !state.cwd) return;
  const path = state.cwd.replace(/\/$/, '') + state.sep + top;
  const el = area.querySelector(`[data-path="${CSS.escape(path)}"]`);
  if (!el) return; // 卡片还没渲染（新文件首次出现），等 refresh 后由 renderFiles 接管发光
  el.style.setProperty('--heat', Math.min(1, 0.4 + count * 0.12).toFixed(2));
  el.classList.remove('live-edit'); void el.offsetWidth; el.classList.add('live-edit'); // 重新触发弹跳
  const host = el.querySelector('.icon') || el;
  const ripple = document.createElement('span');
  ripple.className = 'edit-ripple';
  host.appendChild(ripple);
  ripple.addEventListener('animationend', () => ripple.remove(), { once: true });
}

// pty 数据回流（全局一次）
if (window.fanboxPty) {
  window.fanboxPty.onData(({ id, data }) => { const s = term.sessions.find((x) => x.id === id); if (s) { s._lastOutputAt = Date.now(); s._outSeq = (s._outSeq || 0) + 1; s.xterm.write(data); term.markBusy(s); } });
  window.addEventListener('beforeunload', () => { term.persistTabs(); });
  window.fanboxPty.onExit(({ id }) => {
    const s = term.sessions.find((x) => x.id === id);
    if (s) {
      s.dead = true; s.status = 'dead';
      s.xterm.write('\r\n\x1b[90m[进程已退出 — 回车重开，或 ✕ 关闭]\x1b[0m\r\n');
      term.renderTabs();
      term.notify(s, '终端已退出', (s.title || 'shell') + ' 的进程结束了');
    }
  });
}
// 文件变化 → 自动刷新列表（看着 agent 干活）；编辑中不动预览，避免吞掉未保存内容
if (window.fanboxFs) {
  let rt = null, pvDirty = false;
  state.changed = new Map(); // 顶层名 → { count, files:Set, ts }
  let sweep = null;
  const scheduleSweep = () => {
    if (sweep) return;
    sweep = setInterval(() => {
      const now = Date.now(); let dirty = false;
      for (const [k, v] of state.changed) { if (now - v.ts > 4500) { state.changed.delete(k); dirty = true; } }
      if (!state.changed.size) { clearInterval(sweep); sweep = null; }
      if (dirty) renderFiles();
    }, 1000); // 单一清理定时器，避免大批量变更时堆积成千上万个 timer
  };
  window.fanboxFs.onChanged(({ dir, filename }) => {
    // 系统/构建噪声（~/Library 缓存、node_modules 等 macOS 后台不停写）直接丢弃：
    // 既不点亮卡片、不进收件箱，也不触发列表刷新——否则 Library 会永远显示「被修改」
    if (filename && isNoisyChange(filename)) return;
    // 自己刚打开的文件：macOS 写 lastuseddate 扩展属性触发的假变更，整条丢弃（不点卡、不进收件箱、不刷新）
    if (filename) {
      const abs = dir.replace(/\/$/, '') + '/' + String(filename);
      const t = selfOpened.get(abs);
      if (t) {
        if (Date.now() - t < 3000) return;
        selfOpened.delete(abs); // 过期条目顺手清掉，Map 不积垃圾
      }
    }
    // 记进会话级收件箱（跨所有监听目录，不止当前目录），供「变更」面板回看
    if (filename) recordChange(dir, String(filename));
    // 文件跟随：必须在「不是当前目录就 return」之前喂，跨目录改动才跟得上
    if (filename) followChange(dir, String(filename));
    // 打开中的 md 编辑器若对应的磁盘文件被外部（如 agent / 命令行）改了：未脏就静默重载，脏则不动（保存时 mtime 冲突保护会拦）
    if (filename && currentEditor) {
      const abs = dir.replace(/\/$/, '') + '/' + String(filename);
      if (abs === currentEditor.path && !currentEditor.isDirty()) currentEditor.reload();
    }
    if (dir !== state.cwd || state.recentMode) return;
    // 高亮被 agent 改动的项：递归监听下 src/foo.js 归到顶层 src，并累计计数 + 记子路径供 tooltip 定位
    if (filename) {
      const sub = String(filename);
      const top = sub.split('/')[0];
      let rec = state.changed.get(top);
      if (!rec) { rec = { count: 0, files: new Set(), ts: 0 }; state.changed.set(top, rec); }
      rec.count++; rec.ts = Date.now();
      if (rec.files.size < 8 && sub !== top) rec.files.add(sub);
      scheduleSweep();
      igniteCard(top, rec.count); // 当场点亮这张卡（不等 250ms 刷新）
    }
    if (!filename || dir.replace(/\/$/, '') + '/' + String(filename) === state.selected) pvDirty = true;
    clearTimeout(rt);
    rt = setTimeout(async () => {
      const needPv = pvDirty; pvDirty = false;
      await refresh();
      if (follow.on && follow.path && state.selected === follow.path) return; // 跟随有自己的实时渲染，别用 openPreview 顶掉（md 会被转进编辑器）
      if (needPv && state.selected && !$('#preview').classList.contains('hidden') && !$('#ed-host') && !imgEditState) {
        const e = state.entries.find((x) => x.path === state.selected) || (cockpitOn() ? cockpitPreview.activeFile() : null);
        if (e && (e.kind === 'text' || e.kind === 'image')) openPreview({ ...e, mtime: Date.now() });
      }
    }, 250);
  });
}

// ---------- 启动 ----------
// ---------- 侧栏悬停解释卡：比原生 title 更快出现、能排版，鼠标移开即散 ----------
function sideHoverCard(el, build) {
  let card = null;
  const hide = () => { if (card) { card.remove(); card = null; } };
  el.addEventListener('mouseenter', () => {
    hide();
    card = document.createElement('div');
    card.className = 'side-tip';
    card.innerHTML = build();
    document.body.appendChild(card);
    const r = el.getBoundingClientRect();
    let left = r.right + 10;
    if (left + card.offsetWidth > window.innerWidth - 8) left = Math.max(8, window.innerWidth - card.offsetWidth - 8);
    card.style.left = left + 'px';
    card.style.top = Math.max(8, Math.min(r.top, window.innerHeight - card.offsetHeight - 8)) + 'px';
  });
  el.addEventListener('mouseleave', hide);
  el.addEventListener('click', hide);
  window.addEventListener('blur', hide);
}

// ---------- 侧栏「离开电脑」：合盖继续干活 / 微信遥控不断线（macOS 桌面版专属）----------
const powerBar = {
  st: null,
  async init() {
    if (!window.fanboxPower) return; // 浏览器版 / 老 preload：整段不显示
    const st = await window.fanboxPower.state().catch(() => null);
    if (!st || st.platform !== 'darwin') return; // 禁休眠靠 pmset，仅 macOS
    this.st = st;
    $('#power-sec').classList.remove('hidden');
    $('#pw-lid').onclick = () => this.flip('lid');
    $('#pw-wechat').onclick = () => this.flip('wechat');
    sideHoverCard($('#pw-lid'), () => this.tipLid());
    sideHoverCard($('#pw-wechat'), () => this.tipWechat());
    window.fanboxPower.onChange((m) => { this.st = m; this.sync(); });
    this.sync();
  },
  async flip(kind) {
    const st = this.st || {};
    const on = !(kind === 'lid' ? st.lid : st.wechat);
    const r = await (kind === 'lid' ? window.fanboxPower.setLid(on) : window.fanboxPower.setWechat(on)).catch(() => null);
    if (r) { this.st = r; this.sync(); }
    if (r && r.ok) {
      if (kind === 'lid') toast(r.on ? '已开启 · agent 干活时合盖不休眠' : '已关闭 · 合盖照常休眠');
      else toast(r.on ? '已开启 · 微信连着时不休眠' : '已关闭 · 恢复正常休眠');
    } else if (r && r.error && r.error !== 'cancelled' && r.error !== 'setup-cancelled') toast('开启失败：' + r.error, true);
  },
  sync() {
    const st = this.st; if (!st) return;
    const row = (id, on, lit) => {
      const el = $(id); if (!el) return;
      el.querySelector('.pw-switch').classList.toggle('on', on);
      el.querySelector('.pw-dot').classList.toggle('lit', lit);
    };
    row('#pw-lid', !!st.lid, !!st.lidHolding);
    row('#pw-wechat', !!st.wechat, !!st.wechatHolding);
  },
  tipLid() {
    const st = this.st || {};
    let now;
    if (!st.lid) now = '现在：未开启，合盖照常休眠';
    else if (st.lidHolding) now = `现在：${st.terms} 个终端开着，agent 正在干活 → 生效中，合盖也不休眠`;
    else if (st.terms > 0) now = `现在：${st.terms} 个终端开着但都空闲 → 合盖照常休眠`;
    else now = '现在：没有终端会话 → 合盖照常休眠';
    return `<b>合盖继续干活</b>
      <p>翻箱盯着每个终端窗口的工作状态。开启后：只要检测到有 agent 正在干活，合上盖子 Mac 也不休眠，任务接着跑；所有终端都空闲约两分钟后，自动恢复正常休眠——不会让 Mac 一直不睡。</p>
      <p class="tip-note">合盖跑任务持续耗电发热，建议接电源。首次开启需输一次管理员密码（装一条仅限电源设置的免密规则）。</p>
      <p class="tip-state">${escapeHtml(now)}</p>`;
  },
  tipWechat() {
    const st = this.st || {};
    let now;
    if (!st.wechat) now = '现在：未开启，合盖照常休眠';
    else if (st.wechatHolding) now = '现在：微信已连接 → 生效中，合盖 / 息屏也不休眠';
    else now = '现在：微信未连接 → 暂不生效，连上后自动开始守护';
    return `<b>微信遥控不断线</b>
      <p>开启后，手机微信连着 ClawBot 期间，合盖 / 息屏也不休眠——人在外面也能一直用微信遥控本机的 Claude Code / Codex；微信断开自动恢复正常休眠。</p>
      <p class="tip-note">持续耗电发热，建议接电源。首次开启需输一次管理员密码（装一条仅限电源设置的免密规则）。</p>
      <p class="tip-state">${escapeHtml(now)}</p>`;
  },
};

// ---------- 版本号与版本历史：brand 旁小版本标，悬停看最新更新，点击看全部 ----------
const verInfo = {
  data: null,
  async init() {
    let d = null;
    try { d = await api('/api/changelog'); } catch { /* 服务端没这接口就不显示 */ }
    if (!d || !d.ok) return;
    this.data = d;
    const el = $('#ver-tag');
    el.textContent = 'v' + d.version;
    el.classList.remove('hidden');
    el.onclick = (ev) => { ev.stopPropagation(); this.showAll(); };
    sideHoverCard(el, () => this.tipHtml());
  },
  // Keep a Changelog 的英文分类词换成中文再渲染，用户不用猜 Added/Fixed 是啥
  md(body) {
    const zh = String(body || '')
      .replace(/^### Added$/gm, '### 新增')
      .replace(/^### Fixed$/gm, '### 修复')
      .replace(/^### Changed$/gm, '### 改进')
      .replace(/^### Removed$/gm, '### 移除')
      .replace(/^### Deprecated$/gm, '### 弃用')
      .replace(/^### Security$/gm, '### 安全');
    return window.marked ? mdHtml(zh) : '<pre>' + escapeHtml(zh) + '</pre>';
  },
  tipHtml() {
    const e = (this.data.entries || []).find((x) => x.version !== 'Unreleased' && x.body);
    if (!e) return '<b>版本历史</b><p class="tip-note">点击查看全部版本更新</p>';
    return `<b>v${escapeHtml(e.version)} 更新了什么</b><span class="tip-date">${escapeHtml(e.date || '')}</span>
      <div class="tip-md">${this.md(e.body)}</div>
      <p class="tip-note">点击版本号查看完整版本历史</p>`;
  },
  showAll() {
    const old = $('.clog-overlay'); if (old) old.remove();
    const entries = (this.data.entries || []).filter((e) => e.body);
    const cur = this.data.version;
    const ov = document.createElement('div');
    ov.className = 'input-overlay clog-overlay';
    ov.innerHTML = `<div class="input-dialog clog-dialog">
      <div class="input-title">版本历史<span class="clog-sub">最新在上</span></div>
      <div class="clog-body">${entries.map((e) => `
        <div class="clog-entry">
          <div class="clog-head">
            <span class="clog-ver">${e.version === 'Unreleased' ? '开发中 · 未发布' : 'v' + escapeHtml(e.version)}</span>
            ${e.date ? `<span class="clog-date">${escapeHtml(e.date)}</span>` : ''}
            ${e.version === cur ? '<span class="clog-curtag">当前版本</span>' : ''}
          </div>
          <div class="clog-md">${this.md(e.body)}</div>
        </div>`).join('') || '<div class="empty-state">还没有版本记录</div>'}</div></div>`;
    document.body.appendChild(ov);
    const onKey = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); close(); } };
    const close = () => { ov.remove(); document.removeEventListener('keydown', onKey, true); };
    ov.onclick = (ev) => { if (ev.target === ov) close(); };
    document.addEventListener('keydown', onKey, true);
    // 更新说明里的外链（GitHub、参考项目等）交给系统浏览器，别把 app 自己导航走
    ov.querySelector('.clog-body').addEventListener('click', (ev) => {
      const a = ev.target.closest('a'); if (!a) return;
      ev.preventDefault();
      const href = a.getAttribute('href') || '';
      if (/^https?:/.test(href)) { window.fanboxUpdate ? window.fanboxUpdate.open(href) : window.open(href, '_blank'); }
    });
  },
};

// ---------- 定时任务：到点自动开一个终端窗口跑 agent / 命令（侧栏入口 + 管理弹层）----------
const cronPanel = {
  data: null, editing: null, ov: null,
  WD: ['日', '一', '二', '三', '四', '五', '六'],
  async syncBadge() {
    try { this.data = await api('/api/cron'); } catch { return; }
    const n = (this.data.tasks || []).filter((t) => t.enabled).length;
    const el = $('#cron-count'); if (!el) return;
    el.textContent = n; el.classList.toggle('hidden', !n);
  },
  async show() {
    const old = $('.cron-overlay'); if (old) old.remove();
    const ov = this.ov = document.createElement('div');
    ov.className = 'input-overlay cron-overlay';
    ov.innerHTML = `<div class="input-dialog cron-dialog">
      <div class="input-title">定时任务<span class="cron-sub">到点自动开一个终端窗口干活</span></div>
      <div class="cron-body"><div class="cmdk-loading">读取任务中…</div></div></div>`;
    document.body.appendChild(ov);
    const onKey = (ev) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      if (this.editing != null) { this.editing = null; this.render(); } else this.close();
    };
    this.close = () => { ov.remove(); document.removeEventListener('keydown', onKey, true); this.ov = null; };
    ov.onclick = (ev) => { if (ev.target === ov) this.close(); };
    document.addEventListener('keydown', onKey, true);
    this.editing = null;
    await this.reload();
  },
  async reload() {
    try { this.data = await api('/api/cron'); } catch { this.data = { tasks: [] }; }
    if (this.ov) this.render();
    this.syncBadgeLocal();
  },
  syncBadgeLocal() {
    const n = ((this.data && this.data.tasks) || []).filter((t) => t.enabled).length;
    const el = $('#cron-count'); if (el) { el.textContent = n; el.classList.toggle('hidden', !n); }
  },
  agentLabel(t) { return t.agent === 'codex' ? 'Codex' : t.agent === 'shell' ? 'Shell' : 'Claude Code'; },
  schedLabel(s) {
    if (!s) return '';
    if (s.type === 'at') return '一次 · ' + this.fmtAbs(new Date(s.time).getTime());
    if (s.type === 'every') { const m = Number(s.minutes) || 0; return m % 60 === 0 ? `每 ${m / 60} 小时` : `每 ${m} 分钟`; }
    if (s.type === 'cron') {
      const p = String(s.expr || '').trim().split(/\s+/);
      if (p.length === 5) {
        const [mi, h, dom, mon, dow] = p;
        const hm = () => `${h}:${mi.padStart(2, '0')}`;
        if (/^\d+$/.test(mi) && /^\d+$/.test(h) && dom === '*' && mon === '*' && dow === '*') return `每天 ${hm()}`;
        if (/^\d+$/.test(mi) && /^\d+$/.test(h) && dom === '*' && mon === '*' && /^\d$/.test(dow)) return `每周${this.WD[+dow % 7]} ${hm()}`;
        if (/^\d+$/.test(mi) && h === '*' && dom === '*' && mon === '*' && dow === '*') return `每小时的第 ${+mi} 分钟`;
        if (/^\d+$/.test(mi) && /^\d+$/.test(h) && /^\d+$/.test(dom) && mon === '*' && dow === '*') return `每月 ${+dom} 日 ${hm()}`;
      }
      return 'cron · ' + s.expr;
    }
    return '';
  },
  fmtAbs(ms) {
    if (!ms || !isFinite(ms)) return '—';
    const d = new Date(ms); const now = new Date();
    const hm = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
    const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
    if (sameDay(d, now)) return `今天 ${hm}`;
    const tomorrow = new Date(now.getTime() + 86400000);
    if (sameDay(d, tomorrow)) return `明天 ${hm}`;
    return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
  },
  lastBadge(t) {
    const h = (t.history || [])[0];
    if (!h) return '';
    if (h.missed) return `<i class="cron-last warn">上次到点时 FanBox 没开着，跳过了</i>`;
    if (h.ok) return `<i class="cron-last ok">上次 ${fmtTime(h.t)} ✓</i>`;
    return `<i class="cron-last bad" title="${escapeHtml(h.error || '')}">上次失败 ✗</i>`;
  },
  render() {
    const body = this.ov.querySelector('.cron-body');
    if (this.editing != null) return this.renderForm(body);
    const d = this.data || {}; const tasks = d.tasks || [];
    body.innerHTML = `${d.desktop === false ? '<div class="cron-note">浏览器版只能管理任务；到点开窗执行需要 FanBox 桌面版开着</div>' : ''}
      <div class="cron-list">${tasks.map((t) => {
        const meta = `${this.schedLabel(t.schedule)} · ${this.agentLabel(t)} · ${baseOf(t.cwd || '') || '~'}${t.enabled && t.nextRun ? ` · 下次 ${this.fmtAbs(t.nextRun)}` : ''}`;
        return `
        <div class="cron-row ${t.enabled ? '' : 'off'}" data-id="${t.id}">
          <label class="pw-switch ${t.enabled ? 'on' : ''}" data-act="toggle" title="${t.enabled ? '停用（保留任务，不再到点执行）' : '启用'}"><i></i></label>
          <div class="cron-main">
            <div class="cron-name"><span class="cron-name-text" title="${escapeHtml(t.name)}">${escapeHtml(t.name)}</span>${t.createdBy === 'agent' ? '<i class="cron-src">agent 设的</i>' : ''}${t.full ? '<i class="cron-full" title="全自动：执行时跳过所有确认">全自动</i>' : ''}</div>
            <div class="cron-meta" title="${escapeHtml(meta)}">${escapeHtml(meta)} ${this.lastBadge(t)}</div>
          </div>
          <button class="cron-btn" data-act="run" title="立即执行一次（新开终端窗口）">▶</button>
          <button class="cron-btn" data-act="edit" title="编辑">编辑</button>
          <button class="cron-btn danger" data-act="del" title="删除">删除</button>
        </div>`;
      }).join('') || `<div class="empty-state">还没有定时任务<br><br><span class="usage-sub">点下方「新建」，或在终端里对 agent 说一句<br>「每天早上 9 点到写作目录整理灵感箱」</span></div>`}
      </div>
      <div class="cron-foot">
        <button class="cron-add" id="cron-new">＋ 新建定时任务</button>
        <span class="cron-hint">终端里的 agent 也能帮你设：白话说清「什么时候、去哪个目录、干什么」就行</span>
      </div>`;
    body.querySelector('#cron-new').onclick = () => { this.editing = {}; this.render(); };
    body.querySelectorAll('.cron-row').forEach((row) => {
      const t = tasks.find((x) => x.id === row.dataset.id);
      row.querySelector('[data-act=toggle]').onclick = async () => {
        const r = await apiPost('/api/cron/toggle', { id: t.id, enabled: !t.enabled });
        if (!r.ok) toast(r.error || '操作失败', true);
        this.reload();
      };
      row.querySelector('[data-act=run]').onclick = async () => {
        const r = await apiPost('/api/cron/run', { id: t.id });
        toast(r.ok ? '已开一个终端窗口执行' : (r.error || '执行失败'), !r.ok);
        this.reload();
      };
      row.querySelector('[data-act=edit]').onclick = () => { this.editing = t; this.render(); };
      const del = row.querySelector('[data-act=del]');
      del.onclick = async () => {
        if (!del.dataset.armed) { del.dataset.armed = '1'; del.textContent = '确认删除?'; setTimeout(() => { del.dataset.armed = ''; del.textContent = '删除'; }, 2500); return; }
        await apiPost('/api/cron/delete', { id: t.id });
        this.reload();
      };
    });
  },
  // 编辑表单：六种时间预设 → schedule 对象；保存前实时预告接下来 3 次执行
  presetOf(s) {
    if (!s || !s.type) return 'daily';
    if (s.type === 'at') return 'once';
    if (s.type === 'every') return 'every';
    const l = this.schedLabel(s);
    if (l.startsWith('每天')) return 'daily';
    if (l.startsWith('每周')) return 'weekly';
    if (l.startsWith('每小时')) return 'hourly';
    return 'cron';
  },
  renderForm(body) {
    const t = this.editing;
    const s = t.schedule || {};
    const p = String((s.expr || '')).trim().split(/\s+/);
    const pad = (n) => String(n).padStart(2, '0');
    const time0 = p.length === 5 && /^\d+$/.test(p[0]) && /^\d+$/.test(p[1]) ? `${pad(p[1])}:${pad(p[0])}` : '09:00';
    const preset = this.presetOf(s);
    body.innerHTML = `<div class="cron-form">
      <label class="cron-fl">想让它干什么<textarea id="cr-prompt" class="input-field" rows="3" placeholder="白话写就行，如：把灵感箱里的碎片整理进对应选题；Shell 模式则填要执行的命令">${escapeHtml(t.prompt || '')}</textarea></label>
      <div class="cron-grid">
        <label class="cron-fl">谁来干<select id="cr-agent" class="input-field">
          <option value="claude" ${t.agent === 'codex' || t.agent === 'shell' ? '' : 'selected'}>Claude Code</option>
          <option value="codex" ${t.agent === 'codex' ? 'selected' : ''}>Codex</option>
          <option value="shell" ${t.agent === 'shell' ? 'selected' : ''}>Shell 命令</option>
        </select></label>
        <label class="cron-fl">在哪个目录<input id="cr-cwd" class="input-field" value="${escapeHtml(t.cwd || state.cwd || state.home || '')}" /></label>
      </div>
      <label class="cron-check" id="cr-full-wrap"><input type="checkbox" id="cr-full" ${t.full ? 'checked' : ''} /> 全自动：跳过所有确认（无人值守时用，agent 会直接改文件、跑命令）</label>
      <div class="cron-grid">
        <label class="cron-fl">什么时候<select id="cr-preset" class="input-field">
          <option value="daily" ${preset === 'daily' ? 'selected' : ''}>每天</option>
          <option value="weekly" ${preset === 'weekly' ? 'selected' : ''}>每周</option>
          <option value="hourly" ${preset === 'hourly' ? 'selected' : ''}>每小时</option>
          <option value="every" ${preset === 'every' ? 'selected' : ''}>每隔一段时间</option>
          <option value="once" ${preset === 'once' ? 'selected' : ''}>某个时间点，一次</option>
          <option value="cron" ${preset === 'cron' ? 'selected' : ''}>cron 表达式</option>
        </select></label>
        <div class="cron-fl" id="cr-sched-fields"></div>
      </div>
      <div class="cron-preview" id="cr-preview"></div>
      <label class="cron-fl">名称（可不填）<input id="cr-name" class="input-field" value="${escapeHtml(t.name || '')}" placeholder="不填就取任务内容开头" /></label>
      <div class="cron-form-foot">
        <button class="cron-add" id="cr-save">保存</button>
        <button class="cron-btn" id="cr-cancel">取消</button>
      </div>
    </div>`;
    const fields = body.querySelector('#cr-sched-fields');
    const renderFields = (pr) => {
      if (pr === 'daily') fields.innerHTML = `<input type="time" id="cr-time" class="input-field" value="${time0}" />`;
      else if (pr === 'weekly') fields.innerHTML = `<span class="cron-inline"><select id="cr-dow" class="input-field">${this.WD.map((w, i) => `<option value="${i}" ${p[4] == i ? 'selected' : ''}>周${w}</option>`).join('')}</select><input type="time" id="cr-time" class="input-field" value="${time0}" /></span>`;
      else if (pr === 'hourly') fields.innerHTML = `<span class="cron-inline">第 <input type="number" id="cr-min" class="input-field" min="0" max="59" value="${/^\d+$/.test(p[0]) ? +p[0] : 0}" style="width:64px" /> 分钟</span>`;
      else if (pr === 'every') { const m = Number(s.minutes) || 120; fields.innerHTML = `<span class="cron-inline">每 <input type="number" id="cr-n" class="input-field" min="1" value="${m % 60 === 0 ? m / 60 : m}" style="width:64px" /> <select id="cr-unit" class="input-field"><option value="60" ${m % 60 === 0 ? 'selected' : ''}>小时</option><option value="1" ${m % 60 === 0 ? '' : 'selected'}>分钟</option></select></span>`; }
      else if (pr === 'once') { const v = s.time ? s.time.slice(0, 16) : ''; fields.innerHTML = `<input type="datetime-local" id="cr-at" class="input-field" value="${escapeHtml(v)}" />`; }
      else fields.innerHTML = `<input id="cr-expr" class="input-field" value="${escapeHtml(s.expr || '0 9 * * *')}" placeholder="分 时 日 月 周，如 30 8 * * 1-5" />`;
      fields.querySelectorAll('input,select').forEach((el) => { el.oninput = preview; el.onchange = preview; });
    };
    const buildSchedule = () => {
      const pr = body.querySelector('#cr-preset').value;
      const tm = () => { const [h, mi] = (body.querySelector('#cr-time').value || '9:00').split(':'); return { h: +h, mi: +mi }; };
      if (pr === 'daily') { const { h, mi } = tm(); return { type: 'cron', expr: `${mi} ${h} * * *` }; }
      if (pr === 'weekly') { const { h, mi } = tm(); return { type: 'cron', expr: `${mi} ${h} * * ${body.querySelector('#cr-dow').value}` }; }
      if (pr === 'hourly') return { type: 'cron', expr: `${+body.querySelector('#cr-min').value || 0} * * * *` };
      if (pr === 'every') return { type: 'every', minutes: Math.max(1, (+body.querySelector('#cr-n').value || 1) * (+body.querySelector('#cr-unit').value || 1)) };
      if (pr === 'once') return { type: 'at', time: body.querySelector('#cr-at').value };
      return { type: 'cron', expr: body.querySelector('#cr-expr').value };
    };
    let pvTimer = null;
    const preview = () => {
      clearTimeout(pvTimer);
      pvTimer = setTimeout(async () => {
        const el = body.querySelector('#cr-preview'); if (!el) return;
        const r = await apiPost('/api/cron/preview', { schedule: buildSchedule() }).catch(() => null);
        if (!r || !r.ok) { el.innerHTML = `<i class="bad-t">${escapeHtml((r && r.error) || '时间规则无法解析')}</i>`; return; }
        // 分隔用「 · 」：i18n 的 EN 模式按 · 拆段逐段翻，每个时间片段都能命中规则
        el.textContent = r.times.length ? '将执行于：' + r.times.map((x) => this.fmtAbs(x)).join(' · ') + (r.times.length > 1 ? ' · …' : '') : '不会再执行';
      }, 250);
    };
    body.querySelector('#cr-preset').onchange = () => { renderFields(body.querySelector('#cr-preset').value); preview(); };
    body.querySelector('#cr-agent').onchange = () => { body.querySelector('#cr-full-wrap').style.display = body.querySelector('#cr-agent').value === 'shell' ? 'none' : ''; };
    body.querySelector('#cr-agent').onchange();
    body.querySelector('#cr-cancel').onclick = () => { this.editing = null; this.render(); };
    body.querySelector('#cr-save').onclick = async () => {
      const payload = {
        id: t.id, name: body.querySelector('#cr-name').value, cwd: body.querySelector('#cr-cwd').value,
        agent: body.querySelector('#cr-agent').value, prompt: body.querySelector('#cr-prompt').value,
        full: body.querySelector('#cr-full').checked, schedule: buildSchedule(),
        enabled: t.enabled !== false,
      };
      const r = await apiPost('/api/cron/save', payload);
      if (!r.ok) { toast(r.error || '保存失败', true); return; }
      this.editing = null;
      toast('已保存');
      this.reload();
    };
    renderFields(preset);
    preview();
  },
};

// ==== 二开: win-agy —— 平台样式标记、单连接 SSE ~1s 实时变灯、唯一通知源、代次表同步与关窗刷盘 ====
function applyPlatformClasses() {
  const root = document.documentElement;
  if (isWinPlatform()) {
    root.classList.add('win32');
    const kbd = document.querySelector('#cmdk-trigger kbd');
    if (kbd) kbd.textContent = 'Ctrl+K';
    const sbBtn = $('#btn-sidebar');
    if (sbBtn) sbBtn.title = '折叠 / 展开侧栏 (Ctrl+B)';
  }
  root.classList.toggle('agy-only', isAgyOnly());
}

const agyAuthStatusMap = new Map(); // sid -> last authoritative status
function handleAgyAuthoritativeStatus(sid, nextStatus, info) {
  if (!sid) return;
  const prev = agyAuthStatusMap.get(sid);
  if (nextStatus) agyAuthStatusMap.set(sid, nextStatus);
  else agyAuthStatusMap.delete(sid);
  if (!prev || prev === nextStatus) return;
  const s = term.sessions.find((x) => !x.dead && (x.sessionAgent === 'agy' || x.sessionAgent === 'codex') && x.claudeSessionId === sid);
  if (!s) return;
  const agLabel = s.sessionAgent === 'codex' ? 'GPT (Codex)' : '反重力';
  const title = (info && (info.name || info.title)) || s.title || agLabel;
  if (nextStatus === 'waiting') {
    term.awaitGlow();
    playChime('ask');
    if (!document.hasFocus() || s.id !== term.active) {
      term.notify(s, '等待审批确认 · ' + title, term.lastReplyExcerpt(s) || `${agLabel} 正在等你确认操作`);
    }
  } else if (prev === 'running' && nextStatus === 'done') {
    rippleFileArea();
    term.awaitGlow();
    playChime('done');
    if (!document.hasFocus() || s.id !== term.active) {
      term.notify(s, '任务已完成 · ' + title, term.lastReplyExcerpt(s) || `${agLabel} 已完成当前轮次`);
    }
  }
}

let agySseHealthy = false;
let agySseSyncTimer = null;
function startAgySessionSse() {
  if (typeof EventSource === 'undefined' || startAgySessionSse._started) return;
  startAgySessionSse._started = true;
  const es = new EventSource('/api/session-events');
  es.onopen = () => { agySseHealthy = true; };
  es.onerror = () => { agySseHealthy = false; };
  es.onmessage = async (ev) => {
    agySseHealthy = true;
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (!msg) return;
    if (msg.type === 'sync') {
      clearTimeout(agySseSyncTimer);
      agySseSyncTimer = setTimeout(() => loadAgentProjects(), 150);
      return;
    }
    if (msg.type === 'dirty' && Array.isArray(msg.convIds) && msg.convIds.length) {
      try {
        const res = await api('/api/session-status-batch?ids=' + encodeURIComponent(msg.convIds.join(',')));
        if (!res || !res.ok || !res.items) return;
        let needFullSync = false;
        let touched = false;
        for (const [cid, item] of Object.entries(res.items)) {
          handleAgyAuthoritativeStatus(cid, item.open ? item.status : null, item);
          const cur = sessUI.projects.flatMap((p) => p.sessions).find((x) => x.id === cid);
          if (!cur) {
            if (!item.missing) needFullSync = true;
            continue;
          }
          if (cur.open !== item.open || cur.status !== item.status || cur.title !== item.title || cur.lastT !== item.lastT || cur.name !== item.name) {
            cur.open = item.open;
            cur.status = item.status;
            if (item.title) cur.title = item.title;
            if (item.name !== undefined) cur.name = item.name;
            if (item.lastT) cur.lastT = item.lastT;
            touched = true;
          }
        }
        if (needFullSync) {
          clearTimeout(agySseSyncTimer);
          agySseSyncTimer = setTimeout(() => loadAgentProjects(), 200);
        } else if (touched) {
          loadAgentProjects._sig = null;
          renderSessionNav();
          syncSessTabTitles();
          term.renderTabs();
          refreshSessionOpenState();
        }
      } catch { /* 静默等待 30s 兜底心跳 */ }
    }
  };
}

function wireWinAgyBridges() {
  if (wireWinAgyBridges._wired) return;
  wireWinAgyBridges._wired = true;
  // 1. 主进程权威代次表实时推送：精准绑定/换代接力/核销旧 SID（不经过 sessionAgent = null，零 WebGL 拆装）
  if (window.fanboxPty && typeof window.fanboxPty.onTabChanged === 'function') {
    window.fanboxPty.onTabChanged(({ tabId, sid, prevSid, agent, agyPid, agyCreatedAt, action } = {}) => {
      const s = term.sessions.find((x) => x.id === tabId && !x.dead);
      if (!s) return;
      if (action === 'unbind') {
        if (s.claudeSessionId === prevSid || !sid) {
          s.claudeSessionId = null;
          s.agyPid = 0;
          s.agyCreatedAt = '';
          s.title = baseOf(s.cwd || s.startDir || '') || 'shell';
        }
      } else if (sid) {
        s.claudeSessionId = sid;
        s.sessionAgent = agent || s.sessionAgent || 'agy';
        if (agyPid) s.agyPid = agyPid;
        if (agyCreatedAt) s.agyCreatedAt = agyCreatedAt;
        if (s.cwd && !s.claudeProj) s.claudeProj = s.cwd;
      }
      syncSessTabTitles();
      term.renderTabs();
      refreshSessionOpenState();
      term.persistTabs();
    });
  }
  // 2. 点击主进程 Windows 原生通知：按 sid / tabId 精准拉前台并切到对应活 Tab
  if (window.fanboxNotify && typeof window.fanboxNotify.onClicked === 'function') {
    window.fanboxNotify.onClicked(({ sid, tabId } = {}) => {
      const s = (sid && term.sessions.find((x) => !x.dead && x.claudeSessionId === sid))
        || (tabId && term.sessions.find((x) => !x.dead && x.id === tabId));
      if (s) {
        if ($('#terminal-panel').classList.contains('hidden')) term.open();
        term.activate(s.id);
        s.xterm.focus();
      }
    });
  }
  // 3. 响应主进程优雅退出前刷盘：落盘未保存编辑 + Tab 快照 + 定时任务快照
  if (window.fanboxWin && typeof window.fanboxWin.onBeforeQuitFlush === 'function') {
    window.fanboxWin.onBeforeQuitFlush(async ({ reqId } = {}) => {
      try {
        if (autosaveFlush) {
          const f = autosaveFlush;
          await Promise.race([f(), new Promise((r) => setTimeout(r, 1200))]);
        }
      } catch { /* */ }
      try { term.persistTabs(); } catch { /* */ }
      try { await Promise.race([term.syncSessionSchedules(), new Promise((r) => setTimeout(r, 800))]); } catch { /* */ }
      try { term.persistTabs(); } catch { /* */ }
      try { window.fanboxWin.sendFlushDone(reqId); } catch { /* */ }
    });
  }
}
// ==== /二开: win-agy ====

async function init() {
  term._booting = true; // 启动恢复完成前禁止早到的 loadAgentProjects/renderTabs 把旧 fb_term_tabs 覆写成空
  // 桌面 app：标记 body，给顶部交通灯留位、顶部可拖拽
  if (window.fanboxEnv && window.fanboxEnv.isDesktopApp) document.documentElement.classList.add('desktop');
  applyPlatformClasses();
  wireWinAgyBridges();
  try { window.fanboxWin?.trafficLights(true); } catch { /* 重载后兜底恢复系统按钮，防上次全屏藏了没显回来 */ }
  applyTheme(state.theme, false);
  if (state.sidebarCollapsed) { $('#app').classList.add('sidebar-collapsed'); $('#btn-sidebar')?.classList.add('on'); }
  applyLayout();
  term.applyDock(); // 初始就给 #main-body 设好 dock 类，决定预览/文件管理方向
  bindEvents();
  bindResizer();
  bindSidebarResizer();
  bindSelectionToTerminal();
  enableTooltips();
  // md 里直接引用本地文件路径的图片，按页面 URL 解析必 404：加载失败时解析成绝对路径兜底显示。
  // 文档源码保持干净的文件路径，预览和 Crepe 里都能看图。
  // 兜底目标是缩略图端点，不是 /fs/ 原图——富文本编辑器里每一张图都走这条兜底，
  // 而 Crepe 的 image-block 是组件化 NodeView，重排/改属性会把整个 DOM 换掉，
  // fsStage 标记随之消失、这条兜底会反复重跑。指向原图 = 每次都重新解码一张全尺寸位图
  // （一张手机照片 48MB），指向缩略图 = 同一个 URL 命中浏览器缓存，几乎零成本。
  // 能安全缩的才缩：gif 缩了会变静态，svg 是矢量，这两类仍走 /fs/ 原图
  $('#preview-body').addEventListener('error', (ev) => {
    const img = ev.target;
    if (!(img instanceof HTMLImageElement)) return;
    const stage = img.dataset.fsStage || '';
    if (stage === 'fs') return; // 原图这一跳都失败了，没有下一手，让它裂着
    const src = decodeURI(img.getAttribute('src') || '');
    // 缩略图那一跳失败（sips 不认这个文件等）→ 退回原图再试一次，别让它当场裂掉
    if (stage === 'thumb') {
      const abs0 = img.dataset.fsAbs || '';
      if (!abs0) return;
      img.dataset.fsStage = 'fs';
      img.src = isWinPlatform() ? ('/api/raw?path=' + encodeURIComponent(abs0)) : toFsUrlPath(abs0);
      return;
    }
    if (/^(https?:|data:|blob:)/.test(src) || src.startsWith('/api/') || src.startsWith('/fs/')) return;
    let abs = src;
    if (!isAbsPath(abs)) {
      const baseDir = dirOf(state.selected || '');
      abs = normPath(baseDir + '/' + abs);
    } else {
      abs = normPath(abs);
    }
    img.dataset.fsAbs = abs;
    if (canThumb(abs)) { img.dataset.fsStage = 'thumb'; img.src = thumbUrl(abs, displayImgWidth()); }
    else { img.dataset.fsStage = 'fs'; img.src = isWinPlatform() ? ('/api/raw?path=' + encodeURIComponent(abs)) : toFsUrlPath(abs); }
  }, true);
  document.querySelectorAll('#theme-switch .theme-seg button').forEach((b) => { b.onclick = () => applyTheme(b.dataset.skin); });
  await loadRoots();
  await loadFavorites();
  if (!isAgyOnly()) powerBar.init();
  verInfo.init();
  if (typeof termSearch !== 'undefined') termSearch.init();
  if (!isAgyOnly()) cronPanel.syncBadge();
  loadAgentProjects().then(() => {
    // 种子化权威状态表，避免首次加载误触发完成响铃
    sessUI.projects.forEach((p) => p.sessions.forEach((s) => {
      if ((s.agent === 'agy' || s.agent === 'codex') && s.open && s.status) agyAuthStatusMap.set(s.id, s.status);
    }));
  });
  startAgySessionSse();
  // SSE 健康时降频为 30s 兜底心跳；SSE 断开时自动走 15s 轮询保底
  let _pollTick = 0;
  setInterval(() => {
    _pollTick++;
    if (!agySseHealthy || _pollTick % 2 === 0) loadAgentProjects();
  }, 15000);
  setInterval(checkSessionTabsAlive, 20000);
  // 回到上次浏览的目录（目录已不存在则退回主目录）
  const lastDir = localStorage.getItem('fb_last_cwd');
  await navigate(lastDir || state.home, false);
  if (!state.cwd) await navigate(state.home, false);
  // 恢复上次终端开合与标签布局（几个标签、各在哪个目录、谁在前台；进程不复活）。
  // 首次安装没有任何记录 → 默认打开：侧栏 + 文件区 + 终端的三栏就是 FanBox 的本来形态
  // ==== 二开: cockpit ==== 驾驶舱模式下终端是主体，无视 fb_term_open=0 也要打开
  try {
    if (term.available() && (cockpitOn() || localStorage.getItem('fb_term_open') !== '0')) {
      let saved = null;
      try { saved = JSON.parse(localStorage.getItem('fb_term_tabs') || 'null'); } catch { /* */ }
      if (saved && Array.isArray(saved.tabs) && saved.tabs.length) {
        term._booting = false;
        await term.restore(saved);
      } else if (cockpitOn() && saved && Array.isArray(saved.tabs) && saved.tabs.length === 0) {
        term._booting = false;
        $('#terminal-panel').classList.remove('hidden');
        $('#terminal-resizer').classList.remove('hidden');
        term.applyDock();
        $('#btn-terminal').classList.add('active');
        cockpitPreview.sync(null);
        term.renderTabs();
      } else {
        term._booting = false;
        term.open();
      }
    }
  } finally {
    term._booting = false;
  }
  maybeShowGuide();
  bindUpdateNotice();
}
// 新版本提示：主进程查到 GitHub 有新 Release 时右下角弹胶囊，引导去下载页（不强更不打扰）
function bindUpdateNotice() {
  if (!window.fanboxUpdate) return;
  const show = ({ version, url }) => {
    if (localStorage.getItem('fb_skip_ver') === version || document.querySelector('.update-pill')) return;
    const bar = document.createElement('div');
    bar.className = 'update-pill';
    const canDl = typeof window.fanboxUpdate.download === 'function'; // 老 preload 没这桥，降级只留发布页
    bar.innerHTML = `<span class="up-msg">新版本 v${escapeHtml(version)} 已发布</span>`
      + (canDl ? '<button class="up-go up-dl">下载更新</button><button class="up-page">发布页</button>' : '<button class="up-go">去下载</button>')
      + '<button class="up-x" title="这个版本不再提醒">✕</button>';
    document.body.appendChild(bar);
    // #26 一键下载：主进程按当前架构下对应 dmg 到 ~/Downloads 并打开挂载，拖一下完成更新
    const dl = bar.querySelector('.up-dl');
    if (dl) {
      dl.onclick = async () => {
        dl.disabled = true; dl.textContent = '下载中…';
        const r = await window.fanboxUpdate.download(version).catch(() => ({ ok: false }));
        if (r && r.ok) { bar.querySelector('.up-msg').textContent = '已下载并打开 dmg，拖进 Applications 完成更新'; dl.remove(); }
        else {
          dl.disabled = false; dl.textContent = '下载更新';
          // no-asset：这个 Release 没发当前架构的 dmg，主进程已经把发布页开出来了
          toast(r && r.error === 'no-asset' ? `这个版本没有 ${r.arch} 安装包，已打开发布页` : '下载失败，去发布页手动下吧', true);
        }
      };
      if (window.fanboxUpdate.onProgress) window.fanboxUpdate.onProgress((m) => {
        if (m.state === 'downloading' && dl.disabled) dl.textContent = m.pct >= 0 ? `下载中 ${m.pct}%` : '下载中…';
      });
      bar.querySelector('.up-page').onclick = () => window.fanboxUpdate.open(url);
    } else {
      bar.querySelector('.up-go').onclick = () => { window.fanboxUpdate.open(url); bar.remove(); };
    }
    bar.querySelector('.up-x').onclick = () => { localStorage.setItem('fb_skip_ver', version); bar.remove(); };
  };
  window.fanboxUpdate.onAvailable(show);
  // 主进程启动 6 秒就推送，init 加载大目录时这里可能还没注册监听——补拉一次，错过的推送不丢
  if (window.fanboxUpdate.get) window.fanboxUpdate.get().then((m) => { if (m) show(m); }).catch(() => {});
}

// 终端渲染器诊断开关：fbWebgl(false) 关 WebGL 用 DOM renderer 排查 CJK 残影，fbWebgl(true) 恢复。
// 与设置面板「WebGL 加速渲染」同一逻辑，对所有已开标签立即生效
window.fbWebgl = (on) => { term.setWebgl(!!on); console.log('[fanbox] WebGL ' + (on ? '已开启' : '已关闭（DOM renderer 兼容渲染）') + '，已对所有终端标签生效'); return !!on; };

// ==== 二开: cockpit —— 驾驶舱布局开关 + 按 tab 隔离的终端右侧文件预览 ====
// 左侧栏 + 右侧工作台（顶栏 .term-head 统领下方 #term-body = 左 #xterm-host + 右 #preview）。
// 每个终端 tab 独立持有 s.cockpitFile：切 tab 时终端与右侧文件区整体切换，互不串会话；
// 控制台 fbCockpit(false) 随时把 #preview 迁回 #filemgmt 恢复原版三栏。
const cockpitPreview = {
  _seq: 0,
  _switching: false,
  _shownPath: '',
  _transientDocked: false,
  entryOf(filePath, srvEntry) {
    const name = baseOf(filePath);
    const ex = (name.includes('.') ? name.split('.').pop() : '').toLowerCase();
    // 补上服务端 TEXT_EXT 未列的常见纯文本后缀（如 jsonl / lock）
    if (srvEntry && srvEntry.path) {
      if (srvEntry.kind === 'other' && ['xlsx', 'xls', 'docx', 'doc', 'pptx', 'ppt'].includes(ex)) return { ...srvEntry, kind: 'office' };
      if (srvEntry.kind === 'other' && ['jsonl', 'ndjson', 'lock', 'gitignore', 'npmrc', 'nvmrc'].includes(ex)) return { ...srvEntry, kind: 'text' };
      return srvEntry;
    }
    let kind = 'other';
    if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif', 'heic', 'heif', 'tiff', 'tif'].includes(ex)) kind = 'image';
    else if (['mp4', 'webm', 'mov', 'm4v', 'ogv'].includes(ex)) kind = 'video';
    else if (['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac'].includes(ex)) kind = 'audio';
    else if (ex === 'pdf') kind = 'pdf';
    else if (['xlsx', 'xls', 'docx', 'doc', 'pptx', 'ppt'].includes(ex)) kind = 'office';
    else if (ARCHIVE_EXT.has(ex)) kind = 'archive';
    else if (['txt', 'md', 'markdown', 'js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'json', 'json5', 'jsonl', 'ndjson', 'html', 'htm', 'css', 'scss', 'less', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'swift', 'c', 'h', 'cpp', 'hpp', 'cc', 'm', 'mm', 'sh', 'bash', 'zsh', 'fish', 'sql', 'yml', 'yaml', 'toml', 'ini', 'env', 'conf', 'xml', 'vue', 'astro', 'php', 'lua', 'r', 'dart', 'gradle', 'properties', 'gitignore', 'dockerfile', 'makefile', 'log', 'lock', 'csv', 'tsv', 'gql', 'graphql', 'prisma', 'plist', 'tex', 'rtf', 'srt', 'vtt', 'ass'].includes(ex) || /^(dockerfile|makefile|readme|license|\.[a-z]+rc)$/i.test(name)) kind = 'text';
    return { name, path: filePath, isDir: false, kind, size: 0, mtime: Date.now() };
  },
  activeFile() {
    const s = term.sessions.find((x) => x.id === term.active);
    return (s && s.cockpitFile) || null;
  },
  async sync(targetSess) {
    const seq = ++this._seq;
    await guardDirty();
    if (seq !== this._seq) return;
    const want = targetSess && !targetSess.dead ? targetSess.cockpitFile : null;
    if (!want) {
      const tb = document.getElementById('term-body');
      const wasDocked = cockpitOn() && !!(tb && !tb.classList.contains('pv-overlay'));
      mona.disposeIfAny(); crepe.disposeIfAny(); imgEditState = null;
      if (previewMax) setPreviewMax(false);
      $('#preview').classList.add('hidden');
      $('#preview-resizer').classList.add('hidden');
      $('#preview-body').innerHTML = '';
      $('#preview-title').textContent = '';
      $('#preview-actions').innerHTML = '';
      $('#preview-foot').innerHTML = '';
      state.selected = null;
      this._transientDocked = false;
      this._shownPath = '';
      if (tb) tb.classList.add('pv-overlay');
      if (!cockpitOn() || wasDocked) term.fitActive(); // ==== 二开: 仅从已 pin 并排预览切走时重算终端列宽，浮层零重排 ====
      return;
    }
    this._transientDocked = !!want._docked;
    if (!$('#preview').classList.contains('hidden') && this._shownPath === want.path) {
      const tb = document.getElementById('term-body');
      const wasDocked = !!(tb && !tb.classList.contains('pv-overlay'));
      if (wasDocked !== !!want._docked) applyCockpitPreviewMode(true);
      return;
    }
    this._switching = true;
    this._shownPath = want.path;
    try {
      await openPreview({ ...want, mtime: Date.now() });
    } finally {
      this._switching = false;
    }
    if (targetSess && term.active === targetSess.id) {
      setTimeout(() => { try { targetSess.xterm.focus(); } catch { /* */ } }, 10);
    }
  },
};

// ==== 二开: office —— Office 三件套（Excel 多 Sheet 表格 / Word 富文本含内嵌图 / PPT 原版 PDF·卡片流）前端渲染 ====
async function renderOfficePreview(e) {
  const body = $('#preview-body');
  const isPpt = /\.(pptx|ppt)$/i.test(e.name);
  if (isPpt) body.innerHTML = '<div class="cmdk-loading">正在渲染幻灯片排版…</div>';
  let d;
  try { d = await api('/api/office?path=' + encodeURIComponent(e.path)); }
  catch (err) { d = { ok: false, error: err && err.message }; }
  if (state.selected !== e.path) return; // 异步等待期间已切走
  if (!d || !d.ok) {
    body.innerHTML = `<div class="empty-state"><div class="big">${iconSvg(e, 48)}</div>${escapeHtml((d && d.error) || '无法原地预览，请点右上角「打开」查看')}<br><br>${fmtSize(e.size)}</div>`;
    return;
  }
  const baseMeta = (extra = '') => `<div class="preview-meta"><span>${escapeHtml(d.ext || '')}</span><span>${fmtSize(d.size || e.size)}</span>${extra}<span>${fmtTime(d.mtime || e.mtime)}</span></div>`;
  if (d.sub === 'pdf' && d.pdfUrl) {
    body.innerHTML = `<iframe class="iframe-preview" src="${d.pdfUrl}"></iframe>`;
    return;
  }
  if (d.sub === 'doc') {
    const safeHtml = window.DOMPurify ? window.DOMPurify.sanitize(d.html || '', MD_PURIFY) : (d.html || '');
    body.innerHTML = baseMeta() + `<div class="md-body office-doc">${safeHtml}</div>`;
    body.querySelectorAll('.office-doc img').forEach((im) => {
      im.style.cursor = 'zoom-in';
      im.onclick = () => {
        const ov = document.createElement('div'); ov.className = 'lightbox';
        ov.innerHTML = `<img src="${im.src}"><div class="lb-hint">点击空白处关闭 · 滚轮缩放</div>`;
        let sc = 1; const big = ov.querySelector('img');
        ov.onclick = (ev) => { if (ev.target === ov) ov.remove(); };
        ov.onwheel = (ev) => { ev.preventDefault(); sc = Math.min(8, Math.max(0.2, sc - ev.deltaY * 0.002)); big.style.transform = `scale(${sc})`; };
        document.body.appendChild(ov);
      };
    });
    return;
  }
  if (d.sub === 'sheet') {
    const sheets = d.sheets || [];
    if (!sheets.length) { body.innerHTML = baseMeta() + '<div class="empty-state">工作簿为空</div>'; return; }
    let curIdx = Math.max(0, sheets.findIndex((s) => s.rows && s.rows.length));
    const paint = () => {
      const sh = sheets[curIdx] || sheets[0];
      const rowInfo = `<span>${sh.truncated ? `前 ${sh.rows.length} / 共 ${sh.totalRows} 行` : `${sh.totalRows} 行`}</span>`;
      const tabsHtml = sheets.length > 1
        ? `<div class="office-tabs">${sheets.map((s, i) => `<button class="office-tab${i === curIdx ? ' active' : ''}" data-idx="${i}">${escapeHtml(s.name)}<i>${s.totalRows}</i></button>`).join('')}</div>`
        : '';
      let tbl = '<div class="empty-state">此工作表为空</div>';
      if (sh.rows && sh.rows.length) {
        tbl = '<div class="csv-wrap office-sheet-wrap"><table class="csv-table"><thead><tr>'
          + sh.rows[0].map((c) => `<th>${escapeHtml(c)}</th>`).join('')
          + '</tr></thead><tbody>'
          + sh.rows.slice(1).map((r) => '<tr>' + r.map((c) => `<td>${escapeHtml(c)}</td>`).join('') + '</tr>').join('')
          + '</tbody></table></div>';
      }
      body.innerHTML = baseMeta(rowInfo) + tabsHtml + tbl;
      body.querySelectorAll('.office-tab').forEach((btn) => {
        btn.onclick = () => { curIdx = Number(btn.dataset.idx) || 0; paint(); };
      });
    };
    paint();
    return;
  }
  if (d.sub === 'slides') {
    const slides = d.slides || [];
    if (!slides.length) { body.innerHTML = baseMeta() + '<div class="empty-state">未提取到幻灯片内容</div>'; return; }
    body.innerHTML = baseMeta(`<span>${slides.length} 页幻灯片</span>`) + `<div class="office-slides">${slides.map((sl) => {
      const [head, ...rest] = sl.paras || [];
      return `<section class="office-slide">
        <div class="office-slide-no">${String(sl.index).padStart(2, '0')} / ${slides.length}</div>
        ${head ? `<h3 class="office-slide-title">${escapeHtml(head)}</h3>` : ''}
        ${rest.map((p) => `<p>${escapeHtml(p)}</p>`).join('')}
        ${(sl.images || []).length ? `<div class="office-slide-imgs">${sl.images.map((u) => `<img src="${u}" alt="">`).join('')}</div>` : ''}
      </section>`;
    }).join('')}</div>`;
  }
}
try { localStorage.removeItem('fb_cockpit_pv_dock'); } catch { /* 清理历史全局持久化残留 */ }
function cockpitOn() { return localStorage.getItem('fb_cockpit') !== '0'; }
// ==== 二开: 右侧预览 pin 仅当次打开生效（不存 localStorage、不跨 tab、关闭即复位悬浮）====
function cockpitPreviewDocked() {
  if (!cockpitOn() || $('#preview')?.classList.contains('hidden')) return false;
  const f = cockpitPreview.activeFile();
  return f ? !!f._docked : !!cockpitPreview._transientDocked;
}
function setCockpitPreviewDocked(on) {
  const v = !!on;
  const f = cockpitPreview.activeFile();
  if (f) f._docked = v;
  cockpitPreview._transientDocked = v;
}
function cockpitPreviewOverlay() { return cockpitOn() && !cockpitPreviewDocked(); }
function applyCockpitPreviewMode(refit) {
  const tb = document.getElementById('term-body');
  const docked = cockpitPreviewDocked();
  if (tb) tb.classList.toggle('pv-overlay', cockpitOn() && !docked);
  const btn = $('#preview-dockbtn');
  if (btn) {
    btn.classList.toggle('on', docked);
    btn.dataset.tip = docked ? '取消固定（切回浮层覆盖，不挤终端）' : '单次固定并排（关闭预览后自动恢复浮层）';
  }
  applyPreviewSize();
  if (refit) term.fitActive();
}
function toggleCockpitPreviewDock() {
  const next = !cockpitPreviewDocked();
  setCockpitPreviewDocked(next);
  applyCockpitPreviewMode(true);
  toast(next ? '本次预览已固定并排（关闭后恢复悬浮）' : '已切回浮层覆盖');
}
function applyCockpit(on) {
  document.getElementById('app').classList.toggle('cockpit', on);
  let tb = document.getElementById('term-body');
  const pv = $('#preview'), pvr = $('#preview-resizer');
  if (on) {
    if (!tb) {
      tb = document.createElement('div');
      tb.id = 'term-body';
      const host = $('#xterm-host');
      host.parentNode.insertBefore(tb, host);
      tb.appendChild(host);
    }
    tb.classList.toggle('pv-overlay', !cockpitPreviewDocked());
    if (pvr && pv && pvr.parentNode !== tb) tb.append(pvr, pv);
    if (term.available() && $('#terminal-panel').classList.contains('hidden') && term.sessions.length) term.open();
    cockpitPreview.sync(term.sessions.find((x) => x.id === term.active));
  } else if (tb) {
    const fm = $('#filemgmt');
    if (fm && pvr && pv && pvr.parentNode !== fm) fm.append(pvr, pv);
    applyPreviewSize();
  }
  try { term.fitActive(); } catch { /* 终端还没起来 */ }
}
window.fbCockpit = (on) => {
  localStorage.setItem('fb_cockpit', on ? '1' : '0');
  applyCockpit(!!on);
  console.log('[fanbox] 驾驶舱布局' + (on ? '已开启' : '已关闭（恢复原版三栏）'));
  return !!on;
};
applyCockpit(cockpitOn()); // 顶层立即生效，早于 init 的异步流程，不闪原版布局
try { term.applyBg(); } catch { /* 皮肤垫图：启动即恢复（还没开终端也只是给 host 设背景，无副作用） */ }

// Agent 控制接口（/api/agent/*）的渲染侧配合：应 main 之邀开新终端 tab + 给被控 tab 闪 ⚡
if (window.fanboxAgentCtl) {
  window.fanboxAgentCtl.onCreate(async ({ reqId, cwd }) => {
    try {
      if ($('#terminal-panel').classList.contains('hidden')) term.open();
      const sess = await term.newTab(cwd || undefined);
      window.fanboxAgentCtl.created({ reqId, ok: !!(sess && sess.id), id: sess && sess.id });
    } catch (e) { window.fanboxAgentCtl.created({ reqId, ok: false, error: String(e && e.message || e) }); }
  });
  window.fanboxAgentCtl.onTouch(({ id }) => {
    const s = term.sessions.find((x) => x.id === id);
    if (!s) return;
    s.agentTouch = Date.now();
    term.renderTabs();
    setTimeout(() => term.renderTabs(), 8200); // 标记过期后重画抹掉
  });
}

init();
