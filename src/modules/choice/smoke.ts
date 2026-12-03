/**
 * node 冒烟的 choice 机判部分（只锁契约）：存档安全／金钱与时间／用户可见
 * 行为／组装契约四个面。直接驱动生成管线与引擎纯函数（合成源与假网络——
 * 不依赖宿主在场数据，断言确定性），与浏览器真实数据共用同一条代码路径
 * （dist 加载即覆盖）。输出 PASS/FAIL 行供 scripts/smoke.mjs 收口断言；
 * PASS 行数精确计数（CHOICE_PASS_EXPECTED），增删断言同步 bump。
 *
 * 不进机器锁的面（写法对照段、解析器分支矩阵、文案散文、请求形状常量、
 * runlog 独立记录面等）归 diff 评审与浏览器验收——本套件每条断言对应一项
 * 用户可见契约，见各段注释。
 */
import { assembleMessages, DEFAULT_PROMPT_CONFIGS, type AssemblySources, type HistoryEntry } from '@/prompts';
import { TASK_PARAMS } from '@/modules/apis/task-defaults';
import { mutateTaskProfiles, readTaskProfiles, writeTaskProfiles, type TaskProfilesDomain } from '@/modules/apis/task-profiles';
import { useRunlogStore } from '@/modules/runlog/store';
import { createEndpoint, readApiDomain, writeApiDomain } from '@/modules/apis/storage';
import { applyTransitionSeat, recoverOptionsFromReasoning, type ParsedOption } from './parse';
import { choiceStorage, DEFAULT_GEN_PARAMS, GEN_PARAM_LIMITS } from './api';
import { applyOption, cancelGeneration, generateOptions } from './generator';
import { clearFloorOptions, latestAssistantFloorIndex, readFloorOptions, writeFloorOptions } from './persist';
import { useChoiceStore } from './store';

const failures: string[] = [];

function check(label: string, ok: boolean, detail = ''): void {
    console.info(`[choice-smoke] ${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` —— ${detail}` : ''}`);
    if (!ok) failures.push(label);
}

/** choice 行档案单行写（夹具用；其余行不动）。 */
function setChoiceProfile(providerId: string, model: string): void {
    mutateTaskProfiles(profiles => {
        profiles.choice = { providerId, model };
    });
}

function syntheticSources(): AssemblySources {
    const history: HistoryEntry[] = [
        { role: 'user', content: '「你昨晚去哪了？」我盯着她问。' },
        { role: 'assistant', content: '她垂下眼帘，手指绕着发梢：「就是……出去走了走而已。」' },
    ];
    return {
        persona: '王玉，28 岁的普通上班族，性格谨慎多疑。',
        charDescription: '林霜，表面温婉的同事，实则背负秘密。',
        charPersonality: '表面温和，回避直接冲突。',
        charScenario: '现代都市职场。',
        charName: '林霜',
        userName: '王玉',
        worldInfoBefore: '【公司】一栋老写字楼，午休时天台常有独处的人。',
        worldInfoAfter: '',
        worldInfoDepthBefore: '【三年前】她曾与斗篷人有过一面之缘。',
        worldInfoDepthAfter: '',
        history,
        externalSlots: [{ key: '1_memory', value: '此前剧情摘要：两人在酒馆发生过争执。' }],
        count: 4,
        minChars: 10,
        maxChars: 60,
        guide: '',
    };
}

/** 注入段判定：独占一行的 <tag>（子串判会被模板正文的合法引用骗过）。 */
const SEGMENT_LINE_PATTERN = /^<([a-z_]+)>$/gm;

function segmentTagsIn(text: string): string[] {
    return [...text.matchAll(SEGMENT_LINE_PATTERN)].map(m => m[1]);
}

// ---------------------------------------------------------------------------
// 存档安全：gen 数值键边界钳制（normalize 与设置页同源）
// ---------------------------------------------------------------------------

/** gen 数值键钳制：手改存档的越界/非数值经任一读写通道钳回——count 会进
 * {{count}} 占位符，穿透＝越界值直落提示词。每个数值键一条断言。 */
function runGenParamChecks(): void {
    choiceStorage.updateGenParams({ count: 99 as unknown as number });
    const countMax = choiceStorage.readGen().count;
    choiceStorage.updateGenParams({ count: 'abc' as unknown as number });
    const nonNumberRecovered = choiceStorage.readGen().count;
    check(
        `gen 钳制：count 越界钳回上限 ${GEN_PARAM_LIMITS.count.max}、非数回落默认 ${DEFAULT_GEN_PARAMS.count}`,
        countMax === GEN_PARAM_LIMITS.count.max && nonNumberRecovered === DEFAULT_GEN_PARAMS.count,
        `count=${countMax} 非数恢复=${nonNumberRecovered}`,
    );
    choiceStorage.updateGenParams({ minChars: -5 });
    const minClamped = choiceStorage.readGen().minChars;
    check(
        `gen 钳制：minChars 越界钳回下限 ${GEN_PARAM_LIMITS.minChars.min}`,
        minClamped === GEN_PARAM_LIMITS.minChars.min,
        `min=${minClamped}`,
    );
    choiceStorage.updateGenParams({ maxChars: 99999 });
    const maxClamped = choiceStorage.readGen().maxChars;
    check(
        `gen 钳制：maxChars 越界钳回上限 ${GEN_PARAM_LIMITS.maxChars.max}`,
        maxClamped === GEN_PARAM_LIMITS.maxChars.max,
        `max=${maxClamped}`,
    );
    choiceStorage.updateGenParams({
        count: DEFAULT_GEN_PARAMS.count,
        minChars: DEFAULT_GEN_PARAMS.minChars,
        maxChars: DEFAULT_GEN_PARAMS.maxChars,
    });
}

