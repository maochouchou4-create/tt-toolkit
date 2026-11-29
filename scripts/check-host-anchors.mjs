#!/usr/bin/env node
/**
 * host 声明锚点门。
 *
 * 职责：src/types/sillytavern.d.ts 的每条 export 声明必须带 hostAnchor
 * 锚点注释（宿主源码文件 + 声明全文片段）；本脚本解析全部锚点，把宿主
 * checkout 对应文件整体规范化空白后查找片段。片段找不到（API 被删、改名、
 * 参数增减、默认值改动）、宿主文件缺失、声明缺锚点、宿主版本与 d.ts 的
 * @hostVerified 戳不等 → exit 1。
 *
 * 锚点格式（写在声明上方的 doc 注释内，一条声明可带多条）：
 *   @hostAnchor <宿主内相对路径> <片段文本>
 * 片段＝从 export/class 到签名收口 `{` 的完整声明（多行签名压成一行，
 * 比对时两侧空白都归一）。不记行号：行号锁把「文件动了」当成「API 动了」，
 * 宿主每次升级都红一片、人只重钉数字不看代码；真正该红的签名改动它反而
 * 看不见（只锁首行）。片段在宿主文件里出现多处只提示不红。
 *
 * 宿主升级提醒由 @hostVerified 戳承接：d.ts 头部记最近一次核对的宿主版本，
 * 与宿主 package.json 的 version 不等即红一次——重核声明面后改戳。
 *
 * 注意：宿主 checkout 路径是本机专属常量——该门依赖本机存在的
 * TauriTavern 源码 checkout，其他机器跑此脚本会明确报错（不静默跳过）。
 */

import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DTS_PATH = join(ROOT, 'src', 'types', 'sillytavern.d.ts');
// 本机专属：TauriTavern 源码 checkout（工作区 repos 树）；版本戳比对读其 package.json
const HOST_SRC_ROOT = 'D:\\code\\repos\\TauriTavern\\src';
const HOST_PACKAGE = join(dirname(HOST_SRC_ROOT), 'package.json');

const problems = [];
const notes = [];

function fail(message) {
    console.error(`[check-host-anchors] FAIL: ${message}`);
    process.exit(1);
}

if (!existsSync(HOST_SRC_ROOT)) {
    fail(`宿主源码 checkout 不存在：${HOST_SRC_ROOT}（本门为本机专属检查，无该路径的机器不可跳过）`);
}
if (!existsSync(DTS_PATH)) {
    fail(`声明文件不存在：${DTS_PATH}`);
}

// ---- 解析：锚点逐条收集 + export 声明覆盖检查 -----------------------------

const EXPORT_RE = /^\s*export\b/;
const COMMENT_LINE_RE = /^\s*(?:\/\*\*|\*[^/]*|\*|\/\/)/;

const dtsText = readFileSync(DTS_PATH, 'utf8');
const dtsLines = dtsText.split(/\r?\n/);

function norm(text) {
    return text.replace(/\s+/g, ' ').trim();
}

function anchorsInLine(line) {
    // 锚点独占一行（一条声明可带多条锚点行）；文件名后不接受行号（见头注释）
    const ANCHOR_LINE_RE = /@hostAnchor\s+([^\s:]+)\s+(.+?)(?:\*\/)?\s*$/g;
    const found = [];
    let m;
    while ((m = ANCHOR_LINE_RE.exec(line)) !== null) {
        found.push({ file: m[1], fragment: m[2] });
    }
    return found;
}

const anchors = [];
for (let i = 0; i < dtsLines.length; i++) {
    for (const a of anchorsInLine(dtsLines[i])) {
        anchors.push({ ...a, dtsLine: i + 1 });
    }
}

// 覆盖检查：每条 export 声明上方的连续注释块内必须至少一条锚点
for (let i = 0; i < dtsLines.length; i++) {
    if (!EXPORT_RE.test(dtsLines[i])) continue;
    let found = false;
    let j = i - 1;
    // 向上走连续的注释行与空行（doc 注释紧邻声明）
    while (j >= 0 && (COMMENT_LINE_RE.test(dtsLines[j]) || dtsLines[j].trim() === '')) {
        if (anchorsInLine(dtsLines[j]).length > 0) found = true;
        j--;
    }
    if (!found) {
        problems.push(`声明缺 hostAnchor 锚点：sillytavern.d.ts:${i + 1} ${dtsLines[i].trim()}`);
    }
}

// ---- 比对：宿主文件整体归一后查找片段 --------------------------------------

const hostTextCache = new Map();

function readHostText(file) {
    if (!hostTextCache.has(file)) {
        const path = join(HOST_SRC_ROOT, file);
        if (!existsSync(path)) {
            hostTextCache.set(file, null);
            problems.push(`锚点指向的宿主文件不存在：${file}`);
        } else {
            hostTextCache.set(file, norm(readFileSync(path, 'utf8')));
        }
    }
    return hostTextCache.get(file);
}

function countOccurrences(haystack, needle) {
    return needle ? haystack.split(needle).length - 1 : 0;
}

if (anchors.length === 0) {
    problems.push('未解析到任何 hostAnchor 锚点（格式漂移或全部缺失）');
}

for (const a of anchors) {
    const hostText = readHostText(a.file);
    if (hostText === null) continue;
    const fragment = norm(a.fragment);
    const hits = countOccurrences(hostText, fragment);
    if (hits === 0) {
        problems.push(`锚点漂移：${a.file} 找不到声明片段「${fragment}」（d.ts:${a.dtsLine}）——宿主删/改名/改签名，须重核该声明`);
    } else if (hits > 1) {
        notes.push(`${a.file} 片段出现 ${hits} 处（d.ts:${a.dtsLine}「${fragment.slice(0, 60)}${fragment.length > 60 ? '…' : ''}」）——按需加长片段消歧`);
    }
}

