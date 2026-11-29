<template>
  <!--
    「API」tab：服务商接入身份维护（列表/增删改/拉模型清单）＋任务模型
    （任务档案，各任务独立选服务商与模型；跟随开关开时身份与模型镜像
    酒馆当前连接，档案行调参档仍生效）＋生成注入（破限预设）。
    url+key＝服务商，模型选择权在任务模型卡——两层分离。
    页面用 ui/ 原语组件拼装；控件皮肤在 .tt-ctrl、按钮在 .tt-btn，
    字号/间距只走 --tt-* 令牌，本样式只余页面私有布局。
  -->
  <div class="tt-api-tab">
    <TTCard title="API 服务商">
      <div v-if="!apis.endpoints.length" class="tt-api-empty">
        还没有服务商
      </div>

      <div v-for="p in apis.endpoints" :key="p.id" class="tt-row tt-api-row">
        <div class="tt-api-row-main">
          <span class="tt-api-name">{{ p.name || '（未命名）' }}</span>
          <TTStatus v-if="p.noPrefill" tone="warn">不支持 prefill</TTStatus>
          <span class="tt-api-url" :title="p.url">{{ p.url || '（未填地址）' }}</span>
          <span class="tt-api-model">{{ p.models.length > 0 ? `${p.models.length} 个模型` : '未拉取清单' }}</span>
        </div>
        <div class="tt-btn-row tt-btn-row--fixed tt-api-row-actions">
          <button v-if="p.noPrefill" type="button" class="tt-btn" @click="resetPrefill(p)">复位</button>
          <button type="button" class="tt-btn" @click="apis.startDraft(p)">编辑</button>
          <button type="button" class="tt-btn tt-btn--danger" @click="confirmRemove(p)">删除</button>
        </div>
      </div>

      <button type="button" class="tt-btn" @click="apis.startDraft()">新增服务商</button>
    </TTCard>

    <TTCard v-if="apis.draft" :title="isEdit ? '编辑服务商' : '新服务商'">
      <TTField label="名称">
        <input v-model.trim="apis.draft.name" class="tt-ctrl" type="text">
      </TTField>
      <TTField label="地址">
        <input v-model.trim="apis.draft.url" class="tt-ctrl" type="text">
      </TTField>
      <TTField label="密钥">
        <input v-model.trim="apis.draft.key" class="tt-ctrl" type="text" autocomplete="off">
      </TTField>

      <div class="tt-api-model-edit">
        <span class="tt-field-label">模型清单</span>
        <span class="tt-api-model">{{ apis.draft.models.length > 0 ? `${apis.draft.models.length} 个模型` : '未拉取' }}</span>
        <button type="button" class="tt-btn" :disabled="modelsLoading" @click="onFetchModels">拉模型清单</button>
      </div>
      <div class="tt-api-model-filter">
        <input v-model="modelFilter" class="tt-ctrl" type="text" placeholder="按关键字过滤" aria-label="模型过滤">
      </div>
      <!-- 列表区常驻渲染（有 draft 即渲染，内容有无不改变结构，空态文案兜底） -->
      <div class="tt-api-model-list">
        <div v-if="apis.draft.models.length === 0" class="tt-api-model-empty">暂无模型</div>
        <template v-else-if="filteredDraftModels.length > 0">
          <label v-for="m in filteredDraftModels" :key="m" class="tt-check-row tt-api-model-item">
            <input v-model="checkedModels" type="checkbox" :value="m">
            <span :title="m">{{ m }}</span>
          </label>
        </template>
        <div v-else class="tt-api-model-empty">无匹配项</div>
      </div>
      <div class="tt-btn-row tt-api-actions">
        <button type="button" class="tt-btn" :disabled="!keepReady" @click="keepChecked">只保留勾选</button>
      </div>

      <div class="tt-btn-row tt-api-actions">
        <button type="button" class="tt-btn" @click="onSave">保存</button>
        <button type="button" class="tt-btn" @click="apis.cancelDraft()">取消</button>
      </div>
      <div v-if="draftError" class="tt-api-notice">
        <TTStatus tone="err">{{ draftError }}</TTStatus>
      </div>
      <div v-else-if="apis.fetchStatus" class="tt-api-notice">
        <TTStatus :tone="apis.fetchStatus.ok ? 'ok' : 'err'">{{ apis.fetchStatus.message }}</TTStatus>
      </div>
    </TTCard>

    <TTCard title="任务模型">
      <label class="tt-check-row tt-task-follow-toggle">
        <input :checked="apis.followTavern" type="checkbox" @change="onFollowToggle">
        <span>跟随酒馆会话连接</span>
      </label>
      <TTStatus class="tt-task-follow-status" :tone="followTone">{{ apis.followStatus.text }}</TTStatus>
      <div class="tt-task-grid" role="table">
        <div class="tt-row tt-task-grid-row tt-task-grid-head" role="row">
          <span class="tt-task-grid-cell tt-task-grid-cell--name" role="presentation" />
          <span class="tt-task-grid-cell" role="columnheader">服务商</span>
          <span class="tt-task-grid-cell" role="columnheader">模型</span>
          <span class="tt-task-grid-cell" role="columnheader">温度</span>
          <span class="tt-task-grid-cell" role="columnheader">思考</span>
        </div>
        <div class="tt-row tt-task-grid-row tt-task-batch" role="presentation">
          <span class="tt-task-grid-cell tt-task-grid-cell--name">
            <span class="tt-task-label">批量设置</span>
          </span>
          <span class="tt-task-grid-cell tt-task-grid-cell--provider">
            <span class="tt-cell-label">服务商</span>
            <select class="tt-ctrl" :value="batchProviderId" :disabled="apis.followTavern" aria-label="批量服务商" @change="onBatchProviderChange">
              <option value="">（未选择）</option>
              <option v-for="p in apis.endpoints" :key="p.id" :value="p.id">{{ p.name || p.url }}</option>
            </select>
          </span>
          <span class="tt-task-grid-cell tt-task-grid-cell--model">
            <span class="tt-cell-label">模型</span>
            <TTCombobox
              :model-value="batchModel"
              :options="modelsOf(batchProviderId)"
              :empty-text="modelEmptyText(batchProviderId)"
              :disabled="apis.followTavern"
              placeholder="模型 ID"
              aria-label="批量模型"
              @update:model-value="onBatchModelInput"
            />
          </span>
          <span class="tt-task-grid-cell tt-task-grid-cell--actions tt-task-batch-actions">
            <button type="button" class="tt-btn" :disabled="apis.followTavern || !batchReady" @click="applyBatch">应用到全部任务</button>
          </span>
        </div>
        <div v-for="t in TASKS" :key="t.id" class="tt-row tt-task-grid-row" role="row">
          <span class="tt-task-grid-cell tt-task-grid-cell--name" role="rowheader">
            <span class="tt-task-label">{{ t.label }}</span>
            <TTStatus v-if="profileStatus(t.id) === 'dangling'" tone="err">所选服务商已删除，请重新选择</TTStatus>
            <TTStatus v-else-if="profileStatus(t.id) === 'empty' && !apis.followTavern" tone="muted">未配置</TTStatus>
          </span>
          <span class="tt-task-grid-cell tt-task-grid-cell--provider" role="cell">
            <span class="tt-cell-label">服务商</span>
            <select
              class="tt-ctrl"
              :value="apis.taskProfiles[t.id].providerId"
              :disabled="apis.followTavern"
              aria-label="服务商"
              @change="onProviderChange(t.id, $event)"
            >
              <option value="">（未选择）</option>
              <option v-for="p in apis.endpoints" :key="p.id" :value="p.id">{{ p.name || p.url }}</option>
            </select>
          </span>
          <span class="tt-task-grid-cell tt-task-grid-cell--model" role="cell">
            <span class="tt-cell-label">模型</span>
            <TTCombobox
              :model-value="apis.taskProfiles[t.id].model"
              :options="modelsOf(apis.taskProfiles[t.id].providerId)"
              :empty-text="modelEmptyText(apis.taskProfiles[t.id].providerId)"
              :disabled="apis.followTavern"
              placeholder="模型 ID"
              aria-label="模型"
              @update:model-value="onModelInput(t.id, $event)"
            />
          </span>
          <span class="tt-task-grid-cell tt-task-grid-cell--temp" role="cell">
            <span class="tt-cell-label">温度</span>
            <input
              class="tt-ctrl"
              :value="apis.taskProfiles[t.id].temperature ?? ''"
              type="number"
              min="0"
              max="2"
              step="0.1"
              placeholder="默认"
              aria-label="温度"
              @change="onTemperatureInput(t.id, $event)"
            >
          </span>
          <span class="tt-task-grid-cell tt-task-grid-cell--think" role="cell">
            <span class="tt-cell-label">思考</span>
            <select
              class="tt-ctrl"
              :value="apis.taskProfiles[t.id].reasoningEffort ?? ''"
              aria-label="思考"
              @change="onEffortChange(t.id, $event)"
            >
              <option value="">默认（{{ effortLabel(TASK_PARAMS[t.id].defaultReasoningEffort) }}）</option>
              <option v-for="e in EFFORT_OPTIONS" :key="e.value" :value="e.value">{{ e.label }}</option>
            </select>
          </span>
        </div>
      </div>
    </TTCard>

    <TTCard title="生成注入">
      <TTField label="破限预设">
        <select class="tt-ctrl" :value="apis.jailbreakPreset" @change="onJbPresetChange">
          <option value="">不启用</option>
          <option v-for="name in apis.presetNames" :key="name" :value="name">{{ name }}</option>
        </select>
      </TTField>
      <div v-if="jbMissing" class="tt-api-notice">
        <TTStatus tone="err">选中预设「{{ apis.jailbreakPreset }}」已不存在——生成将不带注入，请重选或切回「不启用」</TTStatus>
      </div>
    </TTCard>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { REASONING_EFFORTS, TASK_PARAMS, useApisStore, type ApiProvider, type ReasoningEffort } from '@/modules/apis';
