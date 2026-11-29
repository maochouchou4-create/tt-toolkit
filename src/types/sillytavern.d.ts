/**
 * TT 宿主模块的类型声明（@sillytavern/* 说明符）。
 *
 * 为什么不用 tsconfig paths 指向 TauriTavern checkout：宿主 .js 的
 * JSDoc 类型不完备（自身 checkJs 即有数百错），paths 方案会把宿主整棵
 * import 链拉进 typecheck 程序、被其类型错误传染；本仓在 host 适配层
 * 已核实真实签名（见各 host 文件头），此处按核实结论做最小声明——
 * 类型面即「适配层实际消费面」，宿主升级时 host 层核实记录同步改这里。
 *
 * 声明漂移防线：每条导出声明带 hostAnchor 锚点注释（宿主源码文件 + 声明
 * 全文片段，多行签名压成一行），scripts/check-host-anchors.mjs 在宿主
 * checkout 对应文件里查找片段，找不到（删/改名/改签名/改默认值）即 exit 1。
 * 不记行号——行号锁把「文件动了」当「API 动了」，宿主每次升级都红一片。
 *
 * 宿主版本戳：@hostVerified 记最近一次核对的宿主版本（下方），与宿主
 * package.json 的 version 不等即红一次——升级后按新源码重核声明面再改戳。
 *
 * 核实基线：D:\code\repos\TauriTavern\src（本机 checkout）。
 *
 * @hostVerified 2.5.0
 */

declare module '@sillytavern/script' {
    /**
     * @hostAnchor script.js export let chat_metadata = {};
     */
    export let chat_metadata: Record<string, unknown>;
    /**
     * @hostAnchor script.js export let characters = [];
     */
    export let characters: unknown[];
    /**
     * 当前角色索引的字符串形态（未选角色为 undefined；索引口径见
     * host/settings.ts 头注）。
     * @hostAnchor script.js this_chid = String(value);
     */
    export let this_chid: string;
    /**
     * @hostAnchor script.js export function saveSettingsDebounced(loopCounter = 0) {
     */
    export function saveSettingsDebounced(loopCounter?: number): void;
    /**
     * 发送 #send_textarea 当前内容（宿主完整发送语义：slash 解析/
     * continue-on-send；async 无参）。
     * @hostAnchor script.js export async function sendTextareaMessage() {
     */
    export function sendTextareaMessage(): Promise<void>;
    /**
     * 宏替换（{{user}}/{{char}} 等；options 形态见宿主 source）。
     * @hostAnchor script.js export function substituteParams(content, options = {}) {
     */
    export function substituteParams(content: string, options?: Record<string, unknown>): string;
    /**
     * 宿主请求头（CSRF token；生成端点调用必需）。
     * @hostAnchor script.js export function getRequestHeaders({ omitContentType = false } = {}) {
     */
    export function getRequestHeaders(options?: { omitContentType?: boolean }): Record<string, string>;
    /**
     * 宿主通用注入槽位表（可变单例；本仓只读扫描，不写）。
     * @hostAnchor script.js export let extension_prompts = {};
     */
    export let extension_prompts: Record<string, unknown>;
    /**
     * 新建用户头像时复制的宿主默认头像文件路径（host/personas.ts
     * 上传通道的 blob 来源）。
     * @hostAnchor script.js export const default_user_avatar = 'img/user-default.png';
     */
    export const default_user_avatar: string;
}

declare module '@sillytavern/scripts/extensions' {
    /**
     * @hostAnchor scripts/extensions.js export const extension_settings = {
     */
    export const extension_settings: Record<string, unknown>;
}