// ---------------------------------------------------------------------------
// 组装契约：注入段在场＋生成要求三态＋零占位符残留
// ---------------------------------------------------------------------------

function runAssemblyChecks(): void {
    const config = DEFAULT_PROMPT_CONFIGS.choice;
    const sources = syntheticSources();
    const result = assembleMessages(config.modules, sources);
    const allText = result.messages.map(m => m.content).join('\n');
    const allSegments = segmentTagsIn(allText);

    check('组装契约：人设注入在场（<persona> 段含 persona 正文）',
        allSegments.includes('persona') && allText.includes('王玉，28 岁'));
    check('组装契约：角色卡注入在场（<character>/<personality>/<scenario> 三段）',
        allSegments.includes('character') && allText.includes('林霜，表面温婉')
        && allSegments.includes('personality') && allText.includes('表面温和，回避直接冲突')
        && allSegments.includes('scenario') && allText.includes('现代都市职场'),
        `段=${allSegments.join(',')}`);
    check('组装契约：世界书注入在场（<world_info> 段＋深度桶）',
        allSegments.includes('world_info') && allText.includes('一栋老写字楼') && allText.includes('【三年前】'));
    check('组装契约：聊天历史注入（末条 AI 楼层 <current_scene> 包裹）',
        allSegments.includes('current_scene') && allText.includes('她垂下眼帘'));
    check('组装契约：外部槽位注入（<external_memory> 段逐槽位标注）',
        allSegments.includes('external_memory') && allText.includes('[槽位 1_memory]') && allText.includes('两人在酒馆发生过争执'));

    // 生成要求（会话内存态）三态：空＝段缺席零展开；填＝段带原文、
    // guide_count 按 (count-1)/2 上取整（4→2、6→3）；count=1 只剩转场席＝视为空
    const guideText = '多写一点茶室里的对话';
    const guideEmptyText = assembleMessages(config.modules, { ...sources, guide: '' }).messages.map(m => m.content).join('\n');
    check('生成要求空：注入段缺席、零 {{ 残留、无「顺着」引用',
        !segmentTagsIn(guideEmptyText).includes('user_guide') && !guideEmptyText.includes('{{') && !guideEmptyText.includes('顺着'));
    const guideOnText = assembleMessages(config.modules, { ...sources, guide: guideText }).messages.map(m => m.content).join('\n');
    const guideSixText = assembleMessages(config.modules, { ...sources, guide: guideText, count: 6 }).messages.map(m => m.content).join('\n');
    check('生成要求填（count=4→2 条、count=6→3 条）：注入段含原文、guide_count=(count-1)/2 上取整展开',
        segmentTagsIn(guideOnText).includes('user_guide') && guideOnText.includes(guideText)
        && guideOnText.includes('至少 2 条顺着') && guideOnText.includes('其中 2 条顺着它写')
        && guideSixText.includes('至少 3 条顺着') && guideSixText.includes('其中 3 条顺着它写'));
    const guideOneText = assembleMessages(config.modules, { ...sources, guide: guideText, count: 1 }).messages.map(m => m.content).join('\n');
    check('生成要求填但 count=1（只剩转场席）：视为空、注入段缺席',
        !segmentTagsIn(guideOneText).includes('user_guide') && !guideOneText.includes('顺着') && !guideOneText.includes(guideText));

    check('组装契约：组装产物零 {{ 占位符残留', !allText.includes('{{'));
}

// ---------------------------------------------------------------------------
// 元素级恢复夹具（实锤截断形态的脱敏重写）
// ---------------------------------------------------------------------------

/** 调试固定畸形样本：思维链前缀＋模型无视 JSON 契约的括号格式输出
 * （[]/【】混用）——确定性走括号回退路径，解析出 4 条带标题选项。 */
const DEBUG_MALFORMED_RAW = [
    '<think>用户要 4 条行动选项。JSON 格式太容易出错了，直接按老格式写标题括号吧。</think>',
    '[推开酒馆的门]你推开那扇厚重的木门，热浪与喧闹扑面而来。',
    '[向老板打听]你挤到吧台前，压低声音问老板：「最近有没有见过一个穿斗篷的人？」',
    '【查看告示牌】你瞥见墙角的告示牌上贴着一张新的悬赏令。',
    '[转身离开]你环顾一圈后转身走出酒馆，决定去别处寻找线索。',
].join('\n');

