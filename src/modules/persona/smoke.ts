/**
 * node 冒烟的 persona 机判部分：全任务提示词引擎＋api 客户端形状＋
 * store 互斥＋人设写回渲染通道。
 *
 * 设计：与 choice/smoke.ts 同构（check() 打 [persona-smoke] PASS/FAIL 行，
 * scripts/smoke.mjs 收口断言）。全部走合成数据——不依赖宿主在场数据，
 * 断言确定性；与浏览器真实数据共用同一条 storage/generation 代码路径
 * （dist 加载即覆盖）。
 *
 * 本文件（连同 [persona-smoke] 这些标记）随 dist 出包：它经 persona/index.ts
 * 进 main.ts 的 node 分支，产物里跑得起来，但整份代码与全部夹具都会随发布
 * 外发给所有装扩展的人。运行时分支保证它不在浏览器里执行，却保证不了它
 * 不被人读到——所以夹具里绝不许出现真实姓名、真实 token、真实 endpoint，
 * 一律用合成值。反例素材同理：反例正文会进提示词出厂，夹具里的「素材人名」
 * 等于把真实用户素材带进发布产物（脱敏由仓外验收命令把关，见方案判据表）。
 */
import { event_types, extension_settings, getCurrentCharacter, getTavernContext, readPresetInjectMessages, upsertPersona } from '@/host';
import { toolkitGlobalPort } from '@/global-port';
import { readPersonaDomain, writePersonaDomain } from './storage';
import { DEFAULT_TEMPLATES } from './prompts';
import { normalizeApiBase, normalizeApiUrl, buildGenerateBody, callGenerateEndpoint } from '@/modules/apis/client';
import { useRunlogStore } from '@/modules/runlog/store';
import { readApiDomain, setProviderNoPrefill, writeApiDomain, writeJailbreakPreset } from '@/modules/apis/storage';
import { writeTaskProfiles, type TaskProfilesDomain } from '@/modules/apis/task-profiles';
import { TASK_PARAMS } from '@/modules/apis/task-defaults';
import { TASK_IDS } from '@/tasks';
import { DEFAULT_PROMPT_CONFIGS, assembleMessages, PERSONA_GEN_TASK_HEAD, type PersonaAssemblySources } from '@/prompts';
import {
    CATALOG_DEFINITIONS_CLOSE_TAG,
    CATALOG_DEFINITIONS_OPEN_TAG,
    PERSONA_BLOCK_CATALOG,
    leafCount,
    renderCatalogDefinitions,
} from '@/modules/persona/catalog';
import { runGeneration, stripYamlFence, collectWorldInfoContext, PersonaRunCancelled, type GenerationResult } from './generation';
import { TEXT } from './strings';
import { usePersonaStore } from './store';
import { createPersonaTab } from '@/shell/tabs';

interface CapturedRequest {
    url: string;
    body: {
        messages: Array<{ role: string; content: string }>;
        [key: string]: unknown;
    };
}

/**
 * 段识别：按实发 body 末条 user 消息的首行分派。
 *
 * 从消息内容认段、不数「这是第几次调用」：错位不报错的派发最危险。生成链
 * 单段化后只剩 persona_gen 一个任务头（从 prompts 侧 import，不抄字面量）；
 * 认不出即 unknown，调用方抛（不猜）。
 */
function stageOfRequest(body: CapturedRequest['body'] | undefined): 'personaGen' | 'unknown' {
    const messages = body?.messages ?? [];
    const lastUser = [...messages].reverse().find(message => message.role === 'user');
    const head = (lastUser?.content ?? '').split('\n')[0];
    return head.startsWith(PERSONA_GEN_TASK_HEAD) ? 'personaGen' : 'unknown';
}

/**
 * 该请求是否带着起手词（请求末条是 assistant 轮）。
 */
function endsWithPrefill(body: CapturedRequest['body'] | undefined): boolean {
    const messages = body?.messages ?? [];
    return messages[messages.length - 1]?.role === 'assistant';
}