declare module '@sillytavern/scripts/events' {
    /**
     * 事件类型枚举（此处只声明本仓消费面，全表见宿主源码）。
     * @hostAnchor scripts/events.js export const event_types = {
     */
    export const event_types: {
        APP_READY: string;
        APP_INITIALIZED: string;
        CHAT_CHANGED: string;
        MESSAGE_UPDATED: string;
        /** emit 形态 (messageId: number, type: string)，核实记录见 host/events.ts 头注释 */
        MESSAGE_RECEIVED: string;
        CHARACTER_MESSAGE_RENDERED: string;
        SETTINGS_LOADED: string;
        /** emit 形态 (avatarId: string)，personas.js:866 同款 */
        PERSONA_CREATED: string;
        /** emit 形态 (avatarId: string)，personas.js:871 同款（host/personas.ts 写回后触发） */
        PERSONA_UPDATED: string;
        [key: string]: string;
    };
    /**
     * EventEmitter 真实 API 面（lib/eventemitter.js）：没有 off，摘除
     * 监听的方法名是 removeListener（eventemitter.js:114）。
     * @hostAnchor scripts/events.js export const eventSource = new EventEmitter([event_types.APP_READY, event_types.APP_INITIALIZED, event_types.SETTINGS_LOADED]);
     */
    export const eventSource: {
        on(type: string, handler: (...args: unknown[]) => void): void;
        once(type: string, handler: (...args: unknown[]) => void): void;
        makeLast(type: string, handler: (...args: unknown[]) => void): void;
        makeFirst(type: string, handler: (...args: unknown[]) => void): void;
        removeListener(type: string, handler: (...args: unknown[]) => void): void;
        emit(type: string, ...args: unknown[]): Promise<void>;
        emitAndWait(type: string, ...args: unknown[]): void;
    };
}

declare module '@sillytavern/scripts/slash-commands/SlashCommandParser' {
    /**
     * addCommandObject 对重名命令静默覆盖（addCommandObjectUnsafe
     * 直接写表不抛错）——注册前必须 pre-check，host/slash.ts 的
     * registerSlashCommand 已内建。
     * @hostAnchor scripts/slash-commands/SlashCommandParser.js export class SlashCommandParser {
     * @hostAnchor scripts/slash-commands/SlashCommandParser.js static commands = {};
     * @hostAnchor scripts/slash-commands/SlashCommandParser.js static addCommandObject(command) {
     */
    export class SlashCommandParser {
        static commands: Record<string, unknown>;
        static addCommandObject(command: unknown): void;
    }
}

declare module '@sillytavern/scripts/slash-commands/SlashCommand' {
    /**
     * @hostAnchor scripts/slash-commands/SlashCommand.js export class SlashCommand {
     * @hostAnchor scripts/slash-commands/SlashCommand.js static fromProps(props) {
     */
    export class SlashCommand {
        static fromProps(props: Record<string, unknown>): unknown;
    }
}

