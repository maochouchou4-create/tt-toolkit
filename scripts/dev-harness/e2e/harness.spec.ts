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