/** SSE 单帧响应（流式恒开——TASK_PARAMS：content 走 delta 帧）；抽到模块级给各探针段复用。 */
function sseResponse(content: string): Response {
    return {
        ok: true,
        status: 200,
        body: {
            getReader: () => {
                const encoder = new TextEncoder();
                const frames = [
                    encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`),
                    encoder.encode('data: [DONE]\n\n'),
                ];
                return {
                    read: async () => frames.length > 0 ? { done: false, value: frames.shift() } : { done: true },
                    cancel: async () => undefined,
                };
            },
        },
    } as unknown as Response;
}

const failures: string[] = [];

function check(label: string, ok: boolean, detail = ''): void {
    console.info(`[persona-smoke] ${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` —— ${detail}` : ''}`);
    if (!ok) failures.push(label);
}

/**
 * 全任务档案统一种子（全部指向同一服务商＋模型——端到端/漂移体检/互斥分区的
 * 档案前置）。
 */
function seedTaskProfiles(providerId: string, model: string): void {
    const profiles = {} as TaskProfilesDomain;
    for (const id of TASK_IDS) profiles[id] = { providerId, model };
    writeTaskProfiles(profiles);
}

// ---------------------------------------------------------------------------
// 2) 全任务提示词引擎（存储形态＋默认模板＋任务键）
// ---------------------------------------------------------------------------

/**
 * 提示词里的键基准集。键名与块名的真相源就是目录本身：从目录推出的键集
 * 在这里是对的基准（要判的是「提示词有没有指向目录外的键」，不是「提示词
 * 有没有抄对目录」）——不能拿来反推该出现哪些键，那才是同源恒绿。
 */
const CATALOG_LEAF_KEYS: ReadonlySet<string> = new Set(
    PERSONA_BLOCK_CATALOG.flatMap(block => block.leaves.map(leaf => `${block.name}·${leaf.name}`)),
);
const DOT_KEY_PATTERN = /[\p{Script=Han}A-Za-z0-9]+·[\p{Script=Han}A-Za-z0-9]+/gu;

/**
 * 把正文里切出的「X·Y」片段还原成目录键：X 侧常带前导散文（「动手层面不会归
 * 技能专长·技能盲区」），从长到短试它的后缀，第一个能命中真实叶子键的即成键。
 * 全部后缀都落空则原样退回 null——那才是真的指向目录外（或者块名写错了），
 * 由判据报错，不在这里悄悄放过。
 */
function resolveCatalogKey(token: string): string | null {
    const at = token.indexOf('·');
    const left = token.slice(0, at);
    for (let i = 0; i < left.length; i++) {
        const candidate = `${left.slice(i)}·${token.slice(at + 1)}`;
        if (CATALOG_LEAF_KEYS.has(candidate)) return candidate;
    }
    return null;
}

function runPromptsChecks(): void {
    // 默认模板改读代码常量（DEFAULT_PROMPT_CONFIGS）后，域存储与版本化
    // 重建机器已随 tt-slim 批 C 退役——本段只剩模板正文的机判锁。
    const genText = DEFAULT_PROMPT_CONFIGS.persona_gen.modules.find(m => m.kind === 'text')?.content ?? '';
    check('prompts：persona_gen 默认模板占位符（{{charInfo}}/{{greetings}}/{{template}}/{{input}}）',
        genText.includes('{{charInfo}}')
        && genText.includes('{{greetings}}') && genText.includes('{{template}}')
        && genText.includes('{{input}}'));

    // ── 渲染契约：锁形状与接线，不锁散文 ──
    // 提示词措辞属产品迭代面，散文回归归 diff 评审。机器守形状契约（改格式
    // 在此红）与跨源接线（正文互指的键必须落在目录真实键上，改数据在此红）。

    // 固定骨架行形：块行顶格、叶行恰两格缩进、一律半角「:」收尾无值；骨架
    // 内容逐块逐叶＝目录（renderSkeletonYaml 单源，同源期望合法：判的是渲染
    // 函数守格式，不是数据该长什么样）。
    const skeletonLines = DEFAULT_TEMPLATES.user.split('\n').filter(Boolean);
    const skeletonShapeOk = skeletonLines.length > 0
        && skeletonLines.every(l => /^[^\s:][^:]*:$/.test(l) || /^ {2}[^:]+:$/.test(l));
    const skeletonAllInCatalog = PERSONA_BLOCK_CATALOG.every(block =>
        skeletonLines.includes(`${block.name}:`)
        && block.leaves.every(leaf => skeletonLines.includes(`  ${leaf.name}:`)));
    check('prompts：固定骨架行形契约（块行顶格·叶行两格·键冒号收尾无值·逐块逐叶＝目录）',
        skeletonShapeOk && skeletonAllInCatalog,
        `行数=${skeletonLines.length} 落目录=${String(skeletonAllInCatalog)}`);

    // 六块十叶字面量锚定：目录形状是用户拍板的契约，不是实现细节——目录数据
    // 缩水（删块删叶）时单源断言会跟着缩水恒绿，只有字面量锚能把缩水拦下。
    const PACT_BLOCKS = ['基本信息', '外貌', '性格', '目标动机', '恋爱', 'NSFW'];
    const PACT_LEAVES = ['身份定位', '整体印象', '辨识标记', '核心矛盾', '外部义务', '深层需要', '心动反应', '亲密形态', '身体反应', '边界与偏好'];
    const pactInSkeleton = PACT_BLOCKS.every(b => skeletonLines.includes(`${b}:`)) && PACT_LEAVES.every(l => skeletonLines.includes(`  ${l}:`));
    const pactInCatalog = PERSONA_BLOCK_CATALOG.some(b => PACT_BLOCKS.includes(b.name))
        && PERSONA_BLOCK_CATALOG.flatMap(b => b.leaves.map(l => l.name)).every(n => PACT_LEAVES.includes(n));
    check('prompts：六块十叶契约锚定（字面量在场＝骨架与目录同守用户拍板形状，目录缩水在此红）',
        pactInSkeleton && pactInCatalog,
        `骨架=${String(pactInSkeleton)} 目录=${String(pactInCatalog)}`);

    // 定义段静态成文：一叶一行、行首「块名·叶名」落在真实键上；行数＝目录
    // 叶数（leafCount 单源派生，渲染丢叶在此红）。段头一行无「·」，不计数。
    const definitionRows = renderCatalogDefinitions().split('\n').filter(l => l.includes('·'));
    const rowNamesValid = definitionRows.every(row => CATALOG_LEAF_KEYS.has(row.slice(0, row.indexOf('：'))));
    check('prompts：定义段一叶一行（行首「块·叶」全落真实键·行数＝目录叶数）',
        definitionRows.length === leafCount() && rowNamesValid,
        `行数=${definitionRows.length} 叶数=${leafCount()} 点名=${String(rowNamesValid)}`);

    // 定义非空率：每叶的边界定义是模型的唯一依据（渲染文本之外它无处可见），
    // 漏填一叶在数据上无痕、只在效果上无痕。
    const undefinedLeaves = PERSONA_BLOCK_CATALOG.flatMap(block => block.leaves)
        .filter(leaf => !leaf.definition.trim());
    check('prompts：目录 definition 非空率 100%（逐叶都有边界定义·且已渲染成文）',
        undefinedLeaves.length === 0 && renderCatalogDefinitions().includes('：'),
        `空定义=${undefinedLeaves.length}`);

    // 模板正文里每个「块名·叶名」形态串（示例与反例经 leafKey 成文）全落真实键：
    // 手抄的键名在目录改名后不会自己跟着改，模型会拿到自相矛盾的指令。
    const promptKeyTokens = [...new Set(genText.match(DOT_KEY_PATTERN) ?? [])];
    const unknownPromptKeys = promptKeyTokens.filter(t => resolveCatalogKey(t) === null);
    check('prompts：模板正文的「块名·叶名」（示例与反例）全落在目录真实键上',
        promptKeyTokens.length > 0 && unknownPromptKeys.length === 0,
        `键指针=${promptKeyTokens.length} 目录外=${unknownPromptKeys.join('/') || '无'}`);

    // 叶数口径单源：交付清单里的「N 个叶」成文＝leafCount()（手抄数字在目录
    // 改叶数后不会跟着变，核对清单就少核或多核一叶）。
    check('prompts：叶数口径单源（「N 个叶」成文＝leafCount()）',
        genText.includes(`${leafCount()} 个叶`),
        `叶数=${leafCount()}`);
}

// 3) persona 任务组装管线（引擎多任务化——choice 路径零行为变化红线在
//    choice/smoke.ts 的 90 条断言）
// ---------------------------------------------------------------------------

// 骨架夹具：目录内真实键（基本信息·身份定位、性格·核心矛盾）——组装只管把
// {{template}} 按位填进去，键内容归目录与渲染层，这里给一份够看出形状的即可。
const assemblySources: PersonaAssemblySources = {
    wiText: '> [FILE: 设定书]\n"""\n魔法世界\n"""',
    charInfo: '林霜，温柔',
    greetings: '「你好，旅行者」',
    userRequest: '写个侦探',
    skeleton: '基本信息:\n  身份定位:\n性格:\n  核心矛盾:\n',
    userName: '王玉',
    charName: '林霜',
};

function runPersonaAssemblyChecks(): void {
    // gen 管线：{{template}}←骨架（生产侧骨架经 wrapAsXiTaReference 围栏包装，
    // 夹具直接给裸骨架——断言按「target_schema 段内含骨架文本」判）、
    // {{greetings}}、{{input}} 全填；指令层无 {{user}} 宏——User 锚定行直接进正文
    const gen = assembleMessages(DEFAULT_PROMPT_CONFIGS.persona_gen.modules, assemblySources);
    const genUser = gen.messages[gen.messages.length - 1].content;
    const schemaRegion = genUser.split('<target_schema>')[1]?.split('</target_schema>')[0] ?? '';
    check('persona 组装：persona_gen 管线（占位符全部填充＋User 锚定行在场＋骨架进 target_schema）',
        gen.messages.length === 2 && gen.messages[1].role === 'user'
        && genUser.includes('User——使用者本人的扮演身份') && genUser.includes('林霜，温柔')
        && genUser.includes('「你好，旅行者」')
        && schemaRegion.includes('基本信息:') && schemaRegion.includes('核心矛盾:')
        && genUser.includes('写个侦探') && !genUser.includes('{{'));

    // 正文里每一个「块名·叶名」形态串都必须落在目录真实键上：示例与反例的
    // 叶键、定义段的行首点名走的是同一个口径。全域扫而不是分区扫——分区清单
    // 以外那些静默失效的正是漏网的部分。
    const bodyKeyTokens = [...new Set(genUser.match(DOT_KEY_PATTERN) ?? [])];
    const unknownKeyTokens = bodyKeyTokens.filter(t => resolveCatalogKey(t) === null);
    check('persona 组装：档案指令正文的「块名·叶名」全落在目录真实键上（示例／反例／定义段行首）',
        bodyKeyTokens.length > 0 && unknownKeyTokens.length === 0,
        `键指针=${bodyKeyTokens.length} 目录外=${unknownKeyTokens.join('/') || '无'}`);

    // 定义段静态成文（单段化后不再随 schema 收敛）：整段逐字节＝目录渲染函数
    // 的产出——段体单源，手抄第二份在目录改版后不会跟着改。
    const assembledDefinitionSection = genUser.split(CATALOG_DEFINITIONS_OPEN_TAG)[1]?.split(CATALOG_DEFINITIONS_CLOSE_TAG)[0] ?? '';
    check('persona 组装：定义段整段逐字节＝目录渲染成文（单源·无第二份手抄）',
        assembledDefinitionSection === `\n${renderCatalogDefinitions()}\n`,
        `段长=${assembledDefinitionSection.length} 渲染=${renderCatalogDefinitions().length}`);
}

/** dump 观测口断言（异步——__TT_TOOLKIT__.prompts.dump 按任务返回全文）。 */
async function runPersonaAssemblyDumpChecks(): Promise<void> {
    const port = (toolkitGlobalPort().prompts as { dump: (task?: string) => Promise<string> } | undefined);
    const dumpText = await (port ? port.dump('persona_gen') : Promise.reject(new Error('口缺席')));
    check('dump 口：按任务 dump 全文（persona_gen：组装 dump 标头＋模块清单＋指令正文）',
        dumpText.includes('=== 消息组装 dump') && dumpText.includes('生成指令')
        && dumpText.includes('[任务：生成用户人设]'));
    // 观测面口径：dump 的消息段含传输层破限前缀段——
    // 冒烟桩未选预设 → 标注「无传输层前缀」；选中预设的场景由 stub 破限
    // 断言覆盖（jb 前缀进消息序列 = 同一 composeOutbound 实现）
    check('dump 口：观测口径标注传输层前缀状态（未选预设＝无传输层前缀）',
        dumpText.includes('消息数组（') && dumpText.includes('无传输层前缀'));
    let thrownUnknown = false;
    try {
        await port?.dump('bogus');
    } catch (e) {
        thrownUnknown = (e as Error).message.includes('未知任务键');
    }
    check('dump 口：未知任务键 fail fast（提示可选值）', thrownUnknown);
}

// ---------------------------------------------------------------------------
// 4) yaml 纯函数行为
// ---------------------------------------------------------------------------

function runPureFunctionChecks(): void {
    // stripYamlFence：围栏提取 + prefill 补回判定
    check('stripYamlFence：围栏内提取 trim',
        stripYamlFence('```yaml\n姓名: 测试\n```') === '姓名: 测试');
    check('stripYamlFence：prefill 未闭合且无块键时不补头、直接剥围栏',
        stripYamlFence('身份定位: 城南码头3号泊位的夜班调度\n整体印象: 瘦高，肩线绷得很直', '```yaml\n') === '身份定位: 城南码头3号泊位的夜班调度\n整体印象: 瘦高，肩线绷得很直');
    // 首块键 ≠「基本信息」的用例：上面两条的 prefill 起手词恒为「基本信息」
    // 或空，块键判据换首块名后没有一条断言会红，而首块名将来是随目录块序
    // 变的。正文从 prefill 的块键本身起首＝模型从围栏头之后接写，这时必须把
    // 围栏头补回去。
    const headKeyPrefill = '```yaml\n外貌:';
    check('stripYamlFence：首块键非「基本信息」时正文接写补围栏头起首（块键判据生效）',
        stripYamlFence('外貌: 高个冷峻\n  辨识标记: 疤', headKeyPrefill) === '外貌:外貌: 高个冷峻\n  辨识标记: 疤',
        `实得「${stripYamlFence('外貌: 高个冷峻\n  辨识标记: 疤', headKeyPrefill)}」`);
    // 反向机判（判据不恒真）：散言前导不是键行，不得把起手词黏上去——判据若
    // 退化成对任何正文都成立，上面的正例断言照样绿。散言样本与严格键行判据
    // 共用同一拒判基础（子句标点不进键名）。
    check('stripYamlFence：散言前导不补围栏头（判据不恒真）',
        stripYamlFence('好的，以下是为你定制的档案：\n基本信息:\n  身份定位: 城南码头3号泊位的夜班调度', headKeyPrefill) === '好的，以下是为你定制的档案：\n基本信息:\n  身份定位: 城南码头3号泊位的夜班调度',
        `实得「${stripYamlFence('好的，以下是为你定制的档案：\n基本信息:\n  身份定位: 城南码头3号泊位的夜班调度', headKeyPrefill)}」`);
    // 目录现值形态的正例：基本信息 的首叶是「身份定位」（catalog.ts 现值），
    // 旧判据只认「姓名」时这种续写被漏判——首块头静默丢失、首块叶起首的正文
    // 没有头可接。判据改认行形态（严格键行）后必须补头成功。
    check('stripYamlFence：首叶行（目录现值「身份定位」）补 prefill 再剥',
        stripYamlFence('身份定位: 城南码头3号泊位的夜班调度\n整体印象: 瘦高，肩线绷得很直', '```yaml\n基本信息:') === '基本信息:身份定位: 城南码头3号泊位的夜班调度\n整体印象: 瘦高，肩线绷得很直',
        `实得「${stripYamlFence('身份定位: 城南码头3号泊位的夜班调度\n整体印象: 瘦高，肩线绷得很直', '```yaml\n基本信息:')}」`);
}

// 5) 统一 api 客户端请求体形状（fetch 桩）
// ---------------------------------------------------------------------------

function fakeSSEStream(chunks: string[]): Response {
    const encoder = new TextEncoder();
    const queue = chunks.map(c => encoder.encode(c));
    return {
        ok: true,
        status: 200,
        body: {
            // 与宿主同构：ReadableStreamDefaultReader 带 cancel（被放弃的流由
            // 传输层显式关闭）——桩缺 cancel 会让那条路径在桩上抛 TypeError
            // 并盖掉原始错误，缺陷与误报两个方向都测不到
            getReader: () => ({
                read: async () => queue.length > 0 ? { done: false, value: queue.shift() } : { done: true },
                cancel: async () => undefined,
            }),
        },
    } as unknown as Response;
}

/**
 * persona 链的超时/取消分流（真跑 runGeneration：嵌套在引擎组装→传输→归类
 * 三层之下，choice 那五条只测得到 choice 的直连路径，测不到这里的嵌套面）。
 *
 * 不真等 600 秒：把 setTimeout 换成记录延时的桩，命中该延时就改为手动触发
 * （①立即触发、③在取消之后触发），「到点中止」因此同步可测。fetch 桩照真实
 * fetch 的中止语义——收到 abort（或进场时已中止）即以 AbortError 拒绝；不这样
 * 桩就测不出到点中止的后果，死端点恰恰就是这个样子。
 *
 * 桩只认**第一个** 600 秒定时器（后续同延时的照常记录但不再触发）：真实时间轴上
 * 谁先创建谁先到点，而「同一档位的第二个守卫」正是要防的形态——第二个到点时
 * 传输层自认不是自己到点，人话超时被换成裸 abort。桩把每个都立刻触发的话，
 * 这个形态会被桩自己掩盖掉（本条即这么翻红过一次：全触发→绿，首个触发→红）。
 */
async function runGenerationTimeoutChecks(): Promise<void> {
    const originalFetch = globalThis.fetch;
    const originalSetTimeout = globalThis.setTimeout;
    let fetchEntered = false;
    const hangingFetch = (): typeof fetch => (async (_url: string | URL, init?: RequestInit) => {
        fetchEntered = true;
        return new Promise<Response>((_resolve, reject) => {
            const abortLike = (): void => reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }));
            if (init?.signal?.aborted) abortLike();
            else init?.signal?.addEventListener('abort', abortLike);
        });
    }) as unknown as typeof fetch;
    const run = (request: string, signal?: AbortSignal): Promise<GenerationResult> => runGeneration({
        route: { providerId: 'smoke-endpoint', identity: { kind: 'provider', url: 'https://smoke.example.com/v1', key: 'sk-smoke' }, model: 'smoke-model', temperature: 1, reasoningEffort: 'high', noPrefill: false },
        request,
        wiText: '',
        greetingsText: '',
        onPrefillUnsupported: () => undefined,
        signal,
    });
    const caught = async (p: Promise<GenerationResult>): Promise<unknown> => {
        try {
            await p;
            return null;
        } catch (err) {
            return err;
        }
    };
    const runlog = useRunlogStore();
    try {
        // ①到点：传输层守卫按 persona 档位装 600 秒，到点中止并转成人话超时错误
        const delays: number[] = [];
        let firedOnce = false;
        globalThis.fetch = hangingFetch();
        globalThis.setTimeout = ((handler: (...args: unknown[]) => void, delay?: number, ...rest: unknown[]) => {
            if (Number(delay) === TASK_PARAMS.persona.timeoutSec * 1000) {
                delays.push(Number(delay));
                if (!firedOnce) {
                    firedOnce = true;
                    handler(...rest);
                }
                return 0;
            }
            return originalSetTimeout(handler, delay, ...rest);
        }) as unknown as typeof setTimeout;
        runlog.clear();
        const timeoutErr = await caught(run('超时试验'));
        const timeoutRecord = runlog.records[runlog.records.length - 1];
        check('生成超时：persona 请求装的是 600 秒上限（定时器延时机判——不是别的数，也不是没装），到点按失败可见报出人话超时',
            TASK_PARAMS.persona.timeoutSec === 600 && delays.includes(600_000)
            && !(timeoutErr instanceof PersonaRunCancelled)
            && (timeoutErr as Error)?.message.includes('请求超时（600 秒）')
            && !((timeoutErr as Error)?.message ?? '').includes('aborted')
            && !!timeoutRecord && timeoutRecord.ok === false && (timeoutRecord.error ?? '').includes('请求超时'),
            `timeoutSec=${TASK_PARAMS.persona.timeoutSec} delays=${JSON.stringify(delays)} thrown=${(timeoutErr as Error)?.name}:${((timeoutErr as Error)?.message ?? '').slice(0, 60)} runlog=${timeoutRecord?.error ?? '无'}`);

        // ②外部取消：真实定时器，只等请求发出再取消（请求中 abort→归类才是主战场）
        globalThis.setTimeout = originalSetTimeout;
        fetchEntered = false;
        globalThis.fetch = hangingFetch();
        const cancelCtrl = new AbortController();
        const cancelled = run('取消试验', cancelCtrl.signal);
        for (let i = 0; i < 100 && !fetchEntered; i++) await new Promise(r => originalSetTimeout(r, 5));
        cancelCtrl.abort();
        const cancelErr = await caught(cancelled);
        check('生成取消：外部取消归 PersonaRunCancelled（超时与取消两个语义分流未混走；用户侧提示为「已取消生成」）',
            cancelErr instanceof PersonaRunCancelled
            && TEXT.TOAST_CANCELLED === '已取消生成',
            `thrown=${(cancelErr as Error)?.name}:${(cancelErr as Error)?.message}`);

        // ③竞态：取消先到、到点随后（同一请求窗口内）——到点已成立时不得被改写成
        // 「已取消」。这条专门钉传输层的超时判定优先级：只把 ② 钉住的话，
        // 「aborted 就报已取消」的写法照样全绿，而真实端点上用户会在毫秒内先看到
        // 一句「已取消」——他没按过任何东西。
        let fireTimeout = (): void => undefined;
        let capturedOnce = false;
        globalThis.setTimeout = ((handler: (...args: unknown[]) => void, delay?: number, ...rest: unknown[]) => {
            if (Number(delay) === TASK_PARAMS.persona.timeoutSec * 1000) {
                if (!capturedOnce) {
                    capturedOnce = true;
                    fireTimeout = () => handler(...rest);
                }
                return 0;
            }
            return originalSetTimeout(handler, delay, ...rest);
        }) as unknown as typeof setTimeout;
        fetchEntered = false;
        globalThis.fetch = hangingFetch();
        const raceCtrl = new AbortController();
        const racing = run('竞态试验', raceCtrl.signal);
        for (let i = 0; i < 100 && !fetchEntered; i++) await new Promise(r => originalSetTimeout(r, 5));
        // 取消与到点在同一同步块内先后触发：到点的 timedOut 标志必须在中止
        // 拒绝被归类之前立起来（拒绝是微任务，同步块内不会插进来）。
        raceCtrl.abort();
        fireTimeout();
        const raceErr = await caught(racing);
        check('生成超时：取消与到点竞态（取消先到、到点随后）仍按超时报，不被改写成「已取消」',
            !(raceErr instanceof PersonaRunCancelled)
            && (raceErr as Error)?.message.includes('请求超时（600 秒）'),
            `thrown=${(raceErr as Error)?.name}:${(raceErr as Error)?.message}`);
    } finally {
        globalThis.fetch = originalFetch;
        globalThis.setTimeout = originalSetTimeout;
    }
}

async function runApiChecks(): Promise<void> {
    // 纯函数：端点规范化
    check('api：normalizeApiBase 剥尾斜杠+/chat/completions（保留 /v1）',
        normalizeApiBase('https://api.example.com/v1/chat/completions/') === 'https://api.example.com/v1'
        && normalizeApiBase('https://api.example.com') === 'https://api.example.com');
    check('api：normalizeApiUrl 四步（剥 /chat/completions、裸域名补 /v1、剥尾斜杠）',
        normalizeApiUrl('https://api.example.com/v1/chat/completions') === 'https://api.example.com/v1'
        && normalizeApiUrl('https://api.example.com') === 'https://api.example.com/v1'
        && normalizeApiUrl('https://api.example.com/v1/') === 'https://api.example.com/v1');

    // 纯函数：请求体形状（缺省任务参数不进请求体——显式发送制）
    const body = buildGenerateBody(
        [{ role: 'user', content: 'hi' }],
        { task: 'persona', identity: { kind: 'provider', url: 'https://api.example.com/v1', key: 'sk-test' }, model: 'm1', stream: false, outputContract: 'prompt_only', reasoningEffort: 'off', timeoutSec: TASK_PARAMS.persona.timeoutSec },
    );
    check('api：buildGenerateBody 基础形状（quiet/custom/reverse_proxy/proxy_password/tool_choice；缺省温度与 max_tokens 不发）',
        body.type === 'quiet' && body.chat_completion_source === 'custom'
        && body.reverse_proxy === 'https://api.example.com/v1' && body.proxy_password === 'sk-test'
        && body.model === 'm1' && Array.isArray(body.messages) && body.tool_choice === 'none'
        && body.stream === false
        && !('temperature' in body) && !('max_tokens' in body) && !('reasoning_effort' in body)
        && !('response_format' in body) && !('json_schema' in body));
    const bodyExplicit = buildGenerateBody(
        [{ role: 'user', content: 'hi' }],
        { task: 'persona', identity: { kind: 'provider', url: 'https://api.example.com/v1', key: 'sk-test' }, model: 'm1', stream: true, outputContract: 'prompt_only', temperature: 0.5, timeoutSec: TASK_PARAMS.persona.timeoutSec },
    );
    check('api：buildGenerateBody 显式参数（temperature 进请求体、stream 恒发）',
        bodyExplicit.temperature === 0.5 && bodyExplicit.stream === true && !('max_tokens' in bodyExplicit));

    // 输出契约两档（json_schema 档已随生成通道收敛退役——choice 恒 json_object，
    // 宿主透传 response_format；prompt_only 不发契约键）
    const bodyJsonObject = buildGenerateBody(
        [{ role: 'user', content: 'hi' }],
        { task: 'persona', identity: { kind: 'provider', url: 'https://a.example.com', key: 'k' }, model: 'm', stream: false, outputContract: 'json_object', timeoutSec: TASK_PARAMS.persona.timeoutSec },
    );
    check('api：输出契约两档（json_object→response_format；prompt_only 无契约键）',
        (bodyJsonObject.response_format as Record<string, unknown> | undefined)?.type === 'json_object'
        && !('json_schema' in bodyJsonObject));

    // 破限预设解析（宿主桩「冒烟破限」）：启用文本条目按原角色原顺序，
    // marker 占位与停用条目剔除
    const jbEntries = readPresetInjectMessages('冒烟破限');
    check('api：破限预设解析（启用文本条目角色保真，marker/停用剔除）',
        jbEntries !== null && jbEntries.length === 2
        && jbEntries[0].role === 'assistant' && jbEntries[0].content === '破限开场白'
        && jbEntries[1].role === 'user' && jbEntries[1].content === '破限接话',
        `jb=${JSON.stringify(jbEntries)}`);
    check('api：破限预设悬空名返回 null（fail-soft 判据）', readPresetInjectMessages('不存在预设') === null);

    // stub 同构机判：管理器经 getPresetManager('openai') 取得实例——双方法
    // 在同一实例上，且 getCompletionPresetByName 保留接收者调用返回的预设
    // 与 this.getPresetList() 清单里的对象同一（内部 this 互调链成立的
    // 结构判据；stub 若退化成箭头函数/解引用调用，此断言翻红）
    const pm = getTavernContext()?.getPresetManager?.('openai');
    const pmRec = pm && typeof pm === 'object' ? (pm as unknown as Record<string, unknown>) : null;
    const pmList = pmRec && typeof pmRec.getPresetList === 'function'
        ? (pmRec.getPresetList as (api: string) => { presets: unknown[]; preset_names: Record<string, number> })('openai')
        : null;
    const pmPreset = pmRec && typeof pmRec.getCompletionPresetByName === 'function'
        ? (pmRec.getCompletionPresetByName as (name: string) => unknown)('冒烟破限')
        : undefined;
    check('api：破限管理器 stub 同构（同一实例双方法，this 内部互调成立）',
        pmRec !== null
        && typeof pmRec.getCompletionPresetByName === 'function'
        && typeof pmRec.getPresetList === 'function'
        && pmList !== null && Array.isArray(pmList.presets)
        && pmPreset !== undefined && pmPreset === pmList.presets[pmList.preset_names['冒烟破限']],
        `pm=${JSON.stringify(pmPreset)} / list=${JSON.stringify(pmList)}`);
    check('api：破限管理器保留接收者按名取预设（解引用丢 this 在此翻红）',
        pmPreset !== null && typeof pmPreset === 'object'
        && Array.isArray((pmPreset as { prompts?: unknown[] }).prompts)
        && (pmPreset as { prompts: unknown[] }).prompts.length === 4);

    // 思考强度出站三态：high→reasoning_effort；off→include_reasoning:false
    // （真关——宿主对 ds v4/flash 系模型名默认开思考，只有带此键才写
    // thinking disabled；不发它「关」只是不发 reasoning_effort，模型照样思考）
    // 且不发 reasoning_effort；缺省两键都不发。两键互斥（同时发＝语义打架）
    const bodyEffort = buildGenerateBody(
        [{ role: 'user', content: 'hi' }],
        { task: 'persona', identity: { kind: 'provider', url: 'https://a.example.com', key: 'k' }, model: 'm', stream: false, outputContract: 'prompt_only', reasoningEffort: 'high', timeoutSec: TASK_PARAMS.persona.timeoutSec },
    );
    const bodyOff = buildGenerateBody(
        [{ role: 'user', content: 'hi' }],
        { task: 'persona', identity: { kind: 'provider', url: 'https://a.example.com', key: 'k' }, model: 'm', stream: false, outputContract: 'prompt_only', reasoningEffort: 'off', timeoutSec: TASK_PARAMS.persona.timeoutSec },
    );
    const bodyDefault = buildGenerateBody(
        [{ role: 'user', content: 'hi' }],
        { task: 'persona', identity: { kind: 'provider', url: 'https://a.example.com', key: 'k' }, model: 'm', stream: false, outputContract: 'prompt_only', timeoutSec: TASK_PARAMS.persona.timeoutSec },
    );
    check('api：思考强度出站三态（high→reasoning_effort；off→include_reasoning:false 且不发 reasoning_effort；缺省两键都不发；两键互斥）',
        bodyEffort.reasoning_effort === 'high' && !('include_reasoning' in bodyEffort)
        && bodyOff.include_reasoning === false && !('reasoning_effort' in bodyOff)
        && !('reasoning_effort' in bodyDefault) && !('include_reasoning' in bodyDefault),
        `high=${JSON.stringify({ re: bodyEffort.reasoning_effort, ir: bodyEffort.include_reasoning })} off=${JSON.stringify({ re: bodyOff.reasoning_effort, ir: bodyOff.include_reasoning })} def=${JSON.stringify({ re: bodyDefault.reasoning_effort, ir: bodyDefault.include_reasoning })}`);

    // SSE 帧状态机（经 callGenerateEndpoint 公共面）
    const originalFetch = globalThis.fetch;
    const sseCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
        sseCalls.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
        return fakeSSEStream(['data: {"choices":[{"delta":{"content":"你"}}]}\n\ndata: [DONE]\n\n']);
    }) as typeof fetch;
    try {
        const r1 = await callGenerateEndpoint(
            [{ role: 'user', content: 'hi' }],
            { task: 'persona', identity: { kind: 'provider', url: 'https://api.example.com/v1', key: 'sk-t' }, model: 'm1', stream: true, outputContract: 'prompt_only', timeoutSec: TASK_PARAMS.persona.timeoutSec },
        );
        check('api：流式 SSE 帧状态机（\\n\\n 分帧、[DONE] 跳过、delta 拼接、走宿主路由）',
            r1.streamed && r1.content === '你' && sseCalls[0]?.url === '/api/backends/chat-completions/generate',
            `text=${r1.content}`);
        globalThis.fetch = (async () => fakeSSEStream(['data: {"choices":[{"delta":{"content":"甲"}}]}\r\n\r\ndata: {"choices":[{"delta":{"content":"乙"}}]}'])) as typeof fetch;
        const r2 = await callGenerateEndpoint(
            [{ role: 'user', content: 'hi' }],
            { task: 'persona', identity: { kind: 'provider', url: 'https://api.example.com/v1', key: 'sk-t' }, model: 'm1', stream: true, outputContract: 'prompt_only', timeoutSec: TASK_PARAMS.persona.timeoutSec },
        );
        check('api：流式 \\r\\n 归一＋尾帧无终止符补消费', r2.content === '甲乙', `text=${r2.content}`);

        // 截断显式报错回归：finish_reason=length 的流不得静默成功——报错指名
        // 真因（推理模型思维链吃预算把正文掐断的实测形态），且记录保留半截正文
        globalThis.fetch = (async () => fakeSSEStream([
            'data: {"choices":[{"delta":{"content":"{\\"options\\": ["}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"{\\"title\\":\\"甲\\""}}]}\n\n',
            'data: {"choices":[{"delta":{"content":""},"finish_reason":"length"}]}\n\n',
            'data: [DONE]\n\n',
        ])) as typeof fetch;
        let truncationThrown = '';
        try {
            await callGenerateEndpoint(
                [{ role: 'user', content: 'hi' }],
                { task: 'persona', identity: { kind: 'provider', url: 'https://api.example.com/v1', key: 'sk-t' }, model: 'm1', stream: true, outputContract: 'prompt_only', timeoutSec: TASK_PARAMS.persona.timeoutSec },
            );
        } catch (e) {
            truncationThrown = (e as Error).message;
        }
        const truncationRecord = useRunlogStore().records[useRunlogStore().records.length - 1];
        check('api：finish_reason=length 截断显式报错（指名 token 上限真因＋记录保留半截正文，不伪装成解析失败）',
            truncationThrown.includes('输出被截断') && truncationThrown.includes('token 上限')
            && !!truncationRecord && truncationRecord.ok === false
            && truncationRecord.responseText.includes('"title":"甲"') && (truncationRecord.error ?? '').includes('输出被截断'),
            `thrown=${truncationThrown.slice(0, 60)}`);
    } finally {
        globalThis.fetch = originalFetch;
    }

    // 非流式：content 读取 + json.error 抛错
    globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '好的' } }] }) })) as unknown as typeof fetch;
    try {
        const r3 = await callGenerateEndpoint(
            [{ role: 'user', content: 'hi' }],
            { task: 'persona', identity: { kind: 'provider', url: 'https://api.example.com/v1', key: 'sk-t' }, model: 'm1', stream: false, outputContract: 'prompt_only', timeoutSec: TASK_PARAMS.persona.timeoutSec },
        );
        check('api：非流式 content 读取（choices[0].message.content）', !r3.streamed && r3.content === '好的');
        globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ error: { message: 'quota exceeded' } }) })) as unknown as typeof fetch;
        let errorThrown = false;
        try {
            await callGenerateEndpoint(
                [{ role: 'user', content: 'hi' }],
                { task: 'persona', identity: { kind: 'provider', url: 'https://api.example.com/v1', key: 'sk-t' }, model: 'm1', stream: false, outputContract: 'prompt_only', timeoutSec: TASK_PARAMS.persona.timeoutSec },
            );
        } catch (e) {
            errorThrown = (e as Error).message.includes('quota');
        }
        check('api：非流式 json.error 抛错（含上游错误信息）', errorThrown);

        // 宿主错误信封：生成失败被宿主包装成 **HTTP 200 + 正常响应壳**
        // （流式补一帧带 `tauritavern-error-chunk-` 前缀 id 的错误帧；
        // 非流式回 `tauritavern-error-` 前缀 id 的 chat.completion）。
        // 不认信封 id，错误正文就会冒充模型产出返回上层——实测事故：整段
        // 错误正文冒充档案产出返回上层、prefill 判据拿它派生块键。判据只认
        // id 前缀（不看正文标签）。
        const HOST_ERROR_BODY = '[API 错误]\n连接目标服务失败：当前网络、VPN、代理或接口地址可能暂时不可用。';
        globalThis.fetch = (async () => fakeSSEStream([
            `data: ${JSON.stringify({ id: 'tauritavern-error-chunk-1791461520', choices: [{ delta: { content: HOST_ERROR_BODY } }] })}\n\n`,
            'data: [DONE]\n\n',
        ])) as typeof fetch;
        let streamEnvelopeThrown = '';
        try {
            await callGenerateEndpoint(
                [{ role: 'user', content: 'hi' }],
                { task: 'persona', identity: { kind: 'provider', url: 'https://api.example.com/v1', key: 'sk-t' }, model: 'm1', stream: true, outputContract: 'prompt_only', timeoutSec: TASK_PARAMS.persona.timeoutSec },
            );
        } catch (e) {
            streamEnvelopeThrown = (e as Error).message;
        }
        const streamEnvelopeRecord = useRunlogStore().records[useRunlogStore().records.length - 1];
        check('api：流式宿主错误信封抛错（id 前缀判别、错误正文不冒充产出、runlog 记失败）',
            streamEnvelopeThrown.includes('连接目标服务失败')
            && !!streamEnvelopeRecord && streamEnvelopeRecord.ok === false
            && (streamEnvelopeRecord.error ?? '').includes('连接目标服务失败'),
            `thrown=${streamEnvelopeThrown.slice(0, 40)}`);

        globalThis.fetch = (async () => ({
            ok: true, status: 200,
            json: async () => ({ id: 'tauritavern-error-1791461520', choices: [{ message: { content: HOST_ERROR_BODY }, finish_reason: 'stop' }] }),
        })) as unknown as typeof fetch;
        let plainEnvelopeThrown = '';
        try {
            await callGenerateEndpoint(
                [{ role: 'user', content: 'hi' }],
                { task: 'persona', identity: { kind: 'provider', url: 'https://api.example.com/v1', key: 'sk-t' }, model: 'm1', stream: false, outputContract: 'prompt_only', timeoutSec: TASK_PARAMS.persona.timeoutSec },
            );
        } catch (e) {
            plainEnvelopeThrown = (e as Error).message;
        }
        check('api：非流式宿主错误信封抛错（id 前缀判别）',
            plainEnvelopeThrown.includes('连接目标服务失败'), `thrown=${plainEnvelopeThrown.slice(0, 40)}`);

        // 反向守门：判据只认信封 id——正常产出即使正文恰好以错误标签开头
        // 也必须照常收下（文本判别会在这里误杀）。
        globalThis.fetch = (async () => fakeSSEStream([
            `data: ${JSON.stringify({ id: 'chatcmpl-normal-1', choices: [{ delta: { content: '[API Error]\n这是我写的示例文本' } }] })}\n\n`,
            'data: [DONE]\n\n',
        ])) as typeof fetch;
        let labelLookalike = '';
        try {
            const r = await callGenerateEndpoint(
                [{ role: 'user', content: 'hi' }],
                { task: 'persona', identity: { kind: 'provider', url: 'https://api.example.com/v1', key: 'sk-t' }, model: 'm1', stream: true, outputContract: 'prompt_only', timeoutSec: TASK_PARAMS.persona.timeoutSec },
            );
            labelLookalike = r.content;
        } catch {
            labelLookalike = '(误抛)';
        }
        check('api：正常产出正文以错误标签开头不被误杀（判据只认信封 id、不看正文文本）',
            labelLookalike.includes('这是我写的示例文本'), `content=${labelLookalike.slice(0, 30)}`);

        // 流内上游错误帧（真实事故帧样本，抄自 llm-api-3158.response.sse 第 2 行
        // ——原文随宿主日志轮转清除、事后追不回，故进夹具）：流已开后上游 400
        // 被宿主原样转发，无信封 id、无 choices。不认它＝失败被记成 ok 空响应。
        globalThis.fetch = (async () => fakeSSEStream([
            `data: {"error":{"message":"upstream status 400: {\\"error\\":{\\"code\\":400,\\"message\\":\\"Requests ending with a model turn are not supported.\\",\\"status\\":\\"INVALID_ARGUMENT\\"}}","type":"invalid_request_error","param":null,"code":"invalid_argument"}}\n\n`,
        ])) as unknown as typeof fetch;
        let upstreamFrameThrown = '';
        try {
            await callGenerateEndpoint(
                [{ role: 'user', content: 'hi' }],
                { task: 'persona', identity: { kind: 'provider', url: 'https://api.example.com/v1', key: 'sk-t' }, model: 'm1', stream: true, outputContract: 'prompt_only', timeoutSec: TASK_PARAMS.persona.timeoutSec },
            );
        } catch (e) {
            upstreamFrameThrown = (e as Error).message;
        }
        const upstreamFrameRecord = useRunlogStore().records[useRunlogStore().records.length - 1];
        check('api：流内上游错误帧抛错（error 对象判别、文案保留上游原文、runlog 记失败不再伪装 ok 空响应）',
            upstreamFrameThrown.includes('Requests ending with a model turn are not supported.')
            && upstreamFrameThrown.includes('upstream status 400')
            && !!upstreamFrameRecord && upstreamFrameRecord.ok === false
            && (upstreamFrameRecord.error ?? '').includes('Requests ending with a model turn'),
            `thrown=${upstreamFrameThrown.slice(0, 60)}`);

        // 反向守门：部分上游的正常帧带 error:null 键——null 不算错误帧，照常收下
        globalThis.fetch = (async () => fakeSSEStream([
            'data: {"error":null,"choices":[{"delta":{"content":"好"}}]}\n\ndata: [DONE]\n\n',
        ])) as unknown as typeof fetch;
        const rErrorNull = await callGenerateEndpoint(
            [{ role: 'user', content: 'hi' }],
            { task: 'persona', identity: { kind: 'provider', url: 'https://api.example.com/v1', key: 'sk-t' }, model: 'm1', stream: true, outputContract: 'prompt_only', timeoutSec: TASK_PARAMS.persona.timeoutSec },
        );
        check('api：正常帧带 error:null 不误杀（null 键照常收下 delta）', rErrorNull.content === '好', `text=${rErrorNull.content}`);
    } finally {
        globalThis.fetch = originalFetch;
    }
}