/** 流式桩：按帧序列回 SSE（与 persona smoke 的 fakeSSEStream 同构，带 cancel）。 */
function sseResponseOf(frames: string[]): Response {
    const encoder = new TextEncoder();
    const queue = frames.map(f => encoder.encode(f));
    return {
        ok: true,
        status: 200,
        body: {
            getReader: () => ({
                read: async () => queue.length > 0 ? { done: false, value: queue.shift() } : { done: true },
                cancel: async () => undefined,
            }),
        },
    } as unknown as Response;
}

/** 单帧 data 载荷：delta 任意键（content / reasoning_content），可选 finish_reason。 */
function frameOf(delta: Record<string, string>, finish?: string): string {
    return `data: ${JSON.stringify({ choices: [{ delta, ...(finish ? { finish_reason: finish } : {}) }] })}\n\n`;
}

const RECOVERY_VALID_JSON = JSON.stringify({ options: [
    { title: '推门而入', content: '你推开门，走进昏暗的房间。' },
    { title: '转身离开', content: '你转身离开，脚步声在走廊里回荡。' },
    { title: '敲三下', content: '你抬手在门板上敲了三下，等待回应。' },
    { title: '转场推进', content: '翌日清晨，天色刚亮。' },
] });

/** 端到端挂锚前置：生成恒锚起点末条 assistant 楼，node 冒烟起始聊天为空
 * 就无处落档——先造两楼。 */
function seedAnchorFloors(stubs: SmokeStubs | null): void {
    if (stubs) {
        stubs.getContext().chat = [
            { mes: '（角色卡开场白）', is_user: false },
            { mes: 'AI 的真实回复正文。', is_user: false },
        ];
    }
}

/** 端点/档案快照的装还（各端到端段共用）。 */
function useSmokeEndpoint(name: string): { savedEndpoints: ReturnType<typeof readApiDomain>; savedProfilesJson: string } {
    const savedEndpoints = readApiDomain();
    const savedProfilesJson = JSON.stringify(readTaskProfiles());
    const endpoint = savedEndpoints[0] ?? createEndpoint(name);
    if (savedEndpoints.length === 0) writeApiDomain([endpoint]);
    setChoiceProfile(endpoint.id, endpoint.models[0] ?? 'smoke-model');
    return { savedEndpoints, savedProfilesJson };
}

function restoreEndpointState(savedEndpoints: ReturnType<typeof readApiDomain>, savedProfilesJson: string): void {
    writeTaskProfiles(JSON.parse(savedProfilesJson) as TaskProfilesDomain);
    if (savedEndpoints.length === 0) writeApiDomain([]);
}

// ---------------------------------------------------------------------------
// 金钱/时间：空正文回收与补发（上游思考模式「答案写进思维链、正文零字节」
// 形态，deepseek-ai/DeepSeek-V3 #1673；用户裁决保思考、宁多重试）
// ---------------------------------------------------------------------------