import { TASKS, type TaskId } from '@/tasks';
import { showToast } from '@/host';
import { TTCard, TTCombobox, TTField, TTStatus, matchesOption } from '@/shell/ui';

const apis = useApisStore();

const modelsLoading = ref(false);
const draftError = ref('');

// 编辑会话切换即清保存侧错误：startDraft/cancelDraft/拉取更新都会替换
// draft 对象，旧会话的报错文案不进新会话（fetchStatus 的清理在 store 侧同款语义）
watch(() => apis.draft, () => {
    draftError.value = '';
});

// 档位清单取任务档案侧的枚举（守卫同源）——UI 只出中文标签，不另抄一份档位表
const EFFORT_LABELS: Readonly<Record<ReasoningEffort, string>> = { off: '关', low: '低', medium: '中', high: '高' };
const EFFORT_OPTIONS: Array<{ value: ReasoningEffort; label: string }> = REASONING_EFFORTS.map(value => ({ value, label: EFFORT_LABELS[value] }));

function effortLabel(effort: ReasoningEffort): string {
    return EFFORT_OPTIONS.find(e => e.value === effort)?.label ?? effort;
}

// 破限注入：清单存 apis store（tab 的 onActivate 钩子刷新——本页容器只
// 挂载一次，宿主侧增删预设后回本页即新鲜）；挂载兜底刷一次
onMounted(() => {
    apis.refreshPresetNames();
    apis.refreshFollowStatus();
});