// ---------------------------------------------------------------------------
// 6) persona 端到端（统一端点单段链：一次调用填固定骨架，走引擎管线）
// ---------------------------------------------------------------------------

async function runPersonaE2EChecks(): Promise<void> {
    const store = usePersonaStore();
    // 服务商表放一个冒烟服务商，各任务行全部指向它
    writeApiDomain([{ id: 'smoke-endpoint', name: '冒烟服务商', url: 'https://smoke.example.com/v1', key: 'sk-smoke', models: ['smoke-model'], noPrefill: false }]);
    seedTaskProfiles('smoke-endpoint', 'smoke-model');
    store.requestText = '生成一个侦探人设';
    store.isProcessing = false;

    const PERSONA_YAML = '```yaml\n姓名: 阿德\n年龄: 20\n```';
    const calls: CapturedRequest[] = [];
    const originalFetch = globalThis.fetch;
    // 回执派发：认不出段就抛（不猜）——猜出来的回执会把错误喂给解析器，
    // 冒烟反而全绿。单段链只有一个任务头。
    const replyForRequest = (body: CapturedRequest['body']): string => {
        if (stageOfRequest(body) !== 'personaGen') {
            throw new Error(`冒烟桩认不出请求段：${JSON.stringify(body.messages.slice(-1))}`);
        }
        return PERSONA_YAML;
    };
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as CapturedRequest['body'];
        calls.push({ url: String(url), body });
        return sseResponse(replyForRequest(body));
    }) as typeof fetch;
    try {
        await store.generate();
        const firstMessages = (calls[0]?.body.messages ?? []) as Array<{ role: string; content: string }>;
        const firstJoined = firstMessages.map(m => m.content).join('\n');
        const lastFirst = firstMessages[firstMessages.length - 1];
        check('端到端：统一端点请求形状（单次调用、宿主路由、quiet、custom 源透传、reverse_proxy=端点地址、温度 1、不发 max_tokens、流式恒开、思考强度 high）',
            // chat_completion_source 恒 'custom' 是跨模块契约：宿主按源分派
            // 错误帧形状，只有 OpenAI 形态带 id 前缀（claude/makersuite 等
            // 支不带，custom 不在其列）——host/api-error.ts 的信封判据有效
            // 性系于此。改此处出站源必须连同那边的判据与核实记录一起复核。
            calls.length === 1
            && calls[0].url === '/api/backends/chat-completions/generate'
            && calls[0].body.type === 'quiet' && calls[0].body.chat_completion_source === 'custom'
            && calls[0].body.reverse_proxy === 'https://smoke.example.com/v1' && calls[0].body.proxy_password === 'sk-smoke'
            && calls[0].body.model === 'smoke-model' && calls[0].body.temperature === 1
            && !('max_tokens' in calls[0].body) && calls[0].body.stream === true
            && calls[0].body.reasoning_effort === 'high'
            && !('response_format' in calls[0].body));
        check('端到端：persona_gen 走引擎管线（指令全文进 messages、占位符全填＋assistant prefill 追加）',
            firstJoined.includes('[任务：生成用户人设]')
            && firstJoined.includes(CATALOG_DEFINITIONS_OPEN_TAG) && firstJoined.includes('<target_schema>')
            && firstJoined.includes('基本信息:')
            && !firstJoined.includes('{{template}}') && !firstJoined.includes('{{charInfo}}')
            && lastFirst?.role === 'assistant' && lastFirst?.content === '```yaml\n基本信息:');
        check('端到端：结果落地（结果框是最终档案、YAML 剥围栏、互斥复位）',
            store.resultText === '姓名: 阿德\n年龄: 20'
            && store.isProcessing === false && store.processingLabel === '',
            `result=${store.resultText}`);

        // 破限注入 e2e：选中「冒烟破限」→ 请求首条消息＝assistant 开场
        // 原文（SSE 桩按消息内容回内容，生成正常完成）。「恰一次」机判锁双注入：
        // 前缀在全文恰出现一次——调用点漏注与重复注都翻红。key 写入放
        // try/finally 复位：e2e 中途 FAIL 不把键泄漏给后续用例（同进程共享
        // extension_settings 单例，键状态非隔离）
        const countOccurrences = (haystack: string, needle: string): number => haystack.split(needle).length - 1;
        writeJailbreakPreset('冒烟破限');
        try {
            store.requestText = '破限注入试验';
            await store.generate();
            const jailbreakMessages = calls[1]?.body.messages ?? [];
            const jailbreakHead = jailbreakMessages[0];
            check('端到端：破限注入前缀按原角色恰一次插请求最前（双注入/漏注入守门）',
                calls.length === 2
                && jailbreakHead?.role === 'assistant' && jailbreakHead?.content === '破限开场白'
                && countOccurrences(jailbreakMessages.map(m => m.content).join('\n'), '破限开场白') === 1
                && jailbreakMessages.length > 1,
                `head=${JSON.stringify(jailbreakHead)} calls=${calls.length}`);

            // 观测面收敛（dump 前缀段）：选中预设后 dump 的消息段＝实发序列
            // （前缀＋组装，同一 composeOutbound 实现），头部计数行写「= 破限
            // 前缀 P 条 + 组装 M 条」、前缀条目带标注——漏传 prelude 即在此翻红
            const jbDumpText = await (toolkitGlobalPort().prompts as { dump: (task?: string) => Promise<string> } | undefined)
                ?.dump('persona_gen') ?? '';
            check('dump 口：观测面收敛（选中预设＝实发序列含破限前缀段与计数行）',
                jbDumpText.includes('消息数组（') && jbDumpText.includes('= 破限前缀 2 条 + 组装 ')
                && jbDumpText.includes('（破限前缀）') && jbDumpText.includes('破限开场白'),
                `head=${jbDumpText.split('\n').find(l => l.includes('消息数组（')) ?? '（无）'}`);

            // 悬空选中：fail-soft——生成照常、首条回到任务消息（无注入）
            writeJailbreakPreset('不存在预设');
            store.requestText = '悬空破限试验';
            await store.generate();
            const noJbFirst = (calls[2]?.body.messages ?? [])[0];
            check('端到端：破限预设悬空时生成照常且不注入',
                calls.length === 3
                && noJbFirst.role !== 'assistant' && noJbFirst.content !== '破限开场白'
                && store.isProcessing === false,
                `first=${JSON.stringify(noJbFirst)} calls=${calls.length}`);
        } finally {
            writeJailbreakPreset('');
        }

        // 正文空补发（上游思考模式「答案写进思维链后直接停」形态，
        // deepseek-ai/DeepSeek-V3 #1673；用户裁决保思考、宁多重试）：首发
        // 回空正文 → 同配置补发一次 → 补发成功落地；首发记录翻失败留痕「补发」、
        // 补发记录 recovery=resend。人设不回收思维链——长篇散文的草稿不是定稿。
        const stageFetch = globalThis.fetch;
        const runlog = useRunlogStore();
        const blankFetch = (blanksLeft: { n: number }): typeof fetch => (async (url: string | URL, init?: RequestInit) => {
            const body = JSON.parse(String(init?.body ?? '{}')) as CapturedRequest['body'];
            calls.push({ url: String(url), body });
            if (blanksLeft.n > 0) {
                blanksLeft.n--;
                return sseResponse('');
            }
            return sseResponse(replyForRequest(body));
        }) as typeof fetch;
        try {
            runlog.clear();
            const callsBeforeBlank = calls.length;
            globalThis.fetch = blankFetch({ n: 1 });
            store.requestText = '补发试验';
            await store.generate();
            const blankStages = calls.slice(callsBeforeBlank).map(c => stageOfRequest(c.body));
            const blankRecords = runlog.records.filter(r => r.task === 'persona');
            check('端到端：首发正文空→同配置补发一次成功（首发记录翻失败留痕「补发」、补发记录 recovery=resend、结果落地）',
                blankStages.join(',') === 'personaGen,personaGen'
                && store.resultText === '姓名: 阿德\n年龄: 20' && store.isProcessing === false
                && blankRecords.length === 2
                && blankRecords[0]?.ok === false && (blankRecords[0]?.error ?? '').includes('补发')
                && blankRecords[1]?.ok === true && blankRecords[1]?.recovery === 'resend',
                `stages=${blankStages.join(',')} records=${blankRecords.map(r => `${String(r.ok)}/${r.recovery ?? '-'}/${(r.error ?? '').slice(0, 14)}`).join(' | ')}`);

            // 补发仍空：恰补发一次（不循环）、两条记录都翻失败，finalize 抛
            // 「API 返回为空」——错误 toast 在场、结果框保持原值、互斥态干净。
            // 调用数只 +2：首发＋补发，finalize 这一关就抛了。
            const blankToastErrors: string[] = [];
            const blankToastWindow = globalThis as unknown as { toastr?: Record<string, (message: string) => void> };
            blankToastWindow.toastr = { error: message => { blankToastErrors.push(message); } };
            runlog.clear();
            const callsBeforeBlank2 = calls.length;
            const resultBeforeBlank2 = store.resultText;
            globalThis.fetch = blankFetch({ n: 2 });
            store.requestText = '补发仍空试验';
            try {
                await store.generate();
            } finally {
                delete blankToastWindow.toastr;
            }
            const blankStages2 = calls.slice(callsBeforeBlank2).map(c => stageOfRequest(c.body));
            const blankRecords2 = runlog.records.filter(r => r.task === 'persona');
            check('端到端：补发仍空→恰补发一次（不循环）、两条记录都翻失败、finalize 抛「API 返回为空」（toast 在场、结果框保持原值、互斥态干净）',
                blankStages2.join(',') === 'personaGen,personaGen'
                && store.resultText === resultBeforeBlank2
                && store.isProcessing === false && store.processingLabel === ''
                && blankRecords2.length === 2
                && blankRecords2[0]?.ok === false && (blankRecords2[0]?.error ?? '').includes('补发')
                && blankRecords2[1]?.ok === false && blankRecords2[1]?.recovery === undefined
                && blankToastErrors.length === 1 && blankToastErrors[0].includes('API 返回为空'),
                `stages=${blankStages2.join(',')} records=${blankRecords2.map(r => `${String(r.ok)}/${r.recovery ?? '-'}/${(r.error ?? '').slice(0, 14)}`).join(' | ')} toast=${JSON.stringify(blankToastErrors)}`);
        } finally {
            globalThis.fetch = stageFetch;
        }

// 取消通道：挂起不响应的端点（只认 signal）＋「停止」→ 中断传播、
        // 互斥复位、结果不误写、取消不作错误弹报（lastRun.request 换种子
        // 证明第二次生成确已进入链路；轮询等 fetch 真被进入后才取消——
        // 请求中 abort→归类才是主战场，pre-aborted 入口只是兜底）
        let fetchEntered = false; // 闭包内赋值：真值连词判定（初始化字面量会窄化，禁 === true 比较）
        globalThis.fetch = ((_url: string | URL, init?: RequestInit) => {
            fetchEntered = true;
            return new Promise<Response>((_resolve, reject) => {
                const abortLike = () => reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
                if (init?.signal?.aborted) abortLike();
                else init?.signal?.addEventListener('abort', abortLike);
            });
        }) as typeof fetch;
        const resultBeforeCancel = store.resultText;
        store.requestText = '取消试验';
        const pending = store.generate();
        for (let i = 0; i < 100 && !fetchEntered; i++) await new Promise(r => setTimeout(r, 1));
        store.cancelGeneration();
        await pending;
        check('端到端：生成可中途停止（请求已发出后取消、归类为取消、复位不误写）',
            fetchEntered
            && store.lastRun?.request === '取消试验'
            && store.isProcessing === false && store.processingLabel === ''
            && store.resultText === resultBeforeCancel,
            `fetchEntered=${String(fetchEntered)} result=${store.resultText}`);

        // 切会话取消：CHAT_CHANGED 到达时中止 in-flight 那轮——它带的
        // wiText/开场白快照属于旧会话，放它跑完就是把旧档案落进新会话的
        // 编辑现场。挂起桩只认 signal，与上条同一形状。
        let chatSwitchEntered = false;
        globalThis.fetch = ((_url: string | URL, init?: RequestInit) => {
            chatSwitchEntered = true;
            return new Promise<Response>((_resolve, reject) => {
                const abortLike = () => reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
                if (init?.signal?.aborted) abortLike();
                else init?.signal?.addEventListener('abort', abortLike);
            });
        }) as typeof fetch;
        const resultBeforeChatSwitch = store.resultText;
        // 记账判据取 nextId 增量而非记录条数：ring 满了以后 push 不再涨长度，
        // 按条数看会得到「一条没记」的假象。恰好 +1 同时钉住「无双记」。
        const runlogIdBeforeChatSwitch = useRunlogStore().nextId;
        store.requestText = '切聊天取消试验';
        const chatSwitchPending = store.generate();
        for (let i = 0; i < 100 && !chatSwitchEntered; i++) await new Promise(r => setTimeout(r, 1));
        store.handleChatChanged();
        await chatSwitchPending;
        check('端到端：切聊天中止 in-flight 生成（互斥即刻复位、结果不误写、lastRun 清空）',
            chatSwitchEntered
            && store.isProcessing === false && store.processingLabel === ''
            && store.resultText === resultBeforeChatSwitch && store.lastRun === null,
            `fetchEntered=${String(chatSwitchEntered)} result=${store.resultText}`);
        const runlogAfterChatSwitch = useRunlogStore();
        const cancelRunRecord = runlogAfterChatSwitch.records.find(record => record.id >= runlogIdBeforeChatSwitch);
        check('端到端：取消在运行日志留痕（传输层单一写入点恰落一条 persona 失败记录，无双记）',
            runlogAfterChatSwitch.nextId === runlogIdBeforeChatSwitch + 1
            && cancelRunRecord?.task === 'persona' && cancelRunRecord.ok === false,
            `nextId ${runlogIdBeforeChatSwitch}→${runlogAfterChatSwitch.nextId} `
            + `record=${JSON.stringify(cancelRunRecord && { id: cancelRunRecord.id, task: cancelRunRecord.task, ok: cancelRunRecord.ok })}`);

        // 切聊天落在「世界书收集」窗口内：收集是真挂起点且不收取消信号，
        // abort 抵达时这一轮已在飞、lastRun 却还没落。桩把单书装载做成手动
        // resolve 的 Promise 造出该窗口（可换实现位经 scripts/smoke.mjs 的
        // loadWorldInfo 转发层，模块存根取的是函数快照）。
        const windowStubs = smokeStubs();
        const originalChatForWindow = windowStubs.chat_metadata;
        const defaultWorldBookImpl = windowStubs.loadWorldInfoImpl;
        let worldBookEntered = false;
        let releaseWorldBook = (): void => {};
        windowStubs.loadWorldInfoImpl = () => new Promise(resolve => {
            worldBookEntered = true;
            releaseWorldBook = () => resolve({
                entries: { '1': { uid: 1, comment: '窗口条目', content: '窗口内容', key: [], disable: false, depth: 1, position: 0 } },
            });
        });
        windowStubs.setChatMetadata({ ...originalChatForWindow, world_info: '冒烟世界书' });
        let collectWindowFetchCalls = 0;
        globalThis.fetch = (() => {
            collectWindowFetchCalls += 1;
            throw new Error('收集窗口内不该发出请求——这一轮已被判死');
        }) as typeof fetch;
        const resultBeforeCollectWindow = store.resultText;
        try {
            store.requestText = '收集窗口切聊天试验';
            const collectWindowPending = store.generate();
            for (let i = 0; i < 100 && !worldBookEntered; i++) await new Promise(r => setTimeout(r, 1));
            store.handleChatChanged();
            releaseWorldBook();
            await collectWindowPending;
            check('端到端：切聊天落在世界书收集窗口内也不写回旧会话 lastRun（请求未发出、结果不误写、互斥复位）',
                worldBookEntered
                && store.lastRun === null
                && collectWindowFetchCalls === 0
                && store.resultText === resultBeforeCollectWindow
                && store.isProcessing === false && store.processingLabel === '',
                `worldBookEntered=${String(worldBookEntered)} lastRun=${JSON.stringify(store.lastRun)} `
                + `fetch=${collectWindowFetchCalls} isProcessing=${String(store.isProcessing)}`);
        } finally {
            windowStubs.setChatMetadata(originalChatForWindow);
            windowStubs.loadWorldInfoImpl = defaultWorldBookImpl;
        }

        // 宿主错误信封：生成失败被宿主包装成 HTTP 200 + 正常响应壳（流式补
        // 一帧带 `tauritavern-error-chunk-` 前缀 id 的错误帧）。不认信封 id，
        // 错误正文就会冒充模型产出返回上层——实测事故形态。e2e 锁用户可见面：
        // 错误 toast 带真实事故文案、结果框保持原值、互斥态干净。
        const envelopeToastErrors: string[] = [];
        const envelopeWindow = globalThis as unknown as { toastr?: Record<string, (message: string) => void> };
        envelopeWindow.toastr = { error: message => { envelopeToastErrors.push(message); } };
        const callsBeforeEnvelope = calls.length;
        const resultBeforeEnvelope = store.resultText;
        store.requestText = '宿主错误信封试验';
        globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
            calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) as CapturedRequest['body'] });
            const encoder = new TextEncoder();
            const frames = [
                encoder.encode(`data: ${JSON.stringify({
                    id: 'tauritavern-error-chunk-1791461520',
                    choices: [{ delta: { content: '[API 错误]\n连接目标服务失败：当前网络、VPN、代理或接口地址可能暂时不可用。' } }],
                })}\n\n`),
                encoder.encode('data: [DONE]\n\n'),
            ];
            return {
                ok: true,
                status: 200,
                body: { getReader: () => ({
                    read: async () => frames.length > 0 ? { done: false, value: frames.shift() } : { done: true },
                    cancel: async () => undefined,
                }) },
            } as unknown as Response;
        }) as typeof fetch;
        try {
            await store.generate();
            check('端到端：宿主错误信封抛错中断（错误 toast 带事故文案、结果框与互斥态干净）',
                envelopeToastErrors.length === 1 && envelopeToastErrors[0].includes('连接目标服务失败')
                && store.resultText === resultBeforeEnvelope
                && store.isProcessing === false && store.processingLabel === '',
                `calls=${calls.length - callsBeforeEnvelope} toast=${JSON.stringify(envelopeToastErrors).slice(0, 60)}`);
        } finally {
            delete envelopeWindow.toastr;
        }

        // 流内上游错误帧 e2e（判别性主断言，真跑 runGeneration）：请求以
        // assistant 起手词结尾，首发被网关以「末条是模型轮」400 拒收（真实
        // 事故帧）——必须触发去起手词重试且第二次成功。锁用户可见行为
        // （实发 fetch body 的末条角色），不锁上游文案形状。
        // 本例直调 runGeneration：事件回调只记账，设置域必须纹丝不动——能力
        // 记忆是组合根（store）的职责，生成链不反写兄弟域。
        let learnedEvents = 0;
        const prefillRetryBefore = calls.length;
        globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
            const body = JSON.parse(String(init?.body ?? '{}')) as CapturedRequest['body'];
            calls.push({ url: String(url), body });
            // 「末条是模型轮」才拒收——真事故的判别依据在 body 里，不在调用序
            // 里：端点不收带起手词的请求，去掉起手词的重试即通
            if (endsWithPrefill(body)) {
                return fakeSSEStream([
                    `data: {"error":{"message":"upstream status 400: {\\"error\\":{\\"code\\":400,\\"message\\":\\"Requests ending with a model turn are not supported.\\",\\"status\\":\\"INVALID_ARGUMENT\\"}}","type":"invalid_request_error","param":null,"code":"invalid_argument"}}\n\n`,
                ]);
            }
            return sseResponse(replyForRequest(body));
        }) as typeof fetch;
        const prefillRun = await runGeneration({
            route: { providerId: 'smoke-endpoint', identity: { kind: 'provider', url: 'https://smoke.example.com/v1', key: 'sk-smoke' }, model: 'smoke-model', temperature: 1, reasoningEffort: 'high', noPrefill: false },
            request: '流内错误帧重试试验',
            wiText: '',
            greetingsText: '',
            onPrefillUnsupported: () => { learnedEvents += 1; },
        });
        const first400 = calls[prefillRetryBefore]?.body.messages ?? [];
        const retryOk = calls[prefillRetryBefore + 1]?.body.messages ?? [];
        check('端到端：流内上游错误帧触发去 prefill 重试（首发末条 assistant、重试末条 user、成功落地）',
            calls.length === prefillRetryBefore + 2
            && first400[first400.length - 1]?.role === 'assistant'
            && retryOk[retryOk.length - 1]?.role === 'user'
            && retryOk.length === first400.length - 1
            && learnedEvents === 1
            && readApiDomain().find(p => p.id === 'smoke-endpoint')?.noPrefill === false
            && prefillRun.profile === '姓名: 阿德\n年龄: 20',
            `firstLast=${first400[first400.length - 1]?.role} retryLast=${retryOk[retryOk.length - 1]?.role} `
            + `events=${learnedEvents} `
            + `noPrefill=${String(readApiDomain().find(p => p.id === 'smoke-endpoint')?.noPrefill)} profile=${prefillRun.profile}`);

        // 学习写穿设置域（判别性主断言，走组合根 store.generate()）：同一场
        // 400 家族事故重跑一次——事件必须经 store 的 handler 落到服务商条目，
        // 直调 runGeneration 不会写（上一断言已锁这条边界）。
        setProviderNoPrefill('smoke-endpoint', false);
        const learnBefore = calls.length;
        globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
            const body = JSON.parse(String(init?.body ?? '{}')) as CapturedRequest['body'];
            calls.push({ url: String(url), body });
            if (endsWithPrefill(body)) {
                return fakeSSEStream([
                    `data: {"error":{"message":"upstream status 400: {\\"error\\":{\\"code\\":400,\\"message\\":\\"Requests ending with a model turn are not supported.\\",\\"status\\":\\"INVALID_ARGUMENT\\"}}","type":"invalid_request_error","param":null,"code":"invalid_argument"}}\n\n`,
                ]);
            }
            return sseResponse(replyForRequest(body));
        }) as typeof fetch;
        store.requestText = '学习触发试验';
        await store.generate();
        check('端到端：去 prefill 重试成功后端点条目落 noPrefill=true（学习经组合根写穿设置域）',
            calls.length === learnBefore + 2 && readApiDomain().find(p => p.id === 'smoke-endpoint')?.noPrefill === true,
            `calls=${calls.length - learnBefore} noPrefill=${String(readApiDomain().find(p => p.id === 'smoke-endpoint')?.noPrefill)}`);

        // 对照（与学习触发器异向，否则判不了别）：复位后跑「400+prefill →
        // 去 prefill 重试仍 400 失败」——证据不足，不得落标记；两次失败都
        // 真实发生（重试末条 user 证明第二次是无 prefill 的重发），错误
        // toast 带真实事故文案、结果框保持原值（用户可见面锁三件套）
        setProviderNoPrefill('smoke-endpoint', false);
        const failBefore = calls.length;
        const failToastErrors: string[] = [];
        const failWindow = globalThis as unknown as { toastr?: Record<string, (message: string) => void> };
        failWindow.toastr = { error: message => { failToastErrors.push(message); } };
        globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
            calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) as CapturedRequest['body'] });
            return fakeSSEStream([
                `data: {"error":{"message":"upstream status 400: {\\"error\\":{\\"code\\":400,\\"message\\":\\"Requests ending with a model turn are not supported.\\",\\"status\\":\\"INVALID_ARGUMENT\\"}}","type":"invalid_request_error","param":null,"code":"invalid_argument"}}\n\n`,
            ]);
        }) as typeof fetch;
        const resultBeforeFail = store.resultText;
        try {
            store.requestText = '重试仍失败对照试验';
            await store.generate();
        } finally {
            delete failWindow.toastr;
        }
        const failFirst = (calls[failBefore]?.body.messages ?? []) as Array<{ role: string }>;
        const failRetry = (calls[failBefore + 1]?.body.messages ?? []) as Array<{ role: string }>;
        check('端到端：重试仍失败不落标记（两次真实失败、错误 toast 带事故文案、结果框保持原值、noPrefill 保持 false）',
            calls.length === failBefore + 2
            && failFirst[failFirst.length - 1]?.role === 'assistant'
            && failRetry[failRetry.length - 1]?.role === 'user'
            && failToastErrors.length === 1 && failToastErrors[0].includes('upstream status 400')
            && store.resultText === resultBeforeFail && store.isProcessing === false
            && readApiDomain().find(p => p.id === 'smoke-endpoint')?.noPrefill === false,
            `calls=${calls.length - failBefore} toast=${JSON.stringify(failToastErrors).slice(0, 60)} `
            + `result=${store.resultText} noPrefill=${String(readApiDomain().find(p => p.id === 'smoke-endpoint')?.noPrefill)}`);
    } finally {
        globalThis.fetch = originalFetch;
        writeApiDomain([]);
        seedTaskProfiles('', '');
    }
}

