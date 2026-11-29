/**
 * TT 宿主 DOM 适配：魔棒菜单注入、宿主运行时全局桥。
 *
 * 核实记录（D:\code\repos\TauriTavern\src，rewrite 施工时 HEAD）：
 * - **#extensionsMenu 魔棒菜单**：`scripts/extensions.js:919-954`
 *   addExtensionsButtonAndMenu() 用 wandMenu/wandButton 模板挂出
 *   `#extensionsMenu`（document.body 下）+ 输入框左侧
 *   `#extensionsMenuButton`。注入先例有二：caption 扩展走**专用容器**
 *   （wandMenu.html:5 模板内建的 `#caption_wand_container`，
 *   caption/index.js:476 向其 append）；直接向 `#extensionsMenu`
 *   append 的裸 div 是官方支持的形态——style.css:1203/1218/1225 的
 *   选择器（`#extensionsMenu>div:not(.extension_container)` 的配色与
 *   hover 态）明确覆盖非容器子项。菜单先于扩展脚本在场：
 *   extensions.js:406-418 的 uiReady（ensureExtensionsUiReady）先于
 *   :2069 activateExtensions（第三方扩展脚本在此加载）——本层的
 *   三段等待是纵深防御，不是必要条件。
 * - **drawer-content 浮层先例**：index.html:8038 `#floatingPrompt`
 *   （class="drawer-content flexGap5"，置于 `#movingDivs` 容器内），
 *   标题栏为 `.panelControlBar`。style.css:5857-5882 `.drawer-content`
 *   提供 SmartTheme 变量配色（--SmartThemeBlurTintColor 背景 /
 *   --SmartThemeBodyColor 文字 / --SmartThemeBorderColor 边框）与
 *   openDrawer 显示态；:5884 `#movingDivs>.drawer-content { height:
 *   unset; }`、:5918 `#floatingPrompt` 为 position:fixed + 最小 100px。
 *   壳自 3.2.0 起只复用这层皮肤，几何改为右栏停靠（镜像 .fillRight
 *   三列公式，见 shell.css .tt-shell），不再接宿主 dragElement 拖动
 *   （用户裁决：默认停靠、不挪动）。
 */

/** 宿主注入的运行时全局（lib.js 等 index.html 顺序加载）。 */
interface HostWindow {
    SillyTavern?: { getContext?: () => unknown };
    quickReplyApi?: unknown;
    toastr?: Record<string, (message: string, title?: string) => void>;
    __TAURI__?: { core?: { invoke?: unknown } };
    __TAURITAVERN__?: { core?: { invoke?: unknown } };
}

export const hostWindow = globalThis as unknown as HostWindow;

/**
 * 宿主聊天 DOM 契约单源（nav 楼层定位与 choice 楼层渲染共用，禁第二处
 * 字面量）。锚点：TauriTavern/src/index.html:8382 `<div id="chat">`、
 * :7699 `<div class="mes_block">`（.mes[mesid] 的 mesid 由宿主脚本写入，
 * 模板上无静态片段可锚）。宿主模板漂移由 scripts/check-host-anchors.mjs
 * 的 DOM 锚段机判。
 */
export const HOST_DOM = Object.freeze({
    chatRoot: '#chat',
    floor: '.mes[mesid]',
    floorBlock: '.mes_block',
});

export interface WandMenuEntry {
    icon: string;
    label: string;
    title: string;
    onClick: () => void;
}

/**
 * 向 #extensionsMenu 注入一个魔棒入口（裸 div 形态，官方样式选择器
 * 覆盖，见文件头）。菜单理论先于扩展脚本在场，但此处仍防御性处理
 * 缺席（宿主加载流程变更时不至于崩）：返回 false，调用方按
 * APP_READY/轮询重试。静态模板无插值，innerHTML 注入无 XSS 面。
 */
export function appendWandMenuEntry(entry: WandMenuEntry, elementId: string): boolean {
    const menu = document.querySelector('#extensionsMenu');
    if (!menu) return false;
    if (document.getElementById(elementId)) return true;
    const item = document.createElement('div');
    item.id = elementId;
    item.className = 'list-group-item flex-container flexGap5';
    item.title = entry.title;
    item.innerHTML = `<div class="fa-solid ${entry.icon} extensionsMenuExtensionButton"></div><span>${entry.label}</span>`;
    item.addEventListener('click', () => entry.onClick());
    menu.appendChild(item);
    return true;
}