// 跟随：开关切换（状态行随切换即刻重组）；状态行 tone 三态
// （开且可跟 ok／开且被挡 err／关 muted）
function onFollowToggle(event: Event): void {
    apis.toggleFollowTavern((event.target as HTMLInputElement).checked);
}
const followTone = computed(() => (apis.followStatus.on ? (apis.followStatus.ok ? 'ok' : 'err') : 'muted'));
const jbMissing = computed(() => apis.jailbreakPreset !== '' && !apis.presetNames.includes(apis.jailbreakPreset));

function onJbPresetChange(event: Event): void {
    apis.selectJailbreakPreset((event.target as HTMLSelectElement).value);
}

const isEdit = computed(() => apis.endpoints.some(p => p.id === apis.draft?.id));

// 模型清单勾选筛选：勾选集与过滤词都是组件瞬态（不落盘，保存落档的是
// 应用后的 draft.models）。清空时机＝编辑会话边界（draft id 变化：新建/
// 换编辑对象/保存取消后归 null）与重拉取。不挂 watch(() => apis.draft)——
// updateDraft 每次整体替换 draft 对象，挂它会把每次「只保留勾选」应用/
// 拉取都误清；draftError 的 watch 语义不同（对象替换即清报错），互不干扰。
const checkedModels = ref(new Set<string>());
const modelFilter = ref('');
watch(() => apis.draft?.id, () => {
    checkedModels.value = new Set();
    modelFilter.value = '';
});

const keepReady = computed(() => checkedModels.value.size > 0);

/** 过滤只帮定位不影响勾选：空词＝全表；谓词与 TTCombobox 同源（matchesOption）。 */
const filteredDraftModels = computed(() => {
    const draft = apis.draft;
    if (!draft) return [];
    return draft.models.filter(m => matchesOption(m, modelFilter.value));
});