// 8) store 互斥＋会话感知
// ---------------------------------------------------------------------------

async function runStoreChecks(): Promise<void> {
    // collectWorldInfoContext：全量注入（无绑定书＝空桶 → 空白上下文）
    const wiText = await collectWorldInfoContext();
    check('generation：全量注入上下文收集空桶返回空串（不抛错）', typeof wiText === 'string');

    // store 互斥：isProcessing 期间 generate 立即返回
    const store = usePersonaStore();
    store.isProcessing = true;
    store.processingLabel = '占用标记';
    const lastRunBefore = store.lastRun;
    await store.generate();
    check('store：生成期间再触发被互斥忽略（lastRun 不变、label 不变）',
        store.lastRun === lastRunBefore && store.processingLabel === '占用标记');
    store.isProcessing = false;
    store.processingLabel = '';

    // 任务模型未配置 fail fast（档案行空＝未配置态）
    seedTaskProfiles('', '');
    store.requestText = '合成需求';
    const resultBefore = store.resultText;
    await store.generate();
    check('store：任务模型未配置 fail fast（不进生成、互斥态干净、结果不误写）',
        store.isProcessing === false && store.processingLabel === '' && store.resultText === resultBefore);
    seedTaskProfiles('', '');

    // 会话感知：CHAT_CHANGED 处理（lastRun 无条件清空、开场白重置为默认档
    // ＝greetings 在场注入 #0、宿主快照无条件重拉
    // ——读取廉价，指纹门控收益为零；指纹仅用于日志观测）
    const liveStubs = (globalThis as unknown as {
        __TT_SMOKE_STUBS__: {
            characters: unknown[];
            setCharacters(v: unknown[]): void;
            eventSource: { emit(type: string, ...args: unknown[]): unknown };
        };
    }).__TT_SMOKE_STUBS__;
    const backupChars = liveStubs.characters;
    liveStubs.setCharacters([{ data: { first_mes: '你好，旅行者' } }]);
    store.refreshHostData();
    store.lastRun = { request: '旧会话需求', wiText: '旧会话 wiText 快照', greetingsText: '' };
    store.selectGreeting(null);
    store.handleChatChanged();
    check('store：CHAT_CHANGED 重置开场白为默认档（有开场白卡＝注入 #0，显式「不注入」不跨会话）＋清 lastRun',
        store.greetings.length > 0 && store.selectedGreetingIndex === 0 && store.lastRun === null);

    // 接线全链（stub 宿主 emit→eventBus.on 订阅→handleChatChanged）：
    // 直调断言只测 handler 逻辑，此条证订阅真实在位（防接线被误删）
    store.selectGreeting(null);
    liveStubs.eventSource.emit(event_types.CHAT_CHANGED);
    check('store：CHAT_CHANGED 接线全链（宿主 emit→订阅→重置默认档）',
        store.selectedGreetingIndex === 0);

    // 无开场白卡：默认回落「不注入」（null）；验毕恢复空卡基线
    liveStubs.setCharacters([]);
    store.handleChatChanged();
    check('store：无开场白卡默认不注入（greetings 空时重置为 null）',
        store.greetings.length === 0 && store.selectedGreetingIndex === null);
    liveStubs.setCharacters(backupChars);

    // charKey 兜底（stubContext.characterId=null → 'global_no_char'）
    check('store：charKey 兜底 global_no_char（|| 兜底、字符串口径）', store.charKey === 'global_no_char');

    // 显式保存点：persistUserContext 写域
    store.requestText = '保存点需求';
    store.resultText = '姓名: 保存点';
    store.persistUserContext();
    const persisted = readPersonaDomain().userContext;
    check('store：显式保存点写域（persistUserContext 落 userContext）',
        persisted.request === '保存点需求' && persisted.result === '姓名: 保存点');

    // 域写单通道 normalize 回读（未知字段丢弃的显式保真）
    const tt = extension_settings.ttToolkit as Record<string, unknown> | undefined;
    const raw = tt?.persona as Record<string, unknown> | undefined;
    if (raw) raw.junkField = '污染';
    const reread = readPersonaDomain() as unknown as Record<string, unknown>;
    check('storage：域读回 normalize 丢弃未知字段（显式保真纪律）', !('junkField' in reread));
    // 还原（去掉污染键：写域 normalize 单通道自然丢弃）
    writePersonaDomain(d => { d.userContext = { request: '', result: '' }; });
    const after = readPersonaDomain() as unknown as Record<string, unknown>;
    check('storage：写域单通道清理污染键（normalize 落盘）', !('junkField' in after));
}

