/**
 * PersonaWeaver fork 生成链：首次生成单段（persona_gen 一次调用填固定骨架）。
 * 提示词模板与模块
 * 管线在统一提示词引擎（src/prompts——按任务键取配置，assemble＋占位
 * 符填充＋trace/dump 一致可观测），本文件只承载任务上下文收集与调用链。
 *
 * MODIFICATIONS（相对上游 fork）：
 * - Anthropic 原生分支整体退役（只保留 OpenAI 兼容形态）。
 * - 主 API（宿主生成路由）与独立 API（直连 Bearer fetch）
 *   两条通道合一，走统一端点表＋共享请求客户端。
 * - 字符串拼接组装退役——消息组装走引擎管线（persona 任务
 *   键的模块与模板在代码默认模板内置）。
 * - DOM 读值链（getIndepTimeoutSec/getIndepStreamEnabled）退役：调用面只剩
 *   任务路由（GenerationApiConfig）。
 * - setGenProgress 直写 jQuery 按钮退役：onProgress 回调由 store 接管。
 * - toastr.info(prefill 重试) 退役：onPrefillRetry 回调归调用方 toast。
 * - collectContextData 的 DOM 勾选读取与「UI 勾选 → 存储域已存选择 →
 *   enabled 兜底」三级取条目整体退役：世界书改全量注入（绑定书全集条目
 *   拼接，无视任何条目规则），勾选/钉选域已随域形状删除。
 * - yieldToBrowser(requestAnimationFrame) 退役：Vue 渲染不靠逐书让帧。
 * - 两段链与整份审稿修订轮整体退役；补偿件（回退骨架、漂移体检）随单段化退役。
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
    stripYamlFence,
    wrapAsXiTaReference,
    wrapInputForSafety,
} from './generation-wrap';
import { PERSONA_BLOCK_CATALOG } from '@/modules/persona/catalog';

// 调用面与围栏面的公开面经此转出：消费方（store、排障注册处与冒烟）认的
// 是「生成链」这一个模块名，拆开后外部 import 面不变。
export { PersonaRunCancelled, type GenerationApiConfig, stripYamlFence };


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
 * persona 侧的任务键（收窄掉 choice）：本模块只组装/导出 persona 单段，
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
    /** 段边界进度文案（「生成中…」；store 接管按钮态）。 */
    onProgress?: (label: string) => void;
    /** 外部取消信号（「停止」按钮）。 */
    signal?: AbortSignal;
}

/** 生成链的结果：最终档案。 */
export interface GenerationResult {
    profile: string;
}

/**
 * 生成主链（旧 runGeneration 平移）：单段一次调用填固定骨架。返回最终档案；
 * **空输出抛「API 返回为空」——那是档案段 finalize 的事**。
 */
export async function runGeneration(config: RunGenerationConfig): Promise<GenerationResult> {
    const charName = getCharacterName() || 'Char';
    const currentName = getUserDisplayName();

    const rawCharInfo = getCharacterInfoText();

    const wrappedCharInfo = wrapAsXiTaReference(rawCharInfo, `Entity Profile: ${charName}`);
    const wrappedWi = wrapAsXiTaReference(config.wiText || '', 'Global State Variables');
    const wrappedGreetings = wrapAsXiTaReference(config.greetingsText || '', 'Init Sequence');
    const wrappedInput = wrapInputForSafety(config.request || '');

    // 起手词＝围栏头＋目录首块键（固定骨架，首块随目录走；写死块名就是
    // 把第二份真相源搬进起手词）。
    const profilePrefill = PREFILL_FENCE + '\n' + PERSONA_BLOCK_CATALOG[0].name + ':';
    // 端点能力记忆门控：已标记不支持 prefill 的端点直接不发起手词（格式
    // 稳定性的代价换可用性；标记由去 prefill 重试成功自动落下，不自动翻回）。
    // 活值而非入口快照：学习发生在本轮的去 prefill 重试里，此后必须接着不带起手词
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

    // 任务上下文供给（引擎占位符/注入源消费面）。
    // 预设影响不走这里——统一走传输层破限注入（apis/preset-inject，每轮都带）。
    const baseSources: PersonaAssemblySources = {
        wiText: wrappedWi,
        charInfo: wrappedCharInfo,
        greetings: wrappedGreetings,
        userRequest: wrappedInput,
        skeleton: '',
        userName: currentName,
        charName,
    };
    config.onProgress?.('生成中…');

    const genSources: PersonaAssemblySources = {
        ...baseSources,
        skeleton: wrapAsXiTaReference(DEFAULT_TEMPLATES.user, 'Schema Definition'),
    };
    const assembled = assemblePersonaMessages('persona_gen', genSources);

    // 单次调用：按固定骨架填档案。起手词＝围栏头＋目录首块键。
    const raw = await requestOnce({
        config,
        messages: assembled.messages,
        trace: assembled.trace,
        prefill: prefillBundleFor(profilePrefill),
        label: 'personaGen',
        onPrefillRetry: config.onPrefillRetry,
        signal: config.signal,
    });

    const profile = finalize(raw, profilePrefill);
    return { profile };
}

/**
 * persona 任务的观测 dump（__TT_TOOLKIT__.prompts.dump(task) 分派口）：宿主真实
 * 上下文（角色卡/开场白/世界书）＋空任务态——用户请求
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
        skeleton: '',
        userName: getUserDisplayName(),
        charName,
    };
    const assembled = assemblePersonaMessages(task, sources);
    return renderDump({ messages: assembled.messages, trace: assembled.trace }, undefined, resolveJailbreakMessages());
}