async function runReasoningRecoveryChecks(): Promise<void> {
    // 回收器纯函数：只认思维链里末个 "options":[…] 字面量（草稿/格式说明/
    // 未定稿清单 [标题] 都不采——回收错的比补发一次更糟）
    const draft = '{"options":[{"title":"草稿","content":"被否掉的草稿"}]}';
    const reasoning = `用户要 3 条选项。先想想……格式是 {"options":[...]}，字段 title/content。\n草稿：${draft}\n不对，语气太干了，重写：\n最终答案：\n${RECOVERY_VALID_JSON}\n就这些。`;
    const recovered = recoverOptionsFromReasoning(reasoning, 3);
    const proseOnly = '备选：[推门] [离开] [敲三下]\n还得再想想，没定稿。';
    check('思维链回收：只认末个 "options":[…] 字面量得 3 条；无 JSON 定稿（备选清单散文）→ null 不凑数',
        recovered !== null && recovered.path === 'json' && recovered.options.length === 3 && recovered.options[0]?.title === '推门而入'
        && recoverOptionsFromReasoning(proseOnly, 3) === null && recoverOptionsFromReasoning('', 3) === null,
        `report=${recovered ? `${recovered.path}/${recovered.options.map(o => o.title).join(',')}` : 'null'}`);

    // 端到端（generateOptions 管线，假网络）：③回收成功不补发 ④补发一次
    // 成功 ⑤两次都空报错。补发是真实的一次重请求＝真金成本，恰一次不循环。
    const stubs = smokeStubs();
    seedAnchorFloors(stubs);
    const { savedEndpoints, savedProfilesJson } = useSmokeEndpoint('回收冒烟端点');
    const runlog = useRunlogStore();
    const store = useChoiceStore();
    const originalFetch = globalThis.fetch;
    try {
        // ③ 正文空＋思维链有 JSON → 回收成功，不补发
        runlog.clear();
        let calls3 = 0;
        globalThis.fetch = (async () => {
            calls3++;
            return sseResponseOf([
                frameOf({ reasoning_content: '想好了，最终答案：' }),
                frameOf({ reasoning_content: RECOVERY_VALID_JSON }),
                frameOf({ content: '' }, 'stop'),
                'data: [DONE]\n\n',
            ]);
        }) as unknown as typeof fetch;
        store.$reset();
        await generateOptions();
        const stored3 = readFloorOptions(latestAssistantFloorIndex() ?? -1);
        const rec3 = runlog.records[0];
        check('空正文回收：正文空＋思维链有 JSON → 回收成功不补发（fetch 恰 1 次）、4 条落档、记录 recovery=reasoning',
            calls3 === 1 && store.phase === 'idle' && stored3?.options.length === 4
            && rec3?.ok === true && rec3?.recovery === 'reasoning' && rec3?.parsePath === 'json' && rec3?.optionCount === 4,
            `calls=${calls3} phase=${store.phase} stored=${stored3?.options.length ?? 0}`);

        // ④ 正文空＋思维链无可回收 JSON → 同配置补发一次成功
        runlog.clear();
        let calls4 = 0;
        globalThis.fetch = (async () => {
            calls4++;
            return calls4 === 1
                ? sseResponseOf([frameOf({ reasoning_content: '备选：[推门] [离开]，还没定稿' }), frameOf({ content: '' }, 'stop'), 'data: [DONE]\n\n'])
                : sseResponseOf([frameOf({ content: RECOVERY_VALID_JSON }), frameOf({ content: '' }, 'stop'), 'data: [DONE]\n\n']);
        }) as unknown as typeof fetch;
        store.$reset();
        await generateOptions();
        const stored4 = readFloorOptions(latestAssistantFloorIndex() ?? -1);
        const [rec4a, rec4b] = runlog.records;
        check('空正文补发：思维链无可回收 JSON → 同配置补发一次成功（fetch 恰 2 次）、首发失败留痕「补发」、补发记录 recovery=resend',
            calls4 === 2 && store.phase === 'idle' && stored4?.options.length === 4 && runlog.records.length === 2
            && rec4a?.ok === false && (rec4a?.error ?? '').includes('补发') && rec4a?.recovery === undefined
            && rec4b?.ok === true && rec4b?.recovery === 'resend' && rec4b?.optionCount === 4,
            `calls=${calls4} phase=${store.phase} recs=${runlog.records.map(r => `${String(r.ok)}/${r.recovery ?? '-'}`).join('|')}`);

        // ⑤ 两次都空 → 恰补发一次不循环，报错指名真因
        runlog.clear();
        let calls5 = 0;
        globalThis.fetch = (async () => {
            calls5++;
            return sseResponseOf([frameOf({ reasoning_content: '想了想，没写出 JSON' }), frameOf({ content: '' }, 'stop'), 'data: [DONE]\n\n']);
        }) as unknown as typeof fetch;
        store.$reset();
        await generateOptions();
        const [rec5a, rec5b] = runlog.records;
        check('空正文两次都空：恰补发一次不循环（fetch 恰 2 次）、错误文案指名真因、两条记录都失败',
            calls5 === 2 && store.phase === 'error' && (store.error ?? '').includes('思维链') && (store.error ?? '').includes('补发') && (store.error ?? '').includes('答案写进思维链')
            && runlog.records.length === 2 && rec5a?.ok === false && rec5b?.ok === false && (rec5b?.error ?? '').includes('模型未返回任何内容'),
            `calls=${calls5} phase=${store.phase} error=${(store.error ?? '').slice(0, 60)}`);
    } finally {
        globalThis.fetch = originalFetch;
        restoreEndpointState(savedEndpoints, savedProfilesJson);
        store.$reset();
    }
}

// ---------------------------------------------------------------------------
// 金钱/时间：转场席拆分与缺席补发（转场席＝模型产物，玩家点它发出的就是
 // 这段正文；缺席补发一次＝真金成本，恰一次不循环）
// ---------------------------------------------------------------------------