declare module '@sillytavern/scripts/st-context' {
    /**
     * 宿主 openai 预设管理器（`getPresetManager('openai')` 返回的 class 实例；
     * 方法体内部走 `this`，调用方必须保留接收者——解引用后裸调会丢 this 抛错）。
     * @hostAnchor scripts/preset-manager.js export function getPresetManager(apiId = '') {
     * @hostAnchor scripts/preset-manager.js getPresetList(api) {
     * @hostAnchor scripts/preset-manager.js getCompletionPresetByName(name) {
     */
    export interface TauriTavernPresetManager {
        getPresetList(api?: string): unknown;
        getCompletionPresetByName(name: string): unknown;
    }
    /**
     * getContext() 返回宿主上下文（此处只声明本仓消费的字段子集，
     * 全量字段见宿主源码）。
     * @hostAnchor scripts/st-context.js export function getContext() {
     */
    export function getContext(): {
        /** 当前聊天全量消息数组（绝对索引即楼层号） */
        chat: unknown[];
        /** @hostAnchor scripts/st-context.js chatId: selected_group */
        chatId: string | null;
        /** @hostAnchor scripts/st-context.js groupId: selected_group, */
        groupId: unknown;
        /**
         * this_chid 的转发（string 形态；未选角色为 null）。
         * @hostAnchor scripts/st-context.js characterId: this_chid,
         */
        characterId: string | null;
        /** @hostAnchor scripts/st-context.js ARGUMENT_TYPE, executeSlashCommandsWithOptions, */
        executeSlashCommandsWithOptions?: (command: string) => Promise<unknown>;
        /**
         * 当前聊天消息变更后的立即保存通道（内部＝saveChatConditional：
         * script.js:11198 selected_group 分流，群聊安全）。
         * @hostAnchor scripts/st-context.js saveChat: saveChatConditional,
         */
        saveChat?: () => Promise<unknown>;
        /**
         * power_user 的转发：movingUIState 持久化各浮层拖动位置
         * （dragElement 写入），壳挂载时自恢复读取。
         * @hostAnchor scripts/st-context.js powerUserSettings: power_user,
         */
        powerUserSettings?: {
            movingUI: boolean;
            movingUIState: Record<string, Record<string, unknown>>;
        };
        /**
         * oai_settings 的转发（当前激活 openai 预设名＝
         * preset_settings_openai；persona 预设解析读取）。
         * @hostAnchor scripts/st-context.js chatCompletionSettings: oai_settings,
         */
        chatCompletionSettings?: Record<string, unknown>;
        /**
         * main_api 转发（'openai'＝聊天补全系主接口；跟随判挡消费）。
         * @hostAnchor scripts/st-context.js mainApi: main_api,
         */
        mainApi?: string;
        /**
         * 当前源→模型名单一出口转发（openai.js getChatCompletionModel
         * 按 chat_completion_source 分派各 *_model 字段；未选返回 null）。
         * @hostAnchor scripts/st-context.js getPresetManager, getChatCompletionModel,
         */
        getChatCompletionModel?: () => string | null;
        /**
         * 全量世界书名快照（persona 书目分区）。
         * @hostAnchor scripts/st-context.js getWorldInfoNames: () => Array.isArray(world_names) ? [...world_names] : [],
         */
        getWorldInfoNames?: () => unknown;
        /**
         * 预设管理器转发（persona 预设清单/按名取预设）。
         * @hostAnchor scripts/st-context.js getPresetManager,
         */
        getPresetManager?: (apiId: string) => TauriTavernPresetManager | null;
        [key: string]: unknown;
    } | null;
}

declare module '@sillytavern/scripts/RossAscends-mods' {
    /**
     * dragElement 是 ESM 导出函数，不是 jQuery 插件（$.fn 上没有它；
     * 宿主自身用法＝import 后调用，见 initMovingUI :681-685——曾在
     * jQuery 包装对象上找 .dragElement 导致永远走降级分支的实锤）。
     * 拖把手契约：目标元素需有 id，把手 selector 固定 #<id>header 且
     * 须带 .drag-grabber 类（:648-656 才绑 mousedown）。
     * @hostAnchor scripts/RossAscends-mods.js export function dragElement($elmnt) {
     */
    export function dragElement($elmnt: unknown): void;
}

declare module '@sillytavern/scripts/power-user' {
    /**
     * 全局 power_user 单例（含 persona_description 人设字段 :322；
     * 本仓只读该字段，不写）。
     * @hostAnchor scripts/power-user.js export const power_user = {
     */
    export const power_user: Record<string, unknown>;
}

declare module '@sillytavern/scripts/world-info' {
    /**
     * 世界书激活扫描（chat 需倒序数组——最新消息在前；返回
     * worldInfoBefore/After/Examples/Depth/anBefore/anAfter 桶，
     * world-info.js:1005-1018）。globalScanData 键集见
     * world-info.js:279-287 defaultGlobalScanData。
     * @hostAnchor scripts/world-info.js export async function getWorldInfoPrompt(chat, maxContext, isDryRun, globalScanData) {
     */
    export function getWorldInfoPrompt(
        chat: string[],
        maxContext: number,
        isDryRun: boolean,
        globalScanData?: Record<string, unknown>,
    ): Promise<unknown>;
    /**
     * 按书名装载世界书数据（entries 键是 uid 字符串；persona
     * 的世界书条目读取通道，返回 null=书不存在）。
     * @hostAnchor scripts/world-info-persistence.js export async function loadWorldInfo(name) {
     */
    export function loadWorldInfo(name: string): Promise<{ entries: Record<string, WorldInfoEntryHost> } | null>;

