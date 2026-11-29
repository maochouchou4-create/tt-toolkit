<template>
  <!--
    字段行布局原语：默认标签左、控件右一行；block 变体＝标签上、控件下
    整行（大编辑区形态）。只负责布局归位（控件宽度撑满、去默认外边距）；
    控件皮肤一律来自控件自带的 .tt-ctrl 类（皮肤单点），标签皮肤走
    .tt-field-label（原语层公共类，tab 内无字段行包裹的标签位同用它）。
  -->
  <label class="tt-ui-field" :class="{ 'tt-ui-field--block': block }">
    <span class="tt-field-label">{{ label }}</span>
    <slot />
  </label>
</template>

<script setup lang="ts">
defineProps<{
    label: string;
    block?: boolean;
}>();
</script>

<style scoped>
.tt-ui-field {
    display: flex;
    align-items: center;
    gap: var(--tt-sp-2);
    padding: var(--tt-sp-1) 0;
}

.tt-ui-field--block {
    flex-direction: column;
    align-items: stretch;
    gap: var(--tt-sp-1);
    /* 大编辑区下方接的多是按钮行（带边框控件），控件到控件取 sp-3 */
    margin-bottom: var(--tt-sp-3);
}

.tt-ui-field :deep(select),
.tt-ui-field :deep(input),
.tt-ui-field :deep(textarea) {
    width: 100%;
    margin: 0;
}
</style>