async function runTransitionSeatChecks(): Promise<void> {
    const seat = (content: string): ParsedOption => ({ title: ' 转场推进 ', content });
    const styles: ParsedOption[] = [
        { title: '推门而入', content: '你推开门，走进昏暗的房间。' },
        { title: '转身离开', content: '你转身离开，脚步声在走廊里回荡。' },
    ];

    // 整理器纯函数面（席无条件生效）：在场移末位保序、重复席只留一条、
    // 缺席如实报 missing 原样不造席（造出来只能是套话）
    const moved = applyTransitionSeat([styles[0]!, seat('翌日清晨。'), styles[1]!]);
    const dup = applyTransitionSeat([seat('第一条'), styles[0]!, seat('第二条')]);
    const missing = applyTransitionSeat(styles);
    check('转场席整理器：在场移末位、重复席只留一条（duplicates=1）、缺席 seat=missing 原样不造席',
        moved.seat === 'ok' && moved.options.map(o => o.title.trim()).join(',') === '推门而入,转身离开,转场推进'
        && dup.seat === 'ok' && dup.options.length === 2 && dup.options[1]?.content === '第一条' && dup.duplicates === 1
        && missing.seat === 'missing' && missing.options === styles,
        `moved=${moved.options.map(o => o.title.trim()).join(',')} dup=${dup.duplicates} missing=${missing.seat}`);

    // 端到端：漏席 → 同配置补发一次成功，席位无论模型放哪都落末位
    const stubs = smokeStubs();
    seedAnchorFloors(stubs);
    const { savedEndpoints, savedProfilesJson } = useSmokeEndpoint('转场席冒烟端点');
    const runlog = useRunlogStore();
    const store = useChoiceStore();
    const originalFetch = globalThis.fetch;
    const jsonOf = (options: ParsedOption[]): string => JSON.stringify({ options });
    const sseOf = (json: string): Response => sseResponseOf([frameOf({ content: json }), frameOf({ content: '' }, 'stop'), 'data: [DONE]\n\n']);
    try {
        runlog.clear();
        let calls = 0;
        globalThis.fetch = (async () => {
            calls++;
            return sseOf(calls === 1 ? jsonOf(styles) : jsonOf([seat('翌日清晨，你回到茶室。'), styles[0]!, styles[1]!]));
        }) as unknown as typeof fetch;
        store.$reset();
        await generateOptions();
        const stored = readFloorOptions(latestAssistantFloorIndex() ?? -1);
        const [rec1, rec2] = runlog.records;
        check('转场席端到端：漏席 → 同配置补发一次（fetch 恰 2 次）、首发失败留痕「转场推进」、补发 recovery=resend、席位落末位',
            calls === 2 && store.phase === 'idle' && stored?.options.length === 3 && stored.options[2]?.title === '转场推进'
            && rec1?.ok === false && (rec1?.error ?? '').includes('转场推进') && rec2?.ok === true && rec2?.recovery === 'resend',
            `calls=${calls} phase=${store.phase} stored=${stored?.options.map(o => o.title.trim()).join(',') ?? '-'}`);
    } finally {
        globalThis.fetch = originalFetch;
        restoreEndpointState(savedEndpoints, savedProfilesJson);
        store.$reset();
    }
}

// ---------------------------------------------------------------------------
// 金钱/时间：生成超时与取消两语义分流
// ---------------------------------------------------------------------------

async function runTimeoutChecks(): Promise<void> {
    const { savedEndpoints, savedProfilesJson } = useSmokeEndpoint('超时冒烟端点');
    const runlog = useRunlogStore();
    const store = useChoiceStore();
    const originalFetch = globalThis.fetch;
    const originalSetTimeout = globalThis.setTimeout;
    let fetchEntered = false;
    // 挂起 fetch 桩照真实 fetch 的中止语义：收到 abort（或进场已中止）即以
    // AbortError 拒绝——不这样桩就测不出到点中止的后果（死端点正是请求发出
    // 后再无动静）
    const hangingFetch = (): typeof fetch => (async (_url: string, init?: RequestInit) => {
        fetchEntered = true;
        return new Promise((_resolve, reject) => {
            const fail = (): void => {
                const aborted = new Error('The operation was aborted.');
                aborted.name = 'AbortError';
                reject(aborted);
            };
            if (init?.signal?.aborted) fail();
            else init?.signal?.addEventListener('abort', fail);
        });
    }) as unknown as typeof fetch;
    try {
        // 到点中止：不真等 300 秒——命中该档延时的 setTimeout 改为手动触发，
        // 「到点中止」因此同步可测
        const delays: number[] = [];
        globalThis.fetch = hangingFetch();
        globalThis.setTimeout = ((handler: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
            delays.push(Number(delay));
            if (Number(delay) === TASK_PARAMS.choice.timeoutSec * 1000) {
                handler(...args);
                return 0;
            }
            return originalSetTimeout(handler, delay, ...args);
        }) as unknown as typeof setTimeout;
        runlog.clear();
        store.$reset();
        await generateOptions();
        const timeoutRecord = runlog.records[runlog.records.length - 1];
        check('生成超时：装 300 秒上限（delays 机判）、到点按失败报出（错误态＋runlog ok=false），不误报「已取消」',
            TASK_PARAMS.choice.timeoutSec === 300 && delays.includes(300_000)
            && store.phase === 'error' && store.error.includes('请求超时（300 秒）') && !store.error.includes('已取消')
            && !!timeoutRecord && !timeoutRecord.ok && (timeoutRecord.error ?? '').includes('请求超时（300 秒）'),
            `delays=${JSON.stringify(delays)} phase=${store.phase}`);

        // 外部取消（真实定时器，只等请求发出）：仍归「已取消」——与超时语义
        // 分流，用户按了取消不能被报成端点故障
        globalThis.setTimeout = originalSetTimeout;
        fetchEntered = false;
        globalThis.fetch = hangingFetch();
        runlog.clear();
        store.$reset();
        const pending = generateOptions();
        for (let i = 0; i < 100 && !fetchEntered; i++) {
            await new Promise(resolve => originalSetTimeout(resolve, 5));
        }
        cancelGeneration();
        await pending;
        check('生成取消：外部取消报「已取消」（与超时语义分流）',
            store.phase === 'error' && store.error === '已取消',
            `phase=${store.phase} error=${store.error}`);
    } finally {
        globalThis.fetch = originalFetch;
        globalThis.setTimeout = originalSetTimeout;
        restoreEndpointState(savedEndpoints, savedProfilesJson);
        store.$reset();
    }
}

