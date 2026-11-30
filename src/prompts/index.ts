/**
 * 提示词子系统导出面。
 */
export type {
    AssemblyMessage,
    ChoiceInjectionSource,
    InjectModule,
    InjectionSource,
    ModuleTrace,
    PersonaInjectionSource,
    PromptConfig,
    PromptModule,
    PromptRole,
    TaskKey,
    TextModule,
} from './types';
export { PERSONA_INJECTION_SOURCES, TASK_KEYS } from './types';
export { assembleMessages, historyToMessages, type AssemblySources, type PersonaAssemblySources, type AssemblyResult, type HistoryEntry, type PoolInjectionSupply } from './engine';
export { collectAssemblySources } from './sources';
export {
    DEFAULT_PROMPT_CONFIGS,
    PERSONA_CURATOR_TASK_HEAD,
    PERSONA_GEN_TASK_HEAD,
} from './defaults';
export { renderDump, renderTraceCompact } from './dump';