    /**
     * 宿主世界书条目字段（本仓消费面子集；宽松形态见 host/worldinfo.ts 收窄）。
     * @hostAnchor scripts/world-info.js const newEntry = { uid: newUid, ...structuredClone(newWorldInfoEntryTemplate) };
     */
    export interface WorldInfoEntryHost {
        uid?: number;
        key?: unknown[];
        keysecondary?: unknown[];
        comment?: string;
        content?: string;
        disable?: boolean;
        selective?: boolean;
        order?: number;
        position?: number;
        depth?: number;
        displayIndex?: number;
        [key: string]: unknown;
    }
}

declare module '@sillytavern/scripts/personas' {
    /**
     * 当前选中用户头像 id（live binding：setUserAvatar 内部赋值，
     * personas.js:170）。
     * @hostAnchor scripts/personas.js export let user_avatar = '';
     */
    export let user_avatar: string;
    /**
     * 头像即 persona 键：power_user.personas[avatarId]=名称。initPersona
     * 建描述符+落盘+非 silent emit PERSONA_CREATED（建档走
     * silent:true，写回纪律在 host/personas.ts）。
     * @hostAnchor scripts/personas.js export async function initPersona(avatarId, personaName, personaDescription, personaTitle, { silent = false, position = persona_description_positions.IN_PROMPT, depth = DEFAULT_DEPTH, role = DEFAULT_ROLE, lorebook = '', } = {}) {
     */
    export function initPersona(
        avatarId: string,
        personaName: string,
        personaDescription: string,
        personaTitle: string,
        options?: { silent?: boolean; position?: number; depth?: number; role?: number; lorebook?: string },
    ): Promise<void>;
    /**
     * 切换当前用户头像（toastPersonaNameChange:false 供 persona
     * 写回静默切换）。
     * @hostAnchor scripts/personas.js export async function setUserAvatar(imgfile, { toastPersonaNameChange = true, navigateToCurrent = false } = {}) {
     */
    export function setUserAvatar(
        imgfile: string,
        options?: { toastPersonaNameChange?: boolean; navigateToCurrent?: boolean },
    ): Promise<void>;
    /**
     * 刷新头像/persona 列表视图（ghost 键防御用它取真实文件名集）。
     * @hostAnchor scripts/personas.js export async function getUserAvatars(doRender = true, openPageAt = '') {
     */
    export function getUserAvatars(doRender?: boolean, openPageAt?: string): Promise<unknown>;
    /**
     * 刷新人设管理页描述框（PERSONA_UPDATED 无人订阅，镜像字段写完必须
     * 直接调它，宿主页才拿到新描述）。
     * @hostAnchor scripts/personas.js export function setPersonaDescription({ displayName = name1 } = {}) {
     */
    export function setPersonaDescription(options?: { displayName?: string }): void;
}

declare module '@sillytavern/scripts/utils' {
    /**
     * 按名称查宿主 persona（upsert 写回通道用它判「已有同名档」）。
     * @hostAnchor scripts/utils.js export function findPersona({ name = null, allowAvatar = true, insensitive = true, preferCurrentPersona = true, quiet = false } = {}) {
     */
    export function findPersona(options?: {
        name?: string | null;
        allowAvatar?: boolean;
        insensitive?: boolean;
        preferCurrentPersona?: boolean;
        quiet?: boolean;
    }): unknown;
}

declare module '@sillytavern/scripts/i18n' {
    /**
     * 前端同源翻译（与 Tauri 侧同一张 locale 表——错误标签须与宿主
     * 落地正文同源，见 host/api-error.ts 头注）。
     * @hostAnchor scripts/i18n.js export function translate(text, key = null) {
     */
    export function translate(text: string, key?: string): string;
}
