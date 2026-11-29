<template>
  <!--
    壳＝右栏停靠块（几何见 shell.css .tt-shell：宽度镜像宿主 --sheldWidth
    三列公式，跟随酒馆「聊天宽度」设置；不浮动、不拖动——用户裁决）。
    根元素复用宿主 .drawer-content 皮肤（#floatingPrompt 先例，实证宿主
    渲染正常），openDrawer 为显示态。头行布局完全自持（.tt-shell-controlbar）：
    不得复用宿主 .panelControlBar ——宿主 body .panelControlBar
    （style.css:879-888）是 position:absolute 的右上角图标簇（原生浮层里
    只放把手/关闭等图标，index.html:8039-8045），塞标题进去会被钉在浮层
    右上角压住正文（用户验收实测「标题行消失＋显示乱飞」根因）。
    关闭图标用 Unicode 文本渲染——宿主 FontAwesome 字形在本扩展实测
    未渲染（空 div 零宽＝不可见不可点），不依赖字体才稳。

    pinnedOpen（两击 bug 根修，m03812 用户批准）：宿主全局自动收抽屉
    机制（script.js:14408-14447 $('html') touchstart/mousedown——点击
    .openDrawer:not(.pinnedOpen) 之外任何地方→toggleClass 只翻 DOM 类）
    会把开着面板的 openDrawer 视觉收走，但 Pinia store.open 仍 true→
    下次点工具箱＝toggle 翻 false＝看起来没反应→再点才开。挂 pinnedOpen
    （宿主钉住标记，style.css 无任何 pinnedOpen 规则＝纯行为标记，
    script.js:13198/:14440、RossAscends-mods.js:734+ 同款用法）即豁免
    自动收。代价：点面板外不再自动收——收起走 ✕ 或工具箱键（用户已接受）。
  -->
  <div id="ttToolkitShell" class="drawer-content flexGap5 tt-shell pinnedOpen" :class="{ openDrawer: store.open }">
    <div class="tt-shell-controlbar">
      <b class="tt-shell-title">TT 工具箱</b>
      <span class="tt-shell-version">v{{ version }}</span>
      <div class="tt-shell-close" title="收起" @click="store.toggle(false)">✕</div>
    </div>
    <div class="tt-shell-body">
      <div v-if="store.tabs.length === 0" class="tt-shell-empty">没有可用的功能页（模块未注册任何 tab）</div>
      <template v-else>
        <div class="tt-tab-strip" role="tablist">
          <button
            v-for="tab in store.tabs"
            :key="tab.id"
            type="button"
            role="tab"
            class="tt-tab-button"
            :class="{ 'tt-tab-button--active': store.activeTabId === tab.id }"
            @click="store.activate(tab.id)"
          >
            {{ tab.tabTitle }}
          </button>
        </div>
        <div ref="tabHost" class="tt-tab-host scrollY" />
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import { version } from '@/version';
import { useShellStore } from './store';
import type { ShellTab } from './types';

const store = useShellStore();
const tabHost = ref<HTMLElement | null>(null);

// 每个 tab 一个专属容器（保持挂载、切换可见性）：mount 契约只在
// 首次激活时执行一次，编辑态跨 tab 切换不丢
const mountedTabs = new Map<string, HTMLElement>();

function ensureTabContainer(tab: ShellTab): HTMLElement {
    let container = mountedTabs.get(tab.id);
    if (container) return container;
    container = document.createElement('div');
    container.className = 'tt-tab-container';
    container.dataset.tabId = tab.id;
    mountedTabs.set(tab.id, container);
    tabHost.value?.appendChild(container);
    try {
        tab.mount(container);
    } catch (e) {
        container.textContent = `功能页「${tab.tabTitle}」挂载失败：${e instanceof Error ? e.message : String(e)}`;
        console.error(`[tt-toolkit][shell] tab ${tab.id} mount 失败`, e);
    }
    return container;
}

function syncActiveTab(): void {
    if (!tabHost.value) return;
    const active = store.activeTab;
    if (!active) return;
    const container = ensureTabContainer(active);
    for (const el of Array.from(tabHost.value.children) as HTMLElement[]) {
        el.classList.toggle('tt-tab-container--visible', el === container);
    }
    active.onActivate?.();
}

// tab 内容延迟到壳首次打开才挂载（未打开时零初始化开销）
watch(
    () => store.open,
    opened => {
        if (opened) syncActiveTab();
    },
);

watch(
    () => store.activeTabId,
    () => {
        if (store.open) syncActiveTab();
    },
);

// 浮层 DOM 归壳 app 所有；组件卸载即整棵移除（扩展生命周期终点）
onBeforeUnmount(() => {
    mountedTabs.clear();
});
</script>

<style src="./shell.css"></style>
