/**
 * PersonaWeaver fork 生成链：首次生成两段（curator 策展 schema →
 * personaGen 按 schema 填充）。提示词模板与模块
 * 管线在统一提示词引擎（src/prompts——按任务键取配置，assemble＋占位
 * 符填充＋trace/dump 一致可观测），本文件只承载任务上下文收集与调用链。
 *
 * MODIFICATIONS（相对上游 fork）：
 * - Anthropic 原生分支整体退役（只保留 OpenAI 兼容形态）。
 * - 主 API（宿主生成路由）与独立 API（直连 Bearer fetch）
 *   两条通道合一，走统一端点表＋共享请求客户端。
 * - 字符串拼接组装退役——消息组装走引擎管线（persona 两任务
 *   键的模块与模板在代码默认模板内置）。
 * - DOM 读值链（getIndepTimeoutSec/getIndepStreamEnabled）退役：调用面只剩
 *   任务路由（GenerationApiConfig）。
 * - setGenProgress 直写 jQuery 按钮退役：onProgress 回调由 store 接管。
 * - toastr.info(prefill 重试) 退役：onPrefillRetry 回调归调用方 toast。
 * - collectContextData 的 DOM 勾选读取与「UI 勾选 → 存储域已存选择 →
 *   enabled 兜底」三级取条目整体退役：世界书改全量注入（绑定书全集条目
 *   拼接，无视任何条目规则），勾选/钉选域已随域形状删除。
 * - yieldToBrowser(requestAnimationFrame) 退役：Vue 渲染不靠逐书让帧。
 * - 整份审稿修订轮整体退役（两段链；目录漂移体检保留，挂档案段收尾）。
 * - 宿主导入一律经 host 层（check-imports 纪律）：getCharacterName /
 *   getUserDisplayName / 世界书通道都从 '@/host' 进；预设影响不走 host
 *   预设解析（任务级预设已退役）——破限注入走 apis/preset-inject 传输层
 *   前缀；模型请求走 '@/modules/apis/client'（@sillytavern 导入面只在 src/host/）。
 */

import { getCharacterInfoText, getCharacterName, getUserDisplayName, getContextWorldBooks, getWorldBookEntries } from '@/host';
import { isBlankResponseContent, type GenerateMessage } from '@/modules/apis/client';
import { resolveJailbreakMessages } from '@/modules/apis/preset-inject';
import {
    assembleMessages,
    renderDump,
    DEFAULT_PROMPT_CONFIGS,
    type ModuleTrace,
    type PersonaAssemblySources,
    type TaskKey,
} from '@/prompts';
import { DEFAULT_TEMPLATES } from './prompts';
import { PersonaRunCancelled, requestOnce, type GenerationApiConfig, type RequestOnceParams } from './generation-request';
import {
    PREFILL_FENCE,
    PREFILL_SCHEMA,
    stripYamlFence,
    wrapAsXiTaReference,
    wrapInputForSafety,
} from './generation-wrap';
import { analyzeCatalogDrift } from './redundancy';
import { isSchemaSkeleton, parseYamlToBlocks } from './yaml';
import { PERSONA_BLOCK_CATALOG, isSkeletonLeaf } from '@/modules/persona/catalog';
import { createTtlog } from '@/host/ttlog';

// 调用面与围栏面的公开面经此转出：消费方（store、排障注册处与冒烟）认的
// 是「生成链」这一个模块名，拆开后外部 import 面不变。
export { PersonaRunCancelled, type GenerationApiConfig, stripYamlFence };

const log = createTtlog('modules/persona/generation');

/**
 * 回退骨架（目录骨架标记的推导物）＋出厂自断言：它必须自身是一份可解析
 * 的骨架，且每个块键、每个叶键都在策展目录里。策展失败时链路由这份骨架
 * 兜底，骨架坏了却照发＝用户拿到一份结构错的档案且全程无报错；自断言把
 * 这层拦在出厂，不推给冒烟去发现。
 */