function keepChecked(): void {
    const draft = apis.draft;
    if (!draft || checkedModels.value.size === 0) return;
    // 按列表当前序取勾选子集（过滤不重排，收窄序即原表序）；勾选态保留，
    // 再取消一个再点＝继续收窄（幂等自洽）
    apis.updateDraft({ models: draft.models.filter(m => checkedModels.value.has(m)) });
}

function confirmRemove(provider: ApiProvider): void {
    const label = provider.name || provider.url || '该服务商';
    // 删除是破坏性操作：确认后执行；引用它的任务档案行由存储层联动重置
    if (!window.confirm(`确定删除「${label}」？引用它的任务模型行会一并清空。该操作不可撤销。`)) return;
    apis.removeEndpoint(provider.id);
}

// 复位按钮（toast 在点击点弹——store 动作会被冒烟直接调用，那里没有宿主桥）
function resetPrefill(provider: ApiProvider): void {
    apis.resetPrefillCapability(provider.id);
    showToast('已恢复该端点的续写能力');
}

/** 行状态：悬空（服务商已删）/空（未配置）/就绪不显示。 */
function profileStatus(task: TaskId): 'empty' | 'dangling' | 'ready' {
    const profile = apis.taskProfiles[task];
    if (!profile.providerId) return 'empty';
    return apis.endpoints.some(p => p.id === profile.providerId) ? 'ready' : 'dangling';
}

function modelsOf(providerId: string): string[] {
    return apis.endpoints.find(p => p.id === providerId)?.models ?? [];
}

/** 模型候选空态文案：区分「没选服务商」与「选了但没清单」两种状态。 */
function modelEmptyText(providerId: string): string {
    return providerId ? '暂无模型清单' : '请先选择服务商';
}

function onProviderChange(task: TaskId, event: Event): void {
    // 换服务商不保留旧模型（模型属于服务商），回未配置态等用户重选
    apis.updateTaskProfile(task, { providerId: (event.target as HTMLSelectElement).value, model: '' });
}

/** 模型值唯一写通道（手填与候选选中同路），trim 语义在此收口。 */
function onModelInput(task: TaskId, value: string): void {
    apis.updateTaskProfile(task, { model: value.trim() });
}

// 批量设置行：瞬态输入不落盘（落盘的只有「应用到全部任务」的写穿）
const batchProviderId = ref('');
const batchModel = ref('');
const batchReady = computed(() => batchProviderId.value !== '' && batchModel.value.trim() !== '');

function onBatchProviderChange(event: Event): void {
    // 模型属于服务商：换批量服务商即清空模型，同任务行 onProviderChange 语义
    batchProviderId.value = (event.target as HTMLSelectElement).value;
    batchModel.value = '';
}

function onBatchModelInput(value: string): void {
    batchModel.value = value;
}

function applyBatch(): void {
    if (!batchReady.value) return;
    // 保留所填（行上所见即所应用）；trim 在此收口，ref 存原始输入
    apis.applyRouteToAllTasks(batchProviderId.value, batchModel.value.trim());
}

function onTemperatureInput(task: TaskId, event: Event): void {
    const raw = (event.target as HTMLInputElement).value.trim();
    // 空/非法＝回任务默认档（档案字段缺席语义）；合法值钳制归 normalize 写通道
    if (raw === '') {
        apis.updateTaskProfile(task, { temperature: undefined });
        return;
    }
    const value = Number(raw);
    apis.updateTaskProfile(task, { temperature: Number.isFinite(value) ? value : undefined });
}

function onEffortChange(task: TaskId, event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    apis.updateTaskProfile(task, { reasoningEffort: value === '' ? undefined : (value as ReasoningEffort) });
}

async function onFetchModels(): Promise<void> {
    const draft = apis.draft;
    if (!draft) return;
    if (!draft.url) {
        draftError.value = '请先填写地址再拉取模型清单';
        return;
    }
    draftError.value = '';
    modelsLoading.value = true;
    try {
        // 结果走返回值：store 的 updateDraft 会整体替换 draft 对象，
        // 本函数开头捕获的引用在 await 后已过期
        const models = await apis.fetchModelList();
        // 重拉＝重新挑：清单已整体替换，旧勾选与过滤词不跨拉取残留
        checkedModels.value = new Set();
        modelFilter.value = '';
        apis.fetchStatus = models.length > 0
            ? { ok: true, message: `已拉取 ${models.length} 个模型——可勾选想保留的再点「只保留勾选」` }
            : { ok: false, message: '清单为空——请检查地址与密钥（部分站点不开放模型清单接口）' };
    } catch (err) {
        apis.fetchStatus = { ok: false, message: `拉取失败：${err instanceof Error ? err.message : String(err)}` };
    } finally {
        modelsLoading.value = false;
    }
}

