/**
 * dev-harness 浏览器面机判（pnpm e2e，按需——不进七道门禁）。
 *
 * 断言面＝DOM 挂载、交互逻辑与壳自身的布局节奏：壳挂载形态、四页导航
 * 切换、跟随开关与状态行联动、带边框控件到分界线的净距下限。选择器取
 * 仓内稳定锚（tt-shell 类名族、tab id、魔棒入口 id）；文案只锁语义关键
 * 词，整句单点在 task-profiles.ts。
 *
 * 壳结构事实（spec 断言依此设计）：初始收起（store.open=false），
 * 魔棒入口（tt-toolkit-wand-entry）点击展开；tab 容器首次激活挂载后
 * 保持挂载、以 tt-tab-container--visible 切换可见性——「切走」断言
 * 用可见容器归属，不用元素消失。
 */

import { expect, test, type Page } from '@playwright/test';

const HARNESS_PATH = '/scripts/dev-harness/';

/** 带边框控件全集：按钮（combobox 钮同 .tt-btn）/原生控件/激活 tab 纽扣。 */
const BORDERED_CONTROLS = '.tt-btn, .tt-ctrl, .tt-tab-button--active';

/** 控件到线净距下限（CSS px）＝--tt-sp-2，与 shell.css .tt-row 注释同口径。 */
const MIN_CONTROL_LINE_GAP = 8;

/** 打开壳并等 tab 条可交互（魔棒入口→toggleShell→tab 容器挂载）。 */
async function openShell(page: Page): Promise<void> {
    await page.goto(HARNESS_PATH);
    await page.locator('#tt-toolkit-wand-entry').click();
    await expect(page.locator('.tt-tab-strip')).toBeVisible();
}

test('壳挂载：标题与版本在读', async ({ page }) => {
    await page.goto(HARNESS_PATH);
    // 壳初始收起＝display 隐藏，title 仍在 DOM（attached 断言不要求可见）
    await expect(page.locator('.tt-shell-title')).toHaveText('TT 工具箱');
    await expect(page.locator('.tt-shell-version')).toHaveText(/^v\d+\.\d+\.\d+$/);
});

test('壳开合即时：不吃宿主 .drawer-content 的过渡（开无下拉擦出、关无滞留）', async ({ page }) => {
    // host-sim.css 复刻了宿主 .drawer-content 的过渡（allow-discrete + 250ms
    // clip-path 下拉）；.tt-shell 两态 transition:none 压掉，这里读计算样式机判
    await page.goto(HARNESS_PATH);
    const shell = page.locator('#ttToolkitShell');
    const computed = () => shell.evaluate((el) => {
        const s = getComputedStyle(el);
        return { display: s.display, transitionProperty: s.transitionProperty, transitionDuration: s.transitionDuration, clipPath: s.clipPath };
    });
    // 关态：display 已是 none（宿主离散过渡会让它滞留 250ms）
    expect((await computed()).display).toBe('none');
    await page.locator('#tt-toolkit-wand-entry').click();
    await expect(page.locator('.tt-tab-strip')).toBeVisible();
    // 开态：零过渡、不在擦开中（宿主 @starting-style 会把壳裁成只剩顶部一截再
    // 擦开；过渡没压住时这里读到的是插值中的 inset(0px 0px NN% 0px)。宿主
    // .openDrawer 自带的 clip-path: inset(0) 不裁任何东西，留着无妨）
    const open = await computed();
    expect(open.transitionProperty).toBe('none');
    expect(open.transitionDuration).toBe('0s');
    expect(['none', 'inset(0px)']).toContain(open.clipPath);
    await page.locator('.tt-shell-close').click();
    // 关：类翻掉即 display none，不等任何过渡——读一次就定，不 poll（poll 会放过滞留）
    expect((await computed()).display).toBe('none');
});

test('四页导航：tab 激活切换且面板跟随', async ({ page }) => {
    await openShell(page);
    const tabs = page.locator('.tt-tab-strip [role=tab]');
    await expect(tabs).toHaveCount(4);
    await tabs.filter({ hasText: 'API' }).click();
    await expect(page.locator('.tt-tab-button--active')).toHaveText('API');
    // 可见容器归属 API（面板真切换）；跟随开关挂在 API 页任务模型卡
    await expect(page.locator('.tt-tab-container--visible[data-tab-id="api"]')).toBeVisible();
    await expect(page.locator('.tt-task-follow-toggle')).toBeVisible();
    // 切回选项生成页：可见容器换主（API 容器仍在 DOM 但不可见）
    await tabs.filter({ hasText: '选项生成' }).click();
    await expect(page.locator('.tt-tab-container--visible[data-tab-id="choice-settings"]')).toBeVisible();
    await expect(page.locator('.tt-task-follow-toggle')).toBeHidden();
});

