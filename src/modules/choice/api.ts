/**
 * choice 模块全局域（extension_settings.ttToolkit.choice）。
 *
 * 端点身份（url/key）住在统一服务商表（modules/apis），模型选择权在
 * 任务档案（apis/task-profiles，API 页任务模型卡按任务行配置）。
 * 流式/输出契约按任务固化（apis/task-defaults TASK_PARAMS），本域只承载
 * 生成参数（域即参数本身，不再有 gen 包装层）。
 *
 * response_format 支持度实测结论（三家端点，json_object 恒定的依据存档）：
 *   - json_schema：ds 官方端点不支持（400），GG（流式）与 CC 支持；
 *   - json_object：三家全部支持；
 *   - GG（gcli 假流式端点）非流式请求挂死——stream=true 是硬需求。
 */
import { getGlobal, setGlobal } from '@/storage';

/**
 * choice 域键（extension_settings.ttToolkit 下；字面量单一事实源）。
 */
export const GLOBAL_CHOICE_KEY = 'choice';

/** 生成行为参数（＝choice 全局域值本身）。 */
export interface ChoiceGenParams {
    /** 每次生成的选项数量 */
    count: number;
    /** 选项正文字数下/上限 */
    minChars: number;
    maxChars: number;
    /** 点击行为：fill 填入 / append 追加 / send 直接发送 */
    clickBehavior: 'fill' | 'append' | 'send';
    /** MESSAGE_RECEIVED 自动生成总开关。 */
    autoGenerate: boolean;
}

/** 全局域键登记：键常量与域类型同处归属模块（登记面说明见 storage/service.ts）。 */
declare module '@/storage/service' {
    interface GlobalDomain {
        /** choice 域（生成参数；本文件 GLOBAL_CHOICE_KEY） */
        choice?: ChoiceGenParams;
    }
}

export const DEFAULT_GEN_PARAMS: ChoiceGenParams = {
    count: 4,
    minChars: 30,
    maxChars: 120,
    clickBehavior: 'fill',
    /** MESSAGE_RECEIVED 自动生成总开关。 */
    autoGenerate: true,
};

/**
 * 生成参数值域（单一事实源）：normalize 钳制与设置页控件的 min/max 消费
 * 同一份——两处各写一套字面量就是口径分裂的种子（UI 收了、落档没收，
 * 手改存档的越界值直接穿进 {{count}} 占位符）。
 */
export const GEN_PARAM_LIMITS = {
    count: { min: 1, max: 10 },
    minChars: { min: 0, max: 200 },
    maxChars: { min: 10, max: 500 },
} as const;

/** 数值钳制（值域单源消费点）：非数/NaN 回落默认值，其余取整后钳进值域。 */
function clampParam(value: unknown, limits: { readonly min: number; readonly max: number }, fallback: number): number {
    const num = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.max(limits.min, Math.min(limits.max, Math.round(num)));
}

/**
 * 生成参数逐字段显式重建（未知键丢弃）：字段清单即 ChoiceGenParams 的单一
 * 事实源——旧档残留的退役旋钮键随任一读写通道首读即净，
 * 不做迁移机器。数值键在此钳值域（手改存档的越界/非数值不落盘穿透）；
 * clickBehavior 收枚举。
 */
function normalizeGenParams(raw: Partial<ChoiceGenParams>): ChoiceGenParams {
    const merged = { ...DEFAULT_GEN_PARAMS, ...raw };
    return {
        count: clampParam(merged.count, GEN_PARAM_LIMITS.count, DEFAULT_GEN_PARAMS.count),
        minChars: clampParam(merged.minChars, GEN_PARAM_LIMITS.minChars, DEFAULT_GEN_PARAMS.minChars),
        maxChars: clampParam(merged.maxChars, GEN_PARAM_LIMITS.maxChars, DEFAULT_GEN_PARAMS.maxChars),
        clickBehavior: merged.clickBehavior === 'append' || merged.clickBehavior === 'send' ? merged.clickBehavior : 'fill',
        // 只有显式 false 才关：旧档无此键、坏值都回落「开」（缺省即自动生成）
        autoGenerate: merged.autoGenerate !== false,
    };
}

function readGen(): ChoiceGenParams {
    // 读回的是存档原值：类型是 ChoiceGenParams，字段可缺可坏——缺省合并与
    // 逐字段重建在这里做（normalize 面吃不可信形状，收紧只在 API 面）。
    const raw: Partial<ChoiceGenParams> | undefined = getGlobal(GLOBAL_CHOICE_KEY);
    return normalizeGenParams(raw ?? {});
}

function writeGen(mutate: (params: ChoiceGenParams) => void): void {
    const params = readGen();
    mutate(params);
    // 写侧同样过字段重建（双复核 P3）：导入/备份等 mutate 路径写入的参数
    // 不经 readGen 的合并防线——落盘前统一归一化，坏值与未知键不会经
    // 写通道持久化
    setGlobal(GLOBAL_CHOICE_KEY, normalizeGenParams(params));
}

export const choiceStorage = {
    readGen,
    /** 读-改-写单通道（写前必经 readGen 规范化） */
    writeGen,
    updateGenParams(patch: Partial<ChoiceGenParams>): void {
        writeGen(params => {
            Object.assign(params, patch);
        });
    },
};
