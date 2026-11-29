<template>
  <!--
    卡片容器原语：tab 页分组容器的唯一形态。视觉完全 scoped 自持。
    title 可选：整页单卡的页面天然无卡内标题（页面名由 tab 纽扣承载），
    无 title 不渲染标题行，避免空洞占位。
  -->
  <section class="tt-ui-card">
    <div v-if="title" class="tt-ui-card-title">{{ title }}</div>
    <slot />
  </section>
</template>

<script setup lang="ts">
defineProps<{
    title?: string;
}>();
</script>

<style scoped>
.tt-ui-card {
    border: 1px solid var(--SmartThemeBorderColor, #666);
    border-radius: 8px;
    /* 卡边＝最外层分界线：贴卡底的带边框控件要 sp-3 才不贴线
       （紧凑档口径，与 .tt-row 的「控件到线」下限同理，见 shell.css） */
    padding: var(--tt-sp-3);
    margin-bottom: var(--tt-sp-2);
    background: var(--SmartThemeChatTintColor, transparent);
}

.tt-ui-card-title {
    font-weight: bold;
    margin-bottom: var(--tt-sp-2);
    user-select: none;
}
</style>