// ---------------------------------------------------------------------------
// 9) 宿主可变绑定活取用回归（stub 活绑定 setter，快照转出回归红线）
// ---------------------------------------------------------------------------

interface SmokeStubs {
    characters: Record<string, unknown>[];
    chat_metadata: Record<string, unknown>;
    loadWorldInfoImpl(name: string): Promise<{ entries: Record<string, unknown> }>;
    setCharacters(v: Record<string, unknown>[]): void;
    setChatMetadata(v: Record<string, unknown>): void;
    setThisChid(v: string): void;
}

function smokeStubs(): SmokeStubs {
    return (globalThis as unknown as { __TT_SMOKE_STUBS__: SmokeStubs }).__TT_SMOKE_STUBS__;
}

function runHostLiveBindingChecks(): void {
    const stubs = smokeStubs();

    // 读通道活取用：this_chid 运行中变更即跟随
    const backupChars = stubs.characters;
    try {
        stubs.setCharacters([{ name: '卡A' }, { name: '卡B' }]);
        stubs.setThisChid('1');
        check('host 活取用：this_chid 运行中变更即跟随——stub 置新角色索引后 getCurrentCharacter 读到新卡（快照转出回归红线）',
            getCurrentCharacter()?.name === '卡B',
            `name=${String(getCurrentCharacter()?.name)}`);
    } finally {
        stubs.setCharacters(backupChars);
        stubs.setThisChid('0');
    }
}

