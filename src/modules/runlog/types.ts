/**
 * 运行日志记录契约（choice/persona 共用的生成可观测性面）。
 *
 * 会话内存口径：不落盘、不进 extension_settings（跨重启留痕由 commit
 * 内的 ttlog 摘要转发承担，正文只活在内存 ring 里）。
 */

import type { TaskId } from '@/tasks';

/**
 * 生成任务归属（观测点在共享传输层，按任务区分摘要与 enrich 权）。
 * 任务清单唯一真相源＝src/tasks.ts（叶子位防环），本枚举同源派生。
 */
export type RunTask = TaskId;

export interface RunRecord {
    /** 自增，会话内唯一 */
    id: number;
    /** ISO 时间戳 */
    at: string;
    task: RunTask;
    /** 端点可读形态：手动配置＝baseUrl 归一后；跟随＝镜像目标（custom 地址/反代/源名）；密钥绝不进记录 */
    endpointUrl: string;
    model: string;
    /** OutputContract 字面量——本模块不 import apis（防环），仅存字符串 */
    contract: string;
    stream: boolean;
    durationMs: number;
    /** 该次生成最终是否产出可用结果（传输失败与任务层失败同字段同值域） */
    ok: boolean;
    /** messages 按「[role]\ncontent」空行分段序列化；超长截断加尾标 */
    requestText: string;
    /** 超长截断加尾标；未发请求为空串 */
    responseText: string;
    /**
     * 思维链通道全文（传输层记录；端点不下发思维链则为空串——不设 undefined
     * 以免「没记」与「记了但空」两态并存）。正文空而它非空＝上游「答案写进
     * 思维链」形态（deepseek-ai/DeepSeek-V3 #1673）。超长截断加尾标。
     */
    reasoningText?: string;
    /** 末帧 finish_reason（端点不下发则缺席；截断记录恒 'length'） */
    finishReason?: string | null;
    /**
     * 本条结果怎么来的（任务层 enrich）：reasoning＝正文空、从思维链回收出
     * 选项；resend＝上一条正文空（已 markFailed）、本条是同配置补发。缺席＝
     * 一次成功。
     */
    recovery?: 'reasoning' | 'resend';
    /** choice 任务 enrich */
    parsePath?: string;
    /** choice 任务 enrich */
    optionCount?: number;
    /** choice 任务 enrich：partial 路径的残缺丢弃数（排障展示用；非 UI 行为判据） */
    dropped?: number;
    /** choice 任务 enrich：成稿选项标题清单——生成质量的肉眼回归观测面。
     *  只进内存记录与日志页，不进 ttlog 摘要（摘要约定只含元数据）。 */
    optionTitles?: string[];
    /** 失败摘要（safeText，300 字内） */
    error?: string;
}