const SKELETON_FALLBACK = ((): string => {
    const skeleton = DEFAULT_TEMPLATES.user;
    const blocks = parseYamlToBlocks(skeleton);
    const catalogLeaves = new Map(
        PERSONA_BLOCK_CATALOG.map(b => [b.name, new Set(b.leaves.filter(isSkeletonLeaf).map(l => l.name))]),
    );
    const outside = [...blocks].flatMap(([block, body]) => {
        const known = catalogLeaves.get(block);
        const keys = (body.match(/^\s+(\S+):/gm) ?? []).map(k => k.trim().replace(/:$/, ''));
        if (!known) return [`块「${block}」不在目录里`];
        // 双向：解出来的键在目录里，且目录里该块标了骨架的叶一个不少地解了出来。
        // 只判前者时，键行正则切不出的叶（名字带 -／：）会整行丢掉、断言照样绿，
        // 而那正是骨架缺叶——模型拿到的是一份比目录少的档案，全程无报错。
        const missing = keys.length !== known.size
            ? [`块「${block}」解出 ${keys.length} 键 ≠ 目录骨架叶 ${known.size} 个`]
            : [];
        return [...missing, ...keys.filter(k => !known.has(k)).map(k => `叶「${block}·${k}」不在目录里`)];
    });
    if (!isSchemaSkeleton(skeleton) || blocks.size === 0 || outside.length > 0) {
        throw new Error(`回退骨架自断言未过：${outside.join('、') || '骨架不可解析或无块'}`);
    }
    return skeleton;
})();

/**
 * 世界书上下文收集（全量注入，已拍板无截断机制）：当前会话绑定书全集
 * （getContextWorldBooks 四绑定面）逐书全量条目拼接 `[DB:书名] content`
 * ——无视条目的 enabled/关键词触发等一切规则（getWorldBookEntries 本就
 * 不滤 disabled，返回前内部消化单书装载失败返回空表，天然不阻断）。
 */
export async function collectWorldInfoContext(): Promise<string> {
    const wiContent: string[] = [];
    for (const bookName of getContextWorldBooks()) {
        const entries = await getWorldBookEntries(bookName);
        for (const entry of entries) {
            wiContent.push(`[DB:${bookName}] ${entry.content}`);
        }
    }
    return wiContent.join('\n\n');
}

/**
 * persona 侧的任务键（收窄掉 choice）：本模块只组装/导出 persona 两段，
 * 放 choice 在这里是给「恒不可达的分支」留位置——键写进签名后编译器就会
 * 把误接挡住，那段抛错守卫随之没有存在面。
 */
type PersonaTaskKey = Exclude<TaskKey, 'choice'>;

/**
 * persona 任务消息组装（引擎管线）：按任务键取默认模板（任务键无编辑面，
 * 生效的就是 DEFAULT_PROMPT_CONFIGS 这一套），assemble＋占位符填充＋trace
 * 一条龙。返回值含 trace 供调用侧观测。
 */
function assemblePersonaMessages(task: PersonaTaskKey, sources: PersonaAssemblySources): { messages: GenerateMessage[]; trace: ModuleTrace[] } {
    const config = DEFAULT_PROMPT_CONFIGS[task];
    const result = assembleMessages(config.modules, sources);
    return { messages: result.messages, trace: result.trace };
}

export interface RunGenerationConfig extends GenerationApiConfig {
    request: string;
    wiText: string;
    greetingsText: string;
    onPrefillRetry?: () => void;
    /**
     * 去 prefill 重试成功后的「端点不收 prefill」事件处置（必填＝不设默认
     * no-op：能力记忆落档与用户提示都是跨域副作用，漏接＝能力永不再学且
     * 用户无感知；必填把漏接挡在编译期）。
     */
    onPrefillUnsupported: () => void;
    /** 段边界进度文案（「策展模板中…」/「生成中…」；store 接管按钮态）。 */
    onProgress?: (label: string) => void;
    /** 外部取消信号（「停止」按钮；贯穿两轮）。 */
    signal?: AbortSignal;
}

/** 生成链的结果：最终档案 ＋ 策展回退标记。 */
export interface GenerationResult {
    profile: string;
    /**
     * 策展段是否回退了内置骨架（true＝本次档案不是按模型定制模板生成的）。
     * 内存态，不落域：它描述「这份结果怎么来的」，
     * 结果框被清空/换会话读回旧档后都不再成立。UI 简报行消费它——打包版
     * 无 devtools，log.warn 用户看不见，分不清「政策没生效」与「策展回退」。
     */
    schemaFallback: boolean;
}

