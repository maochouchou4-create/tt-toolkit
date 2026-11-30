/**
 * 档案文本的目录对照体检（纯函数层：无 IO、不读宿主、不碰存储）。
 *
 * 一件事：把一段「自称是档案」的文本对着锚点目录求差集，报出「目录里存在的
 * 块下，模型写出了目录没有的叶」这一类漂移。它**不做写法判定**：叶值写得好不
 * 好、有没有语义重复，都不是本层的职责——写法约束走生成契约（persona_gen 的
 * 提示词正文），语义毛病由模型产出自身承担，本模块不兜、也不假装兜。
 *
 * **永不抛**：它是挂在生成链收尾的体检告警，诊断不参与成败——让一个「这不是
 * 一份档案」的输入把告警变成错误，等于让体检在最需要说话的时候闭嘴。窄出口
 * （三个计数）见 analyzeCatalogDrift。
 *
 * 导入纪律：目录从叶子文件取（`@/modules/persona/catalog`），解析层从同目录
 * 的叶子文件取（`./yaml`）。都不经任何 barrel 取——barrel 会 re-export 冒烟
 * 与生成链，经它取会把整条链拉进消费方的初始化链并形成环状导入。
 */
import { catalogKeySet, type CatalogBlock } from '@/modules/persona/catalog';
import { scanProfileLeaves, type ProfileScan } from './yaml';

/**
 * 叶键是否在目录里：精确命中，或落在某个模板叶块的「块名·」前缀哨兵下
 * （哨兵契约见 catalog.ts 的 catalogKeySet）。
 */
function isRecognizedLeafKey(keys: ReadonlySet<string>, openEndedPrefixes: ReadonlyArray<string>, key: string): boolean {
    if (keys.has(key)) return true;
    return openEndedPrefixes.some(prefix => key.startsWith(prefix));
}

/**
 * 目录漂移体检的窄出口（一段档案文本 → 三个计数）。
 *
 * **永不抛**：它是挂在生成链收尾的体检告警，诊断不参与成败。窄在这里指只算
 * 漂移相关的账（目录对照），其他写法面一概不算。
 */
export interface CatalogDriftReport {
    /** 要查的那一类：目录里存在的块下，模型写出了目录没有的叶。 */
    catalogDriftLeaves: ReadonlyArray<string>;
    /** 整块在目录外的块数（机制挂载块——正常形态，只作上下文）。 */
    mechanismBlocksOutsideCatalog: number;
    /** 未识别叶与无主行合计（含机制挂载块的叶，同样只作上下文）。 */
    unrecognizedLeavesTotal: number;
}

/** 目录对照的内部产物（窄出口的计数直接由它派生，不复制逻辑）。 */
interface CatalogDriftScan {
    unrecognizedBlocks: ReadonlyArray<string>;
    unrecognizedLeaves: ReadonlyArray<string>;
    catalogDriftLeaves: ReadonlyArray<string>;
    orphanLineCount: number;
}

/**
 * 目录对照扫描（私有；不抛错）。
 *
 * 「要查的那一类」＝未识别叶里、其所在块在目录内的那些：机制挂载块整块在目录外是
 * 正常形态（`unrecognizedBlocks` 那条注释写明「永远不必补叶」），把它算进来等于
 * 每份挂机制块的正常档案都喊一次漂移。
 */
function scanCatalogDrift(scan: ProfileScan, knownKeysCatalog?: ReadonlyArray<CatalogBlock>): CatalogDriftScan {
    const keys = catalogKeySet(knownKeysCatalog);
    const openEndedPrefixes = [...keys].filter(key => key.endsWith('·'));
    const unrecognizedBlocks = scan.blockKeys.filter(block => !keys.has(block));
    const unrecognizedLeaves = scan.leafKeys.filter(key => !isRecognizedLeafKey(keys, openEndedPrefixes, key));
    const inCatalogBlocks = new Set(scan.blockKeys.filter(block => keys.has(block)));
    return {
        unrecognizedBlocks,
        unrecognizedLeaves,
        catalogDriftLeaves: unrecognizedLeaves.filter(key => inCatalogBlocks.has(key.slice(0, key.indexOf('·')))),
        orphanLineCount: scan.orphanLines.length,
    };
}

/** 目录漂移体检（窄入口，永不抛）。 */
export function analyzeCatalogDrift(yamlText: string, knownKeysCatalog?: ReadonlyArray<CatalogBlock>): CatalogDriftReport {
    const drift = scanCatalogDrift(scanProfileLeaves(yamlText), knownKeysCatalog);
    return {
        catalogDriftLeaves: drift.catalogDriftLeaves,
        mechanismBlocksOutsideCatalog: drift.unrecognizedBlocks.length,
        unrecognizedLeavesTotal: drift.unrecognizedLeaves.length + drift.orphanLineCount,
    };
}