// ---------------------------------------------------------------------------
// 10) 人设写回渲染通道（宿主描述框/人设列表的刷新调用不能漏）
// ---------------------------------------------------------------------------

interface PersonaWriteStubs {
    power_user: Record<string, unknown>;
    personasCalls: {
        initPersona: number;
        setUserAvatar: number;
        setPersonaDescription: number;
        getUserAvatarsLog: Array<[boolean, string]>;
    };
}

function personaWriteStubs(): PersonaWriteStubs {
    return (globalThis as unknown as { __TT_SMOKE_STUBS__: PersonaWriteStubs }).__TT_SMOKE_STUBS__;
}

/** 存根里登记一个人设（personas 真源＝{头像id: 显示名}）。 */
function seedPersona(stubs: PersonaWriteStubs, avatarId: string, name: string): void {
    const personas = stubs.power_user.personas as Record<string, string>;
    personas[avatarId] = name;
}

/** 刷人设列表的调用计数：渲染调用与幽灵键防御的取名调用同走 getUserAvatars，只有入参能分辨。 */
function rendersFor(log: Array<[boolean, string]>, avatarId: string): number {
    return log.filter(([doRender, openPageAt]) => doRender && openPageAt === avatarId).length;
}

async function runPersonaWriteBackChecks(): Promise<void> {
    const stubs = personaWriteStubs();
    const calls = stubs.personasCalls;
    const descriptionBefore = stubs.power_user.persona_description;
    const setDescBefore = calls.setPersonaDescription;
    const initBefore = calls.initPersona;
    const avatarLogBefore = calls.getUserAvatarsLog.length;
    const personas = stubs.power_user.personas as Record<string, string>;
    const descriptions = stubs.power_user.persona_descriptions as Record<string, { description?: string }>;
    const originalFetch = globalThis.fetch;
    // 建档分支要真走头像上传（默认头像取 PNG → /api/avatars/upload 落盘
    // 才存得住描述）——fetch 桩按 URL 分发，两个方法各回一个够用的响应
    const uploadPath = '1700000000000-smoke-persona.png';
    // 非选中人设：覆盖分支的 setUserAvatar 静默切换面只有第二张头像才可达
    //（它同样要过幽灵键防御——头像文件不在 getUserAvatars 返回表里的键会被
    // 当旧插件脏数据整条删掉），故桩的头像文件表预置了这一张
    const otherAvatarId = 'user-other.png';
    globalThis.fetch = (async (url: string | URL) => (String(url) === '/api/avatars/upload'
        ? { ok: true, status: 200, json: async () => ({ path: uploadPath }) }
        : { ok: true, status: 200, blob: async () => new Blob(['stub']) })) as unknown as typeof fetch;
    try {
        // 建档分支：personas 无同名 → 上传建档（不切选中态，描述框无须重填）
        const created = await upsertPersona('冒烟新建人设', '冒烟描述·建档');
        // 建档的落库结果必须在下一次 upsert 的 cleanGhostPersonaKeys 之前取：
        // uploadPath 不在桩的头像文件表里，再进一次写回就被当幽灵键删掉，
        // 而 avatarId 早在调 initPersona 之前就返回了——不立刻断言等于没断
        check('写回：建档分支 initPersona 恰一次且 personas 与描述符双写落地',
            calls.initPersona - initBefore === 1
            && personas[uploadPath] === '冒烟新建人设'
            && descriptions[uploadPath]?.description === '冒烟描述·建档',
            `initPersona=${calls.initPersona - initBefore} personas=${String(personas[uploadPath])} desc=${String(descriptions[uploadPath]?.description)}`);
        // 覆盖分支：把桩的选中头像登记进 personas（名字即真源键），随后
        // 按名 upsert 必走覆盖分支且命中选中态
        seedPersona(stubs, 'user-default.png', '冒烟已选人设');
        const updated = await upsertPersona('冒烟已选人设', '冒烟描述·覆盖');
        const avatarLog = calls.getUserAvatarsLog.slice(avatarLogBefore);
        check('写回：两条分支都刷人设列表（各一次 getUserAvatars(true, 本人设 id)）',
            created.created && created.avatarId === uploadPath
            && !updated.created && updated.avatarId === 'user-default.png'
            && rendersFor(avatarLog, uploadPath) === 1 && rendersFor(avatarLog, 'user-default.png') === 1,
            `log=${JSON.stringify(avatarLog)} created=${created.avatarId} updated=${updated.avatarId}`);
        check('写回：覆盖选中人设时刷描述框（setPersonaDescription 恰一次、镜像字段与描述符同步为新描述）',
            calls.setPersonaDescription - setDescBefore === 1
            && stubs.power_user.persona_description === '冒烟描述·覆盖'
            && descriptions['user-default.png']?.description === '冒烟描述·覆盖',
            `setPersonaDescription=${calls.setPersonaDescription - setDescBefore} mirror=${String(stubs.power_user.persona_description)}`);
        // 非选中人设覆盖：镜像写与刷描述框都归选中态独占，改走 setUserAvatar
        // 静默切换（列表照刷）。这条分支此前零断言，整段删掉冒烟仍全绿
        seedPersona(stubs, otherAvatarId, '冒烟未选人设');
        const setAvatarBefore = calls.setUserAvatar;
        const setDescBeforeSwitch = calls.setPersonaDescription;
        const switchLogBefore = calls.getUserAvatarsLog.length;
        const mirrorBefore = stubs.power_user.persona_description;
        const switched = await upsertPersona('冒烟未选人设', '冒烟描述·切换');
        const switchLog = calls.getUserAvatarsLog.slice(switchLogBefore);
        check('写回：覆盖非选中人设走 setUserAvatar 静默切换（恰一次、不刷描述框、镜像不动、列表仍刷本人设）',
            !switched.created && switched.avatarId === otherAvatarId
            && calls.setUserAvatar - setAvatarBefore === 1
            && calls.setPersonaDescription - setDescBeforeSwitch === 0
            && stubs.power_user.persona_description === mirrorBefore
            && descriptions[otherAvatarId]?.description === '冒烟描述·切换'
            // 幽灵键防御的取名调用与刷列表调用同走此表，两次以外即纪律漂移
            && switchLog.length === 2 && rendersFor(switchLog, otherAvatarId) === 1,
            `setUserAvatar=${calls.setUserAvatar - setAvatarBefore} setPersonaDescription=${calls.setPersonaDescription - setDescBeforeSwitch} mirror=${String(stubs.power_user.persona_description)} log=${JSON.stringify(switchLog)}`);

        // 覆盖直写：宿主正文与结果框不同，saveToPersona 也不问、直接写回。
        // 此前这里是一道「宿主侧改过要先确认」的闸（快照比对＋confirm），
        // 用户裁决砍掉——按钮小、点错无所谓，二次确认纯属浪费时间；成功
        // 反馈只剩 toast。锁住：写通道恰一次、镜像同步、成功 toast 恰一条。
        const writeStore = usePersonaStore();
        const resultBeforeWrite = writeStore.resultText;
        const successToasts: string[] = [];
        const otherToasts: string[] = [];
        const toastWindow = globalThis as unknown as { toastr?: Record<string, (message: string) => void> };
        try {
            seedPersona(stubs, 'user-default.png', '冒烟直写人设');
            stubs.power_user.persona_description = '宿主侧手改过的正文';
            writeStore.resultText = '冒烟描述·直写';
            // 成功与失败都记（失败面若被触发，诊断串里要看得见原因）
            toastWindow.toastr = {
                success: message => { successToasts.push(message); },
                error: message => { otherToasts.push(`error:${message}`); },
                warning: message => { otherToasts.push(`warning:${message}`); },
                info: message => { otherToasts.push(`info:${message}`); },
            };
            const setDescBeforeWrite = calls.setPersonaDescription;
            const initBeforeWrite = calls.initPersona;
            const setAvatarBeforeWrite = calls.setUserAvatar;
            await writeStore.saveToPersona();
            check('覆盖直写：宿主正文与结果框不同也不问、写通道恰一次、镜像同步、成功 toast 恰一条',
                calls.setPersonaDescription - setDescBeforeWrite === 1
                && calls.initPersona === initBeforeWrite
                && calls.setUserAvatar === setAvatarBeforeWrite
                && stubs.power_user.persona_description === '冒烟描述·直写'
                && successToasts.length === 1
                && successToasts[0] === TEXT.TOAST_SAVE_SUCCESS('冒烟直写人设'),
                `setDesc=${calls.setPersonaDescription - setDescBeforeWrite} init=${calls.initPersona - initBeforeWrite} `
                + `setAvatar=${calls.setUserAvatar - setAvatarBeforeWrite} mirror=${String(stubs.power_user.persona_description)} toasts=${JSON.stringify(successToasts)} other=${JSON.stringify(otherToasts)}`);
        } finally {
            delete toastWindow.toastr;
            writeStore.resultText = resultBeforeWrite;
        }
    } finally {
        globalThis.fetch = originalFetch;
        delete personas[uploadPath];
        delete personas['user-default.png'];
        delete personas[otherAvatarId];
        delete descriptions[uploadPath];
        delete descriptions['user-default.png'];
        delete descriptions[otherAvatarId];
        stubs.power_user.persona_description = descriptionBefore;
    }
}