/**
 * 目录漂移体检告警：唯一的出口是这条 warn，返回 void —— 诊断不参与成败。
 *
 * 触发只看 `catalogDriftLeaves`——「目录里存在的块下，模型写出了目录没有的叶」，
 * 处置是改目录（catalog.ts）不是改档案。`unrecognizedBlocks` 与机制挂载块的叶
 * 不计入触发：机制挂载块按该世界的原生词汇命名，那份报告的字段注释写明「永远
 * 不必补叶」，把它们算进来等于每份挂机制块的正常档案都喊一次漂移。两个计数
 * 仍打进载荷作上下文。
 *
 * 载荷只有计数与符号名，**不带档案内文**：运行日志会被用户翻，档案正文是私事。
 *
 * 入口是判据层那条**不抛错的窄通道**（analyzeCatalogDrift）：形状不可判定时它
 * 照样返回一个报告而不是抛——所以这里不需要 try，也不可能把诊断变成失败源。
 */
function warnCatalogDrift(profile: string): void {
    const report = analyzeCatalogDrift(profile);
    if (report.catalogDriftLeaves.length === 0) return;
    log.warn('目录漂移体检：目录内块里写出了目录没有的叶（查 catalog.ts 补叶，不是改档案）', {
        catalogDriftLeaves: report.catalogDriftLeaves.length,
        mechanismBlocksOutsideCatalog: report.mechanismBlocksOutsideCatalog,
        unrecognizedLeavesTotal: report.unrecognizedLeavesTotal,
        symbol: 'analyzeCatalogDrift(...).catalogDriftLeaves（src/modules/persona/redundancy.ts）',
    });
}

/**
 * 生成主链（旧 runGeneration 平移）：策展（schema，fail-soft 回退默认
 * 模板）→ personaGen 填充。返回最终档案；**空输出抛「API 返回为空」
 * ——那是档案段 finalize 的事**。
 */