test('跟随开关：状态行随开关联动', async ({ page }) => {
    await openShell(page);
    await page.locator('.tt-tab-strip [role=tab]').filter({ hasText: 'API' }).click();
    const toggle = page.locator('.tt-task-follow-toggle input');
    const status = page.locator('.tt-task-follow-status');
    // 关态基线（stubs 默认 followTavern=false）
    await expect(status).toContainText('未跟随');
    // 开：stub 连接 custom_url 为空 → 挡因可见（fail fast 的 UI 面）
    await toggle.check();
    await expect(status).toContainText('跟随不可用');
    // 关：回基线（开关可逆）
    await toggle.uncheck();
    await expect(status).toContainText('未跟随');
});

/**
 * 控件到线净距机判：壳内每个可见的带边框控件，到上下最近一条水平边框线
 * （卡边/分隔线/相邻控件边框）的净距 ≥ 8px。文字行 sp-1 看着有呼吸感，
 * 控件是 1px 实边框、和线构成两条平行硬边——同样的 4px 会被读成「贴住」，
 * 所以控件行要 sp-2（.tt-row 单点）。判据＝壳自身布局（布局自持，harness
 * 是有效面）。控件自己的描边按 y 区间排除；只算与控件横向重叠的线。
 * 返回违规清单（空＝绿）。
 */
async function controlLineViolations(page: Page): Promise<string[]> {
    return page.evaluate(({ selector, min }) => {
        const shell = document.getElementById('ttToolkitShell');
        if (!shell) return ['壳未挂载'];
        interface Stroke { y1: number; y2: number; x1: number; x2: number }
        const alpha = (color: string): number => {
            const m = color.match(/rgba?\(([^)]+)\)/);
            if (!m?.[1]) return 1;
            const p = m[1].split(',').map(Number);
            return p.length === 4 ? (p[3] ?? 1) : 1;
        };
        const strokes: Stroke[] = [];
        for (const el of Array.from(shell.querySelectorAll('*'))) {
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) continue;
            const style = getComputedStyle(el);
            for (const side of ['top', 'bottom'] as const) {
                const w = parseFloat(style.getPropertyValue(`border-${side}-width`)) || 0;
                const borderStyle = style.getPropertyValue(`border-${side}-style`);
                const visible = w > 0 && borderStyle !== 'none' && borderStyle !== 'hidden' && alpha(style.getPropertyValue(`border-${side}-color`)) > 0;
                if (!visible) continue;
                strokes.push({ y1: side === 'top' ? r.top : r.bottom - w, y2: side === 'top' ? r.top + w : r.bottom, x1: r.left, x2: r.right });
            }
        }
        const fmt = (gap: number): string => (Number.isFinite(gap) ? `${gap.toFixed(1)}px` : '—');
        const out: string[] = [];
        for (const el of Array.from(shell.querySelectorAll(selector))) {
            const r = el.getBoundingClientRect();
            // 隐藏 tab 容器里的控件不算（display:none → 零尺寸）
            if (r.width === 0 || r.height === 0) continue;
            const overlaps = (s: Stroke): boolean => s.x2 > r.left && s.x1 < r.right;
            const above = strokes.filter(s => overlaps(s) && s.y2 <= r.top + 0.01).map(s => r.top - s.y2);
            const below = strokes.filter(s => overlaps(s) && s.y1 >= r.bottom - 0.01).map(s => s.y1 - r.bottom);
            const gapAbove = above.length ? Math.min(...above) : Infinity;
            const gapBelow = below.length ? Math.min(...below) : Infinity;
            if (gapAbove < min - 0.5 || gapBelow < min - 0.5) {
                const control = el as HTMLElement;
                const label = control.getAttribute('aria-label') || control.getAttribute('placeholder') || (control.textContent ?? '').trim().slice(0, 12) || control.className;
                out.push(`${label}：上 ${fmt(gapAbove)} / 下 ${fmt(gapBelow)}`);
            }
        }
        return out;
    }, { selector: BORDERED_CONTROLS, min: MIN_CONTROL_LINE_GAP });
}