function onSave(): void {
    const draft = apis.draft;
    if (!draft) return;
    // fail fast：地址是请求的硬前提，缺了保存只会把坏档写进表
    if (!draft.url) {
        draftError.value = '保存前请至少填写地址';
        return;
    }
    const toSave: ApiProvider = { ...draft, name: draft.name || draft.url };
    apis.saveProvider(toSave);
    apis.cancelDraft();
}
</script>

<style scoped>
.tt-api-empty {
    font-size: var(--tt-fs-aux);
    opacity: 0.7;
    padding: var(--tt-sp-2) 0;
}

.tt-api-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--tt-sp-2);
    /* 竖向节奏走 .tt-row，此处只留本行特有的横向内边距 */
    padding-inline: var(--tt-sp-1);
}

/* 分隔线只在行与行之间（相邻选择器），末行不留悬空线——否则紧随其后的
   「新增服务商」按钮会贴着一条线（控件到线净距，e2e 机判） */
.tt-api-row + .tt-api-row {
    border-top: 1px dashed var(--SmartThemeBorderColor, rgba(128, 128, 128, 0.3));
}

.tt-api-row-main {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--tt-sp-3);
    min-width: 0;
    flex: 1;
    /* 字号不落本容器（父链须恒基准防 em 嵌套），各 span 平级自落档 */
}

.tt-api-name {
    font-weight: 600;
    min-width: 5em;
    font-size: var(--tt-fs-aux);
}

.tt-api-url {
    opacity: 0.75;
    max-width: 18em;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--tt-fs-aux);
}

.tt-api-model {
    opacity: 0.85;
    font-size: var(--tt-fs-aux);
}

/* 服务商行右侧按钮：不许折行（折行会把这一行撑成两行高）＋不许被左侧信息块压扁 */
.tt-api-row-actions {
    flex-shrink: 0;
}

/* 任务模型卡：单表头 ARIA 网格——列头只说一次，控件关联靠 aria-label */
.tt-task-grid {
    display: flex;
    flex-direction: column;
}

/* 跟随开关与状态行：卡首独立两行，不进网格（列宽是为五行控件设计的） */
.tt-task-follow-toggle {
    display: flex;
    align-items: center;
    gap: var(--tt-sp-1);
    padding: var(--tt-sp-1) 0;
}

.tt-task-follow-status {
    display: block;
    padding: 0 0 var(--tt-sp-2);
    border-bottom: 1px dashed var(--SmartThemeBorderColor, rgba(128, 128, 128, 0.3));
    margin-bottom: var(--tt-sp-1);
}

.tt-task-grid-row {
    display: grid;
    grid-template-columns: minmax(5em, 0.9fr) minmax(0, 1.1fr) minmax(0, 1.5fr) minmax(4.5em, 0.6fr) minmax(0, 0.9fr);
    gap: var(--tt-sp-1) var(--tt-sp-2);
    align-items: center;
    border-bottom: 1px dashed var(--SmartThemeBorderColor, rgba(128, 128, 128, 0.3));
}

.tt-task-grid-cell {
    display: flex;
    align-items: center;
    min-width: 0;
}

.tt-task-grid-cell > .tt-ctrl,
.tt-task-grid-cell > .tt-combobox {
    width: 100%;
}

.tt-task-grid-cell--name {
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--tt-sp-1) var(--tt-sp-2);
}

.tt-task-grid-head .tt-task-grid-cell {
    font-size: var(--tt-fs-hint);
    opacity: 0.65;
}

.tt-task-label {
    font-weight: 600;
    font-size: var(--tt-fs-aux);
}

/* 批量行按钮占温度＋思考两列（该行没有这两个数据格） */
.tt-task-batch-actions {
    grid-column: 4 / -1;
}

/* 内联格标签：宽栏走表头不显示；窄栏表头隐去后每格自带（见下方 @container） */
.tt-cell-label {
    display: none;
}