// ---- 宿主版本戳：d.ts @hostVerified ↔ 宿主 package.json version -----------

// 戳须独占一行（头注释里的行文提及不算）
const verified = dtsText.match(/^\s*\*?\s*@hostVerified\s+(\S+)\s*$/m)?.[1];
if (!verified) {
    problems.push('d.ts 头部缺 @hostVerified <宿主版本> 戳（声明面最近一次核对的宿主版本）');
}
if (!existsSync(HOST_PACKAGE)) {
    problems.push(`宿主 package.json 不存在：${HOST_PACKAGE}（版本戳无法比对）`);
} else if (verified) {
    let hostVersion;
    try {
        hostVersion = JSON.parse(readFileSync(HOST_PACKAGE, 'utf8'))?.version;
    } catch (e) {
        problems.push(`宿主 package.json 解析失败：${e.message}`);
    }
    if (hostVersion !== undefined && hostVersion !== verified) {
        problems.push(`宿主版本漂移：宿主 ${hostVersion} ≠ @hostVerified ${verified}——宿主升级了，按新源码重核声明面（各锚点片段已逐条机判，签名语义须人看）后改戳`);
    }
}

// ---- DOM 锚段：HOST_DOM 选择器 ↔ 宿主模板片段 ------------------------------
// HOST_DOM（src/host/dom.ts）是 nav 楼层定位与 choice 楼层渲染共用的 DOM
// 契约单源；这里把选择器与宿主模板片段绑死——宿主改结构或本仓换选择器任一
// 侧漂移都红，不让「选择器还在、宿主模板已变」的静默失配溜过去。
const DOM_SOURCE = join(ROOT, 'src', 'host', 'dom.ts');
const domSource = existsSync(DOM_SOURCE) ? readFileSync(DOM_SOURCE, 'utf8') : '';
if (domSource === '') {
    problems.push(`HOST_DOM 源文件不存在或为空：${DOM_SOURCE}`);
}
const hostDomSelectors = {
    chatRoot: domSource.match(/chatRoot:\s*'([^']*)'/)?.[1],
    floor: domSource.match(/\bfloor:\s*'([^']*)'/)?.[1],
    floorBlock: domSource.match(/floorBlock:\s*'([^']*)'/)?.[1],
};
if (!hostDomSelectors.floor) {
    problems.push('HOST_DOM 缺少 floor 选择器（DOM 锚段无法确认楼层节点契约）');
}
// .mes[mesid] 的 mesid 由宿主脚本写入，模板上无静态片段可锚——只锚静态
// 骨架（聊天根、楼层正文容器）；floor 的漂移守门由楼层渲染器运行期承接
// （匹配 0 楼层即 toast，见 floor-view.ts reconcile 尾部守卫）。
const DOM_ANCHORS = [
    { key: 'chatRoot', selector: '#chat', file: 'index.html', fragment: '<div id="chat">' },
    { key: 'floorBlock', selector: '.mes_block', file: 'index.html', fragment: '<div class="mes_block">' },
];
for (const anchor of DOM_ANCHORS) {
    const declared = hostDomSelectors[anchor.key];
    if (declared === undefined) {
        problems.push(`HOST_DOM 缺少 ${anchor.key} 选择器（DOM 锚段无法绑定宿主模板）`);
    } else if (declared !== anchor.selector) {
        problems.push(`HOST_DOM 漂移：${anchor.key}＝'${declared}'，DOM 锚段登记 '${anchor.selector}'——改选择器须同步改本锚段并重核宿主模板`);
    }
    const hostText = readHostText(anchor.file);
    if (hostText === null) continue;
    if (!hostText.includes(norm(anchor.fragment))) {
        problems.push(`DOM 锚点漂移：${anchor.file} 找不到模板片段「${anchor.fragment}」（HOST_DOM.${anchor.key}）——宿主模板结构变了，须重核选择器`);
    }
}

// 键集覆盖机判：HOST_DOM 每个键要么有静态锚（DOM_ANCHORS），要么在下面
// 的豁免表登记理由——新增选择器逃出锚 regime 必红，不许静默无守门。
const DOM_ANCHOR_EXEMPT_KEYS = new Set(['floor']); // 豁免理由见上方注释：动态属性无静态片段，运行期守卫承接
for (const key of Object.keys(hostDomSelectors)) {
    if (hostDomSelectors[key] === undefined) continue; // 缺键已在上方单独报
    if (!DOM_ANCHORS.some(a => a.key === key) && !DOM_ANCHOR_EXEMPT_KEYS.has(key)) {
        problems.push(`HOST_DOM 键 ${key} 既无静态锚也未登记豁免——新选择器必须进 DOM_ANCHORS（或补运行期守卫后登记豁免）`);
    }
}

for (const n of notes) console.log(`[check-host-anchors] 提示：${n}`);

if (problems.length > 0) {
    for (const p of problems) console.error(`[check-host-anchors] FAIL: ${p}`);
    process.exit(1);
}

const moduleCount = (dtsText.match(/declare module/g) ?? []).length;
console.log(`[check-host-anchors] OK：${moduleCount} 个 @sillytavern 声明模块、${anchors.length} 条锚点片段全部在宿主源码中找到（${HOST_SRC_ROOT}，宿主 ${verified}＝@hostVerified）；HOST_DOM 的 ${DOM_ANCHORS.length} 条 DOM 锚点与宿主模板一致。`);