test('控件到线净距：四页所有带边框控件到最近水平线 ≥ 8px', async ({ page }) => {
    await openShell(page);
    const tabs = page.locator('.tt-tab-strip [role=tab]');
    const violations: string[] = [];
    const scan = async (tab: string): Promise<void> => {
        violations.push(...(await controlLineViolations(page)).map(v => `[${tab}] ${v}`));
    };

    // 选项生成页（默认激活）：字段行与卡底
    await expect(page.locator('.tt-tab-container--visible[data-tab-id="choice-settings"]')).toBeVisible();
    await scan('选项生成');

    // API 页：经 UI 造一个服务商（服务商行的编辑/删除钮）再进编辑卡
    // （拉清单/只保留勾选/保存取消/过滤框），任务网格行（批量行与任务行）恒在
    await tabs.filter({ hasText: 'API' }).click();
    await page.locator('.tt-btn', { hasText: '新增服务商' }).click();
    await page.getByLabel('地址', { exact: true }).fill('https://example.invalid/v1');
    await page.locator('.tt-btn', { hasText: '保存' }).click();
    await expect(page.locator('.tt-api-row')).toHaveCount(1);
    await page.locator('.tt-api-row .tt-btn', { hasText: '编辑' }).click();
    await expect(page.locator('.tt-api-model-filter')).toBeVisible();
    await scan('API');

    // 人设页：生成按钮行夹在两个大编辑区之间
    await tabs.filter({ hasText: '人设' }).click();
    await scan('人设');

    // 日志页：记录没有不经网络的 UI 产路（生成要走端点），经壳 app 的
    // pinia 直写一条再展开（复制全文钮在实线分隔下）
    await tabs.filter({ hasText: '日志' }).click();
    await page.evaluate(() => {
        interface StoreLike { commit(record: unknown): void }
        interface AppLike { config: { globalProperties: { $pinia: { _s: Map<string, StoreLike> } } } }
        const host = document.getElementById('ttToolkitShell')?.parentElement as (HTMLElement & { __vue_app__?: AppLike }) | null;
        host?.__vue_app__?.config.globalProperties.$pinia._s.get('tt-runlog')?.commit({
            at: new Date().toISOString(), task: 'choice', model: 'm', ok: true, durationMs: 1,
            endpointUrl: 'https://example.invalid/v1', contract: 'openai', stream: true, requestText: 'q', responseText: 'r',
        });
    });
    await page.locator('.tt-runlog-row').first().click();
    await expect(page.locator('.tt-runlog-body')).toBeVisible();
    await scan('日志');

    expect(violations, '带边框控件贴线（< 8px）').toEqual([]);
});

// ---- 右栏停靠（壳几何镜像宿主三列：宽度＝(100dvw - --sheldWidth - 2px)/2） ----

interface HarnessUi {
    setChatWidth(vw: number): void;
}

/** 仿酒馆「聊天宽度」滑块：power-user.js applyChatWidth 把 `${chat_width}vw`
 * 写进 documentElement 的 --sheldWidth；harness 同形接口。 */
async function setChatWidth(page: Page, vw: number): Promise<void> {
    await page.evaluate(v => {
        (window as unknown as { __TT_HARNESS_UI__: HarnessUi }).__TT_HARNESS_UI__.setChatWidth(v);
    }, vw);
}

test('右栏停靠：壳贴视口右缘、顶在顶栏下、不压聊天栏，宽度跟随聊天栏宽', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await openShell(page);
    for (const vw of [50, 36, 60]) {
        await setChatWidth(page, vw);
        const g = await page.evaluate(() => {
            const s = document.querySelector('#ttToolkitShell')!.getBoundingClientRect();
            const chat = document.querySelector('#sheld')!.getBoundingClientRect();
            const topBar = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--topBarBlockSize'));
            return { left: s.left, right: s.right, top: s.top, bottom: s.bottom, width: s.width, chatRight: chat.right, vw: innerWidth, vh: innerHeight, topBar };
        });
        const expected = Math.max(260, (g.vw - (g.vw * vw) / 100 - 2) / 2);
        expect(g.width, `--sheldWidth=${vw}vw：壳宽＝宿主右栏公式`).toBeCloseTo(expected, 0);
        expect(g.right, '右缘贴视口').toBeCloseTo(g.vw, 0);
        expect(g.top, '顶在顶栏下').toBeCloseTo(g.topBar, 0);
        expect(g.bottom, '底缘贴视口（-1px 同 #sheld）').toBeCloseTo(g.vh - 1, 0);
        expect(g.left, '不压聊天栏').toBeGreaterThanOrEqual(g.chatRight);
    }
    // 聊天栏近满宽（含手机竖屏强制满宽）：栏宽趋 0，壳压到 260px 地板、压在
    // 正文右侧——保可用不保不遮挡（用户裁决：只做默认停靠，不做浮动态）
    await setChatWidth(page, 90);
    const floored = await page.evaluate(() => document.querySelector('#ttToolkitShell')!.getBoundingClientRect().width);
    expect(floored, '地板 260px').toBeCloseTo(260, 0);
});