/* ===== 窄栏重排（容器＝壳，壳宽＝酒馆右栏宽，随「聊天宽度」设置实时变） =====
 * 宽栏（>600）：单行五列＋表头（五列控件的舒适下限；旧 560 浮层在这个
 *   布局下用户实测「拥挤」，所以 600 以下不再硬塞一行）。
 * 中栏（≤600）：两行——名字｜服务商｜模型 / 温度｜思考（思考占两格），
 *   表头隐去、每格自带内联小标签。
 * 窄栏（≤380）：三行两列——名字整行 / 服务商｜模型 / 温度｜思考。
 * 断点按壳宽而非视口：壳停靠右栏，视口宽不等于栏宽。查询量的是壳的
 * 内容盒（container-type: inline-size），壳 border-box 再加 12px 边框＋内边距。 */
@container (max-width: 600px) {
    .tt-task-grid-head {
        display: none;
    }

    .tt-task-grid-row {
        grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr) minmax(0, 1.5fr);
        grid-template-areas:
            'name provider model'
            'temp think think';
        /* 行间距 sp-3：上一行的控件与下一行的控件是硬边对硬边（控件叠控件
           口径 sp-3；sp-1 实测被 e2e 净距门判贴线） */
        row-gap: var(--tt-sp-3);
    }

    /* 批量行无温度/思考格：第二行整行给按钮 */
    .tt-task-batch {
        grid-template-areas:
            'name provider model'
            'actions actions actions';
    }

    .tt-task-grid-cell {
        flex-direction: column;
        align-items: stretch;
        gap: 2px;
    }

    .tt-cell-label {
        display: block;
        font-size: var(--tt-fs-hint);
        opacity: 0.65;
    }

    .tt-task-grid-cell--name {
        grid-area: name;
        flex-direction: row;
        align-items: baseline;
    }

    .tt-task-grid-cell--provider {
        grid-area: provider;
    }

    .tt-task-grid-cell--model {
        grid-area: model;
    }

    .tt-task-grid-cell--temp {
        grid-area: temp;
    }

    .tt-task-grid-cell--think {
        grid-area: think;
    }

    /* 命名区域整格承接（含两列跨度）。不要再写 grid-column:auto——它会抹掉
       grid-area 刚设的列起点，格子掉回自动放置（实测只剩 1fr 一列宽） */
    .tt-task-batch-actions {
        grid-area: actions;
    }
}

@container (max-width: 380px) {
    .tt-task-grid-row {
        grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr);
        grid-template-areas:
            'name name'
            'provider model'
            'temp think';
    }

    .tt-task-batch {
        grid-template-areas:
            'name name'
            'provider model'
            'actions actions';
    }

    /* 服务商行：信息块独占首行，按钮组折到下一行——否则三颗按钮（复位/
       编辑/删除）把信息块挤成「不支持 / prefill」式的碎行 */
    .tt-api-row {
        flex-wrap: wrap;
    }

    .tt-api-row-main {
        flex-basis: 100%;
    }
}

/* 模型清单行：按钮夹在字段行与过滤框两个带边框控件之间，上下各留 sp-2
   （加上 TTField 自带的 sp-1，控件到控件净距 sp-3） */
.tt-api-model-edit {
    display: flex;
    align-items: center;
    gap: var(--tt-sp-2);
    flex: 1;
    min-width: 12em;
    padding: var(--tt-sp-2) 0;
}

/* 动作行（只保留勾选/保存/取消）：按钮行排布走 .tt-btn-row，此处只留
   这行特有的贴顶间距——上一行是带边框的清单框或按钮行，控件到控件取 sp-3 */
.tt-api-actions {
    padding-top: var(--tt-sp-3);
}

/* 模型清单勾选筛选面：过滤行/滚动列表/空态。列表区常驻渲染，
   max-height 与 TTCombobox 弹层同值先例（240px）。过滤框贴着下方的
   清单框（它筛的就是这个框），底部留 sp-2 不贴框边 */
.tt-api-model-filter {
    padding: var(--tt-sp-1) 0 var(--tt-sp-2);
}

.tt-api-model-filter > .tt-ctrl {
    width: 100%;
    margin: 0;
}

.tt-api-model-list {
    max-height: 240px;
    overflow-y: auto;
    border: 1px solid var(--SmartThemeBorderColor, #666);
    border-radius: 5px;
    padding: var(--tt-sp-1) var(--tt-sp-2);
}

/* 超长模型 ID 截断为省略号（防横向撑破滚动区），悬停 title 显全名 */
.tt-api-model-item > span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.tt-api-model-empty {
    font-size: var(--tt-fs-hint);
    opacity: 0.65;
    padding: var(--tt-sp-1) 0;
}

.tt-api-notice {
    padding-top: var(--tt-sp-2);
}
</style>