// ---------------------------------------------------------------------------
// 冒烟 stub 访问（scripts/smoke.mjs 注入；类型只声明本文件用到的面）
// ---------------------------------------------------------------------------

interface SendSurfaceStub {
    writes: string[];
    sends: string[];
    seed(text: string): void;
    install(): void;
    uninstall(): void;
}

interface SmokeStubs {
    eventSource: { emit(type: string, ...args: unknown[]): unknown };
    getContext(): { chat: unknown[] };
    saveChatCalls: number;
    sendSurface: SendSurfaceStub;
}

function smokeStubs(): SmokeStubs | null {
    return (globalThis as { __TT_SMOKE_STUBS__?: SmokeStubs }).__TT_SMOKE_STUBS__ ?? null;
}

// ---------------------------------------------------------------------------
// 用户可见行为：自动生成守卫链（表驱动）＋happy path＋重入拒绝
// ---------------------------------------------------------------------------

async function runAutoGenerateChecks(): Promise<void> {
    const stubs = smokeStubs();
    const store = useChoiceStore();
    if (!stubs) {
        check('自动生成：冒烟 stub 在场', false, '__TT_SMOKE_STUBS__ 缺席（应在浏览器宿主外由 smoke.mjs 注入）');
        return;
    }
    check('自动生成：冒烟 stub 在场', true);
    const { savedEndpoints, savedProfilesJson } = useSmokeEndpoint('自动生成冒烟端点');
    // 清掉此前用例遗留的会话态：守卫链跳过断言的基准是 phase 停在 idle
    const staleAnchor = latestAssistantFloorIndex();
    if (staleAnchor !== null) clearFloorOptions(staleAnchor, null);
    store.$reset();
    const emitReceived = (...args: unknown[]): unknown => stubs.eventSource.emit('message_received', ...args);

    // chat 供守卫链读楼层正文：idx0 开场白、idx1 空正文、idx2 真回复
    const chat = stubs.getContext().chat as Array<{ mes?: string; is_user?: boolean }>;
    chat.length = 0;
    chat.push(
        { mes: '（角色卡开场白楼层）', is_user: false },
        { mes: '', is_user: false },
        { mes: '这是 AI 的真实回复正文。', is_user: false },
    );

    // 守卫链逐分支表驱动（全跳过）：quiet 事件、空正文、宿主伪装成正常回复
    // 的错误正文（zh-cn 同源标签＋英文硬编码兜底）、首楼（messageId===0）、
    // 分组消息纯数字串、自动生成关、任务模型未配置（console.warn 不弹 UI）
    chat.push(
        { mes: '[API 错误]\n连接目标服务失败：当前网络、VPN、代理或接口地址可能暂时不可用。', is_user: false },
        { mes: '[API Error]\nCould not connect to the target service.', is_user: false },
    );
    choiceStorage.updateGenParams({ autoGenerate: false });
    setChoiceProfile('no-such-endpoint', 'x');
    const warns: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
        warns.push(args.map(String).join(' '));
    };
    const guardCases: Array<[string, unknown[]]> = [
        ['quiet', [2, 'quiet']],
        ['空正文', [1, 'normal']],
        ['错误正文 zh-cn', [3, 'normal']],
        ['错误正文 en', [4, 'normal']],
        ['首楼', [0, 'normal']],
        ['非数字楼层', ['2', 'normal']],
        ['自动生成关', [2, 'normal']],
        ['任务模型未配置', [2, 'normal']],
    ];
    const results = guardCases.map(([name, args]) => {
        // 「未配置」分支要越过 autoGenerate 旗标才到达路由解析（旗标判据在前）
        if (name === '任务模型未配置') choiceStorage.updateGenParams({ autoGenerate: true });
        emitReceived(...args);
        return [name, store.phase === 'idle'] as const;
    });
    console.warn = origWarn;
    choiceStorage.updateGenParams({ autoGenerate: true });
    setChoiceProfile(readApiDomain()[0]?.id ?? '', readApiDomain()[0]?.models[0] ?? 'smoke-model');
    check('自动生成守卫链：全部分支跳过（quiet/空正文/错误正文 zh+en/首楼/非数字楼层/自动生成关/任务模型未配置 warn）',
        results.every(([, ok]) => ok) && warns.some(w => w.includes('自动生成跳过') && w.includes('未配置选项生成模型')),
        `phase=${store.phase} warns=${warns.length}`);

    // happy path：同步返回（emit 返回时生成已启动但远未完成＝fire-and-forget）
    const returned = emitReceived(2, 'normal');
    check('自动生成：happy path 同步返回且生成启动（fire-and-forget）',
        returned === true && store.phase === 'running',
        `returned=${String(returned)} phase=${store.phase}`);
    // 生成中二次触发：并发锁（isGenerating）拦下——重入拒绝
    const second = emitReceived(2, 'normal');
    check('自动生成：生成中二次触发被并发锁拦下（重入拒绝）',
        second === false,
        `second=${String(second)}`);

    // 等后台生成收尾（stub fetch 回固定 JSON；上限 2s 防 hang）
    for (let i = 0; i < 100 && store.phase === 'running'; i++) {
        await new Promise(r => setTimeout(r, 20));
    }
    const anchor = latestAssistantFloorIndex();
    check('自动生成：stub 端点回固定 JSON → 4 条选项落到锚楼存档',
        store.phase === 'idle' && readFloorOptions(anchor ?? -1)?.options.length === 4,
        `phase=${store.phase} count=${readFloorOptions(anchor ?? -1)?.options.length ?? 0} error=${store.error}`);

    restoreEndpointState(savedEndpoints, savedProfilesJson);
}

