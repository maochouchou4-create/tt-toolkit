/**
 * 人设档案目录（数据层）：固定骨架与叶定义的唯一真相源——六块十叶，每叶
 * 「装什么、同类事实别处已写的归哪」。骨架 YAML、定义段、示例指针与叶数都
 * 从它渲染；提示词正文与生成链不另抄一份（同一个事实写在两处，改一处忘另一
 * 处就是这两份悄悄漂移）。
 *
 * 本文件只做数据与纯渲染：不 import 业务模块，也避免反向 import persona
 * 域其他模块——那条边才是成环入口。消费方一律从本叶子文件导入：persona
 * barrel 会 re-export 冒烟与生成链，经它取会把整条链拉进消费方的初始化链
 * 并形成环状导入（catalog 自身零 import 只证明它自己不成环，不证明这条
 * 取法不成环）。
 */

/** 目录里的叶：键名 ＋ 定义（装什么；同类事实别处已写的，归哪一叶）。 */
export interface CatalogLeaf {
    name: string;
    definition: string;
}

export interface CatalogBlock {
    name: string;
    /** 行为心理类：生成端「至少一条写亲近或被照顾时的具体样子」按这类块传导。 */
    behavior?: true;
    /** 块内的叶。 */
    leaves: ReadonlyArray<CatalogLeaf>;
}

/** 定义段的开闭标签：成文处（default-texts.ts）与断言处（冒烟）共用一份字面量，两边各写一份就会漂成对不上的段切分。 */
export const CATALOG_DEFINITIONS_OPEN_TAG = '<catalog_definitions>';
export const CATALOG_DEFINITIONS_CLOSE_TAG = '</catalog_definitions>';

/**
 * 目录数据（锚点目录）：目录定义「一张自设卡该有哪些锚」，不定义传记字段——
 * 每叶的存在理由都是「模型推不出来、又每轮用得上」。骨架恒为全部块、全部叶
 * （用户拍板的六块十叶，恋爱与 NSFW 恒在）。
 *
 * 定义的写法＝正向：先写装什么，再用一句「归」句说同类事实该去哪；否定清单
 * 不进定义（同一判据在定义、要求与反例各写一遍，改一处就会各说各话）。
 * 定义压成单行渲染，数据作者填多行也会被并成一行。
 */
export const PERSONA_BLOCK_CATALOG: ReadonlyArray<CatalogBlock> = [
    {
        name: '基本信息',
        leaves: [
            { name: '身份定位', definition: '一句话身份——他是谁、在哪个世界、站在什么位置（如「十二岁储君，母后被囚后由他代理朝政」）。家谱、组织架构与世界规则归世界书。' },
        ],
    },
    {
        name: '外貌',
        leaves: [
            { name: '整体印象', definition: '2～4 个能被认出来的强特征（身高体态、气场、最打眼的记号），写「在场面里怎么被看见」。第一眼强特征归这里，一认就中的独有记号归「辨识标记」，两叶各写一件事。' },
            { name: '辨识标记', definition: '一认就中的独有记号——疤、瞳色、异肢、气味、嗓音，写他身上恒在的。剧情里的临时伤妆归正文。' },
        ],
    },
    {
        name: '性格',
        behavior: true,
        leaves: [
            { name: '核心矛盾', definition: '2～4 条互相拉扯的行为向标签——每条自带「对什么硬/吃什么/护什么」，条与条方向不同，张力即立体；全卡最重的一行。' },
        ],
    },
    {
        name: '目标动机',
        leaves: [
            { name: '外部义务', definition: '压在他身上的外部要求——职责、契约、他人期待。对方自己的打算归世界书。' },
            { name: '深层需要', definition: '他自己内心真正想要的——与外部义务相反时张力最好。写长期要的东西；阶段性任务归剧情。' },
        ],
    },
    {
        name: '恋爱',
        behavior: true,
        leaves: [
            { name: '心动反应', definition: '动心时怎么看得出来——行为、语言、生理反应的方向，写他这一类人的反应方式。对某个具体角色的好感归剧情。' },
            { name: '亲密形态', definition: '关系确立后他什么样——黏人度、吃醋方式、亲密时的边界。情史归世界书。' },
        ],
    },
    {
        name: 'NSFW',
        behavior: true,
        leaves: [
            { name: '身体反应', definition: '敏感点、生理反应方向，写稳定的身体特征。一次性场面归正文。' },
            { name: '边界与偏好', definition: '硬界限＋喜好方向，写他个人的。身体特征归「身体反应」。' },
        ],
    },
];

/** 目录叶数：提示词里的「N 个叶每叶填值」从这里出，不手写。 */
export function leafCount(): number {
    return PERSONA_BLOCK_CATALOG.reduce((n, block) => n + block.leaves.length, 0);
}

/** 定义的成文：压成单行——一个换行会把一叶一行拆成多行。 */
function definitionTextOf(leaf: { definition: string }): string {
    return leaf.definition.replace(/\s*[\r\n]+\s*/g, ' ').trim();
}

/** 定义段段头：说清这一段是什么、怎么用。不写「下方／以上」这类位置指代——段挪个位置它就成假话。 */
const CATALOG_DEFINITIONS_HEADER = '[每个叶装什么：一叶一行。拿不准进哪个叶，看该叶定义末尾的「归」句。]';

/** 定义段全文（段头一行＋一叶一行「块·叶：定义」）：成文进填值提示词的 catalog_definitions 段。 */
export function renderCatalogDefinitions(): string {
    const rows = PERSONA_BLOCK_CATALOG.flatMap(block =>
        block.leaves.map(leaf => `${block.name}·${leaf.name}：${definitionTextOf(leaf)}`));
    return [CATALOG_DEFINITIONS_HEADER, ...rows].join('\n');
}

/** 骨架全文：全部块、全部叶、叶行两格缩进、键冒号收尾无值。纯静态骨架，不含任何宏占位符。 */
export function renderSkeletonYaml(): string {
    return PERSONA_BLOCK_CATALOG
        .map(block => [
            `${block.name}:`,
            ...block.leaves.map(leaf => `  ${leaf.name}:`),
        ].join('\n'))
        .join('\n');
}