// ---------------------------------------------------------------------------
// 11) 壳真钩子（人设 tab 描述符的 onActivate）
// ---------------------------------------------------------------------------

/**
 * 壳真钩子：宿主派生快照的刷新挂在 tab 描述符的 onActivate 上。组件内的
 * onActivated 在未启用 KeepAlive 的壳里永不触发——把刷新挂在它上面等于
 * 每次进 tab 都不刷新（壳真钩子＝壳的激活回调，ApiTab 同款）。
 *
 * 断言两件事：钩子真的注册在描述符上；它只刷派生数据（开场白），结果框里
 * 的编辑现场一个字都不动。
 */
function runShellHookChecks(): void {
    const store = usePersonaStore();
    const stubs = smokeStubs();
    const personaTab = createPersonaTab();
    const backupChars = stubs.characters;
    const resultBeforeActivate = store.resultText;
    try {
        stubs.setCharacters([{ data: { first_mes: '壳钩子新会话开场白' } }]);
        store.greetings = [];
        personaTab.onActivate?.();
        check('壳钩子：人设 tab 描述符注册 onActivate 且每次激活刷宿主派生快照（开场白跟随、resultText 编辑现场不动）',
            typeof personaTab.onActivate === 'function'
            && store.greetings.length === 1
            && store.greetings[0].content === '壳钩子新会话开场白'
            && store.resultText === resultBeforeActivate,
            `onActivate=${typeof personaTab.onActivate} greetings=${JSON.stringify(store.greetings)}`);
    } finally {
        stubs.setCharacters(backupChars);
        store.refreshHostData();
    }
}