// ---------------------------------------------------------------------------
// 存档安全：楼层档写读、生成清档、索引漂移守门、坏档回退
// ---------------------------------------------------------------------------

async function runFloorPersistChecks(): Promise<void> {
    const stubs = smokeStubs();
    const store = useChoiceStore();
    if (!stubs) {
        check('楼层落盘：冒烟 stub 在场', false, '__TT_SMOKE_STUBS__ 缺席（应在浏览器宿主外由 smoke.mjs 注入）');
        return;
    }
    check('楼层落盘：冒烟 stub 在场', true);
    const context = stubs.getContext();
    const savedProfilesJson = JSON.stringify(readTaskProfiles());

    // 索引签名对齐 ChatMessage（宿主消息含任意附加键，extra/swipes 等）
    interface FakeMessage { mes?: string; is_user?: boolean; is_system?: boolean; extra?: Record<string, unknown>; [key: string]: unknown; }
    const msg = (mes: string, extra?: Record<string, unknown>): FakeMessage => ({ mes, is_user: false, extra });
    const optsA = [{ title: '甲', content: '做甲事' }];

    // 楼层级 roundtrip（机制底座）＋落盘通道确实被调用（saveChat 恰 +1）
    const chat1: FakeMessage[] = [msg('（角色卡开场白楼层）'), msg('AI 的真实回复正文。')];
    context.chat = chat1;
    const callsBefore = stubs.saveChatCalls;
    const written = writeFloorOptions({ index: 1, payload: { options: optsA }, expectMessage: null }) === true;
    const readBack = readFloorOptions(1);
    check('楼层落盘：写入触发 saveChat 落盘通道且 roundtrip 读回一致（options 逐字段）',
        written && stubs.saveChatCalls === callsBefore + 1
        && !!readBack && readBack.options.length === 1 && readBack.options[0]?.title === '甲' && readBack.options[0]?.content === '做甲事',
        `read=${JSON.stringify(readBack)}`);

    // 解析回退确定性＋重生成清档（假网络全链）：畸形样本（思维链前缀＋括号
    // 格式）走完整生成管线，解析确定性落回退路径；生成开始清锚楼旧档、新档
    // ＝本轮解析结果
    seedAnchorFloors(stubs);
    const originalFetch = globalThis.fetch;
    try {
        writeFloorOptions({ index: 1, payload: { options: optsA }, expectMessage: null });
        const { savedEndpoints } = useSmokeEndpoint('回退确定性冒烟端点');
        globalThis.fetch = (async () => sseResponseOf([
            frameOf({ content: DEBUG_MALFORMED_RAW }),
            frameOf({ content: '' }, 'stop'),
            'data: [DONE]\n\n',
        ])) as unknown as typeof fetch;
        store.$reset();
        await generateOptions();
        const regenAnchor = latestAssistantFloorIndex();
        const afterRegen = regenAnchor === null ? null : readFloorOptions(regenAnchor);
        const runlog = useRunlogStore();
        const record = runlog.records[runlog.records.length - 1];
        check('解析回退确定性＋重生成清档：畸形样本经假网络走完整链 → bracket_fallback 4 条落档、生成起点旧档被清、runlog 记回退路径',
            store.phase === 'idle' && !!afterRegen && afterRegen.options.length === 4 && !afterRegen.options.some(o => o.title === '甲')
            && record?.parsePath === 'bracket_fallback',
            `phase=${store.phase} oldGone=${String(!afterRegen?.options.some(o => o.title === '甲'))} count=${afterRegen?.options.length ?? 0} path=${record?.parsePath ?? '无'}`);
        restoreEndpointState(savedEndpoints, savedProfilesJson);
    } finally {
        globalThis.fetch = originalFetch;
    }

    // 生成失败路径：生成开始已清档，该楼保持无选项态（错误相位、无残留）
    writeFloorOptions({ index: 1, payload: { options: optsA }, expectMessage: null });
    setChoiceProfile('', '');
    try {
        await generateOptions();
    } finally {
        writeTaskProfiles(JSON.parse(savedProfilesJson) as TaskProfilesDomain);
    }
    check('楼层落盘：生成失败路径旧档已清且不写新档（错误相位、无残留）',
        readFloorOptions(1) === null && store.phase === 'error',
        `stored=${JSON.stringify(readFloorOptions(1))} phase=${store.phase}`);
    store.$reset();

    // 写侧守门：索引处已换成别的消息对象（宿主重渲染/删楼左移的实态）＝
    // 拒绝写入且不触发落盘——防漂移把选项写错楼
    const foreign = msg('别的消息对象');
    const mismatchCalls = stubs.saveChatCalls;
    check('楼层落盘：写前对象校验（索引漂移守门）拒绝写入且不触发落盘',
        writeFloorOptions({ index: 0, payload: { options: optsA }, expectMessage: foreign }) === false
        && readFloorOptions(0) === null && stubs.saveChatCalls === mismatchCalls,
        `calls=${stubs.saveChatCalls}`);

    // 读侧坏档回退 null＋ttlog 留痕（坏档告警走 host/ttlog——打包版无
    // devtools，纯 console 用户侧不可见；每会话一次的告警旗标打在首条上）
    context.chat = [msg('坏档楼', { ttToolkit: { choice: { options: '不是数组', parsePath: 'json' } } })];
    const badArchiveWarns: string[] = [];
    const origConsoleWarn = console.warn;
    console.warn = (...args: unknown[]) => { badArchiveWarns.push(args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')); };
    try {
        check('楼层落盘：坏档（options 非数组）回退 null＋ttlog 留痕',
            readFloorOptions(0) === null && badArchiveWarns.some(w => w.includes('存档形状不符')),
            `warns=${badArchiveWarns.length}`);
    } finally {
        console.warn = origConsoleWarn;
    }
}

// ---------------------------------------------------------------------------
// 用户可见行为：点击应用面（fill/append/send 落到宿主发送通道的文本）
// ---------------------------------------------------------------------------

const APPLY_OPTION_ASSERTION = 'applyOption 点击行为三分支（fill/append/send 落到发送通道的文本）';

async function runApplyOptionChecks(): Promise<void> {
    const stubs = smokeStubs();
    if (!stubs) {
        check(APPLY_OPTION_ASSERTION, false, '__TT_SMOKE_STUBS__ 缺席（应在浏览器宿主外由 smoke.mjs 注入）');
        return;
    }
    const option = { title: '摊牌', content: '林霜把录音笔推到桌子中央：「那就别再绕了。」' };
    const draft = '林霜已经笑了一下：';
    const last = (texts: string[]): string => texts[texts.length - 1] ?? '';
    const surface = stubs.sendSurface;
    const savedBehavior = choiceStorage.readGen().clickBehavior;
    let filled = '';
    let appended = '';
    let sent = '';
    surface.install();
    try {
        choiceStorage.updateGenParams({ clickBehavior: 'fill' });
        applyOption(option.content);
        filled = last(surface.writes);

        choiceStorage.updateGenParams({ clickBehavior: 'append' });
        surface.seed(draft);
        applyOption(option.content);
        appended = last(surface.writes);

        choiceStorage.updateGenParams({ clickBehavior: 'send' });
        applyOption(option.content);
        // 发送分支填完输入框才 fire-and-forget 发出去，等一个回合收口
        await new Promise(resolve => setTimeout(resolve, 0));
        sent = last(surface.sends);

        check(
            APPLY_OPTION_ASSERTION,
            filled === option.content
                && appended === draft + option.content
                && sent === option.content,
            `fill=${filled} append=${appended} send=${sent}`,
        );
    } finally {
        choiceStorage.updateGenParams({ clickBehavior: savedBehavior });
        surface.uninstall();
    }
}

/** 冒烟入口（main.ts node 分支调用；FAIL 清单收口断言由 scripts/smoke.mjs 计数门承接）。 */
export async function runChoiceSmoke(): Promise<void> {
    console.info('=== choice 契约机判（存档安全/金钱时间/可见行为/组装契约） ===');
    runGenParamChecks();
    runAssemblyChecks();
    await runReasoningRecoveryChecks();
    await runTransitionSeatChecks();
    await runTimeoutChecks();
    await runAutoGenerateChecks();
    await runFloorPersistChecks();
    await runApplyOptionChecks();
    if (failures.length > 0) {
        console.error(`[choice-smoke] ${failures.length} 项 FAIL：${failures.join('；')}`);
        process.exitCode = 1;
        return;
    }
    console.info('[choice-smoke] OK：契约断言全过（存档安全/金钱时间/用户可见行为/组装契约四面，清单见各 PASS 行）。');
}