export async function runGeneration(config: RunGenerationConfig): Promise<GenerationResult> {
    const charName = getCharacterName() || 'Char';
    const currentName = getUserDisplayName();

    const rawCharInfo = getCharacterInfoText();

    const wrappedCharInfo = wrapAsXiTaReference(rawCharInfo, `Entity Profile: ${charName}`);
    const wrappedWi = wrapAsXiTaReference(config.wiText || '', 'Global State Variables');
    const wrappedGreetings = wrapAsXiTaReference(config.greetingsText || '', 'Init Sequence');
    const wrappedInput = wrapInputForSafety(config.request || '');

    // 策展产出 schema（纯键），起手词只需围栏头；档案段起手词从目标结构
    // 首键派生——schema 由策展动态产出，不保证首块是基本信息，硬编码会
    // 逼模型续写出 schema 外的块。
    const profilePrefillFor = (structureText: string): string => {
        // 首键取不到（结构不可解析）时退到回退骨架的首键：骨架由目录推导，
        // 首块会随目录变，这里再写死块名就是把第二份真相源搬进起手词。
        const firstKey = parseYamlToBlocks(structureText || '').keys().next().value
            ?? parseYamlToBlocks(SKELETON_FALLBACK).keys().next().value;
        return PREFILL_FENCE + '\n' + firstKey + ':';
    };
    // 端点能力记忆门控：已标记不支持 prefill 的端点直接不发起手词（格式
    // 稳定性的代价换可用性；标记由去 prefill 重试成功自动落下，不自动翻回）。
    // 活值而非入口快照：学习发生在策展段的重试里，档案段必须接着不带起手词
    // ——入口快照会让同一轮再吃一次 400、用户再看到一条一样的提示。
    let noPrefill = config.route.noPrefill;
    const onLearnedNoPrefill = (): void => {
        noPrefill = true;
        config.onPrefillUnsupported();
    };
    const prefillFor = (prefill: string): string => (noPrefill ? '' : prefill);
    /**
     * 起手词与它的处置者捆成一捆交给 requestOnce（见 RequestOnceParams.prefill）：
     * 本轮不带起手词时整捆缺席，而不是「带一个空串的起手词」。
     */
    const prefillBundleFor = (prefill: string): RequestOnceParams['prefill'] => {
        const content = prefillFor(prefill);
        return content ? { content, onUnsupported: onLearnedNoPrefill } : undefined;
    };

    const finalize = (rawText: string, prefillContent: string): string => {
        // 空白正文也算空（isBlankResponseContent 单点判据）：上游静默拦截
        // 常回纯空白，静默成功会让用户只看到空结果框——Fail Fast 抛错。
        if (isBlankResponseContent(rawText)) throw new Error('API 返回为空 (Empty Response)');
        return stripYamlFence(rawText, prefillContent);
    };

    // AI 调用 1：策展 Schema。空输出或剥围栏后不可解析 → 回退默认模板，链路不中断。
    // 任务上下文供给（引擎占位符/注入源消费面；策展段 curatedSchema 为空）。
    // 预设影响不走这里——统一走传输层破限注入（apis/preset-inject，每轮都带）。
    const baseSources: PersonaAssemblySources = {
        wiText: wrappedWi,
        charInfo: wrappedCharInfo,
        greetings: wrappedGreetings,
        userRequest: wrappedInput,
        curatedSchema: '',
        userName: currentName,
        charName,
    };
    // 策展回退标记（结果旗标，不中断链路）：curator 段空/不可解析时置位，
    // 随结果带给 store → UI 简报行（fail-soft 的「软」对用户不能是隐形的）。
    let schemaFallback = false;
    const curateSchema = async (): Promise<string> => {
        const assembled = assemblePersonaMessages('persona_curator', baseSources);
        const raw = await requestOnce({
            config,
            messages: assembled.messages,
            trace: assembled.trace,
            prefill: prefillBundleFor(PREFILL_SCHEMA),
            label: 'curator',
            onPrefillRetry: config.onPrefillRetry,
            signal: config.signal,
        });
        const curated = raw ? stripYamlFence(raw, prefillFor(PREFILL_SCHEMA)) : '';
        if (!isSchemaSkeleton(curated)) {
            log.warn('策展输出为空或不可解析，回退默认模板', { curated });
            schemaFallback = true;
            return SKELETON_FALLBACK;
        }
        return curated;
    };

    config.onProgress?.('策展模板中…');
    const schemaForGen = await curateSchema();
    config.onProgress?.('生成中…');

    const wrappedTags = wrapAsXiTaReference(schemaForGen, 'Schema Definition');
    const genSources: PersonaAssemblySources = { ...baseSources, curatedSchema: wrappedTags };
    const assembled = assemblePersonaMessages('persona_gen', genSources);

    // AI 调用 2：按 Schema 填充档案。起手词从策展 schema 首键派生
    // （curateSchema fail-soft 回退默认模板，恒非空）。
    const profilePrefill = prefillFor(profilePrefillFor(schemaForGen));
    const raw = await requestOnce({
        config,
        messages: assembled.messages,
        trace: assembled.trace,
        prefill: prefillBundleFor(profilePrefillFor(schemaForGen)),
        label: 'personaGen',
        onPrefillRetry: config.onPrefillRetry,
        signal: config.signal,
    });

    const profile = finalize(raw, profilePrefill);
    // 目录漂移体检挂档案段收尾（唯一出口，一次生成恰一条）：漂移与「这一轮
    // 生成得好不好」正交，落在这里保证任何一条成功出档的路（含策展回退）都
    // 过体检——降级出的档案照样会被人存下来用，漂移照样存在。
    warnCatalogDrift(profile);
    return { profile, schemaFallback };
}

/**
 * persona 任务的观测 dump（__TT_TOOLKIT__.prompts.dump(task) 分派口）：宿主真实
 * 上下文（角色卡/开场白/世界书）＋空任务态——用户请求与策展 schema
 * 是运行时输入，dump 无从得知，占位符以空串呈现模板形状。与 choice 的
 * dump 同口径（消息段＝破限前缀＋组装序列，前缀经 apis/preset-inject 的
 * composeOutbound 同一实现；prefill 是每段请求的局部追加，不属组装产物，
 * 实发全文以运行日志为准）。
 */
export async function dumpPersonaTask(task: PersonaTaskKey): Promise<string> {
    const charName = getCharacterName() || '角色';
    const sources: PersonaAssemblySources = {
        wiText: wrapAsXiTaReference(
            await collectWorldInfoContext(),
            'Global State Variables',
        ),
        charInfo: wrapAsXiTaReference(getCharacterInfoText(), `Entity Profile: ${charName}`),
        greetings: '',
        userRequest: '',
        curatedSchema: '',
        userName: getUserDisplayName(),
        charName,
    };
    const assembled = assemblePersonaMessages(task, sources);
    return renderDump({ messages: assembled.messages, trace: assembled.trace }, undefined, resolveJailbreakMessages());
}