test('窄栏重排：任务网格按壳宽断点换行（≤380 与 ≤600 两行 / >600 单行表头）', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await openShell(page);
    await page.getByRole('tab', { name: 'API' }).click();
    const probe = async (vw: number) => {
        await setChatWidth(page, vw);
        return page.evaluate(() => {
            const shell = document.querySelector('#ttToolkitShell')!.getBoundingClientRect().width;
            const head = document.querySelector('.tt-task-grid-head')!;
            const row = document.querySelector('.tt-task-grid-row:not(.tt-task-grid-head):not(.tt-task-batch)')!;
            // 行数＝竖向区间合并后的段数（grid-area 的 ident 不会解析成行号，不能读
            // gridRowStart；同一行各格因 align-items:center 顶边不齐，按区间重叠合并）
            const tops = [...row.children].map(c => c.getBoundingClientRect()).sort((a, b) => a.top - b.top);
            let lines = 0;
            let bottom = -Infinity;
            for (const r of tops) {
                if (r.top >= bottom - 1) lines += 1;
                bottom = Math.max(bottom, r.bottom);
            }
            const label = getComputedStyle(row.querySelector('.tt-cell-label')!).display !== 'none';
            // 批量行模型下拉是否占满网格内容宽（两行布局下模型占整行）
            const sel = document.querySelector('.tt-task-batch .tt-task-grid-cell--model .tt-ctrl')!.getBoundingClientRect();
            const batchRow = document.querySelector('.tt-task-batch')!.getBoundingClientRect();
            const cs = getComputedStyle(document.querySelector('.tt-task-batch')!);
            const content = batchRow.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
            return { shell, headShown: getComputedStyle(head).display !== 'none', lines, label, batchSelectFullWidth: Math.abs(sel.width - content) < 2 };
        });
    };
    // 容器查询量壳内容盒（＝border-box − 12px 边框＋内边距）
    const narrow = await probe(62);
    expect(narrow.shell).toBeLessThanOrEqual(392);
    expect(narrow, '≤380：两行、表头隐去、内联标签').toMatchObject({ headShown: false, label: true, lines: 2 });
    expect(narrow.batchSelectFullWidth, '批量模型下拉整行占满').toBe(true);
    const mid = await probe(36);
    expect(mid.shell).toBeGreaterThan(392);
    expect(mid.shell).toBeLessThanOrEqual(612);
    expect(mid, '≤600：两行、表头隐去、内联标签').toMatchObject({ headShown: false, label: true, lines: 2 });
    expect(mid.batchSelectFullWidth, '批量模型下拉整行占满').toBe(true);
    const wide = await probe(23);
    expect(wide.shell).toBeGreaterThan(612);
    expect(wide, '>600：单行＋表头、内联标签隐去').toMatchObject({ headShown: true, label: false, lines: 1 });
});

// ---- 任务模型下拉（原生 optgroup 单写通道）----

/** 模型清单端点 stub：fetchModels 双候选探测首中 base/v1/models（extractModelList 认 OpenAI 信封）。 */
const MODEL_FIXTURE_HOST = 'https://e2e-fixtures.invalid';