/** 冒烟入口（main.ts node 分支调用）。 */
export async function runPersonaSmoke(): Promise<void> {
    console.info('=== persona 提示词引擎/纯函数/api 形状/端到端/互斥/写回渲染机判 ===');
    runPromptsChecks();
    runPersonaAssemblyChecks();
    await runPersonaAssemblyDumpChecks();
    runPureFunctionChecks();
    await runApiChecks();
    await runGenerationTimeoutChecks();
    await runPersonaE2EChecks();
    await runStoreChecks();
    runHostLiveBindingChecks();
    await runPersonaWriteBackChecks();
    runShellHookChecks();
    if (failures.length > 0) {
        console.error(`[persona-smoke] ${failures.length} 项 FAIL：${failures.join('；')}`);
        process.exitCode = 1;
        return;
    }
    console.info('[persona-smoke] OK：提示词引擎与固定骨架契约（占位符面/骨架行形逐块逐叶＝目录/定义段一叶一行落真实键·行数＝leafCount/definition 非空率/模板「块·叶」全落真实键/叶数口径单源）、persona 组装（占位符全填＋骨架进 target_schema、正文「块·叶」全落真实键、定义段整段＝目录渲染）、dump 按任务、stripYamlFence 判据（围栏提取/prefill 补回：首块键接写补头、散言前导不补、目录现值首叶行补头）、api 客户端形状（请求体两档/SSE 帧状态机/流内上游错误帧真实事故样本/error:null 反向守门/宿主错误信封 id 判别）、端到端单段链（请求形状/引擎管线/结果落地/破限注入恰一次＋观测面收敛＋悬空 fail-soft/正文空补发一次成功·补发仍空 finalize 抛/流内错误帧去 prefill 重试＋学习经组合根写穿设置域/已标记端点起手词摘除/重试仍失败不落标记）、生成超时与取消分流、全量注入空桶、store 互斥与显式保存点、CHAT_CHANGED 会话感知、切聊天取消 in-flight（含世界书收集窗口）、人设写回渲染通道、壳真钩子、覆盖直写');
}
