/**
 * PersonaWeaver fork 默认模版（纯数据，只读真源）。
 *
 * MODIFICATIONS（相对上游 fork）：生成提示词正文（personaGen）已迁入统一
 * 提示词引擎默认模板（src/prompts/defaults.ts 的 PERSONA_GEN_PROMPT）；
 * 本文件只保留人设 YAML 骨架——固定骨架单源＝目录（catalog.ts）渲染，
 * 骨架与定义段、示例指针、叶数是同一份数据。模版为纯静态骨架——不含
 * 任何宏占位符。
 */
import { renderSkeletonYaml } from '@/modules/persona/catalog';

export const DEFAULT_TEMPLATES = {
    // 默认 User 模版（主模版）：目录全部块、全部叶。不设姓名字段
    // （User＝使用者本人，指令层已锚定）；刻意不设「现状」类动态字段：
    // 随剧情流动的状态由世界书与对话承担，写进静态人设既重复又会过时。
    // 骨架的块与叶键名由冒烟逐块同字面量比对锁定（smoke.ts），改目录
    // 而不改期望值即翻红。
    user: renderSkeletonYaml(),
} as const;