/** 经 UI 建一个带模型清单的服务商（拉清单走路由拦截，不碰真网络）。 */
async function createProviderWithModels(page: Page, models: string[]): Promise<void> {
    await openShell(page);
    await page.route(`${MODEL_FIXTURE_HOST}/**`, route => route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: models.map(id => ({ id })) }),
    }));
    await page.getByRole('tab', { name: 'API' }).click();
    await page.locator('.tt-btn', { hasText: '新增服务商' }).click();
    await page.getByLabel('地址', { exact: true }).fill(`${MODEL_FIXTURE_HOST}/v1`);
    await page.locator('.tt-btn', { hasText: '保存' }).click();
    await page.locator('.tt-api-row .tt-btn', { hasText: '编辑' }).click();
    await page.locator('.tt-btn', { hasText: '拉模型清单' }).click();
    await expect(page.locator('.tt-api-notice')).toContainText('已拉取');
    // 拉到的清单只在草稿里，保存才落盘（取消＝丢弃）
    await page.locator('.tt-btn-row .tt-btn', { hasText: '保存' }).click();
    await expect(page.locator('.tt-api-row')).toContainText('个模型');
}

/** 任务网格的任务行（表头与批量行同挂 .tt-task-grid-row，按类名剔除）。 */
function taskRows(page: Page): ReturnType<Page['locator']> {
    return page.locator('.tt-task-grid-row:not(.tt-task-grid-head):not(.tt-task-batch)');
}

/** 任务网格第 n 个任务行的模型下拉。 */
function taskModelSelect(page: Page, index: number): ReturnType<Page['locator']> {
    return taskRows(page).nth(index).locator('select[aria-label="模型"]');
}

test('模型下拉：选中即写齐服务商＋模型，批量应用写穿两行', async ({ page }) => {
    // 含 " 与 \ 的模型 ID：option value 走 JSON 二元组编码，任意字符不歧义
    await createProviderWithModels(page, ['weird"mod\\x', 'plain-model']);
    const sel = taskModelSelect(page, 0);
    await sel.selectOption({ label: 'weird"mod\\x' });
    const state = await sel.evaluate(el => {
        const s = el as HTMLSelectElement;
        return { text: s.selectedOptions[0]?.textContent, index: s.selectedIndex };
    });
    expect(state.index).toBeGreaterThanOrEqual(0);
    expect(state.text).toBe('weird"mod\\x');
    // 选中即写档：该行不再是未配置态
    await expect(taskRows(page).nth(0).locator('.tt-ui-status')).toHaveCount(0);
    // 批量行选同一模型 → 应用到全部任务 → 两行同写、均无「未配置」
    await page.locator('.tt-task-batch select[aria-label="批量模型"]').selectOption({ label: 'weird"mod\\x' });
    await page.locator('.tt-task-batch-actions .tt-btn').click();
    for (const i of [0, 1]) {
        const s = taskModelSelect(page, i);
        await expect(s).toHaveValue(/weird/);
        await expect(taskRows(page).nth(i).locator('.tt-ui-status')).toHaveCount(0);
    }
});

test('模型下拉：档案模型不在清单仍显示；批量行随服务商删除失效', async ({ page }) => {
    await createProviderWithModels(page, ['plain-model', 'spare-model']);
    const sel = taskModelSelect(page, 0);
    await sel.selectOption({ label: 'plain-model' });
    // 清单收窄：只保留 spare-model → 档案里的 plain-model 掉出清单
    await page.locator('.tt-api-row .tt-btn', { hasText: '编辑' }).click();
    await page.locator('.tt-api-model-item', { hasText: 'spare-model' }).locator('input').check();
    await page.locator('.tt-btn', { hasText: '只保留勾选' }).click();
    await page.locator('.tt-btn-row .tt-btn', { hasText: '保存' }).click();
    // 任务行仍显示真实生效的 plain-model（不空白）
    const state = await sel.evaluate(el => {
        const s = el as HTMLSelectElement;
        return { text: s.selectedOptions[0]?.textContent, index: s.selectedIndex };
    });
    expect(state.index).toBeGreaterThanOrEqual(0);
    expect(state.text).toBe('plain-model');
    // 批量行先选一个模型；删服务商 → 草稿失效清回「（未选择）」且按钮 disabled
    await page.locator('.tt-task-batch select[aria-label="批量模型"]').selectOption({ label: 'spare-model' });
    page.on('dialog', dialog => void dialog.accept());
    await page.locator('.tt-api-row .tt-btn--danger', { hasText: '删除' }).click();
    await expect(page.locator('.tt-task-batch select[aria-label="批量模型"]')).toHaveValue('');
    await expect(page.locator('.tt-task-batch-actions .tt-btn')).toBeDisabled();
});
