# AGENTS.md — TT Toolkit 开发说明

任何 AI 编码工具（或新会话）接手本仓库前，先读完本文。

## 这是什么

TauriTavern（SillyTavern 的 Tauri 分支）的自维护扩展「TT 工具箱」：选项生成／条目池／提示词引擎／多端点 API／快速回复导航／人设管理。Vue 3 + TS + Pinia，Vite 构建，产物为 `dist/index.js` + `dist/index.css`（node 冒烟面拆按需 chunk，随仓发布但浏览器不加载；manifest.json 只引用入口两个文件，根目录再无其他入口）。

## 硬规矩（违反＝返工）

1. `src/host/` 是**唯一**允许 import `@sillytavern/*` 的区域（ambient d.ts + `scripts/check-host-anchors.mjs` 锚点机判；HOST_SRC_ROOT 指向本机 TauriTavern 源码树）。锚点＝宿主文件 + 声明全文片段，**不记行号**（行号锁把「文件动了」当「API 动了」，宿主每次升级都红一片）；宿主升级提醒由 d.ts 头部 `@hostVerified <版本>` 戳承接，与宿主 package.json 不等即红，重核后改戳。
2. host 适配层调用宿主对象方法须保留接收者（`getPresetManager` 返回 class 实例、方法体走 this；解引用后裸调丢 this——unbound-method 门禁把关）。
3. AFPL 纪律：参考旧 fork 源码只许借鉴概念，禁止照抄表达式。
4. 版本链三处一致：`src/version.ts` 字面量常量 + `manifest.json` + `package.json`（smoke 尾部版本链门机判五处读数一致且＝收官版本：三处源文件＋smoke 的 EXPECTED_VERSION 共四处手改，dist 版本重建自动到位为第五处读数，不手改）。改任何 `src/` 代码必须走完「重建 dist（pnpm build）→ harness build（pnpm harness）→ 七门全绿」才能 commit（门序依赖见「七道门禁」节）。manifest 的 `minimum_client_version` 比对基准是宿主所兼容的 **ST 版本**（`CLIENT_VERSION.split(':')[1]`＝`SILLYTAVERN_COMPAT_VERSION`，TauriTavern 2.3.0 ↔ ST 1.18.0），**不是** TauriTavern 应用版本——填应用版本号宿主会拒绝激活扩展（日志报「需要 ST 客户端版本」）。
5. 条目池唯一真相源＝`src/modules/choice/pool/default-pool.json`。改池＝改 JSON + bump version + 重建，绝不经 TT 设置面写池。
6. 生成任务默认保原生思考（reasoning_effort high），不靠关思考/退 json 模式躲上游缺陷——用户裁决：质量优先、宁多重试。上游思考模式已知偶发「答案写进思维链、正文零字节、finish_reason=stop」（deepseek-ai/DeepSeek-V3 #1673），失败面归任务层：choice 正文空→思维链回收（只认末个 `"options":[…]` 字面量）→同配置补发一次；persona 只补发一次；两次都空才报错。传输层把正文/思维链两条通道都交给任务层并进 runlog（finishReason/reasoningText/recovery）。「思考强度＝关」发 `include_reasoning:false`（宿主对 ds v4/flash 系默认开思考，不发此键关是假的）。

## 七道门禁（commit 前全绿）

```
pnpm exec vue-tsc --noEmit
pnpm exec eslint .
pnpm build
node --check dist/index.js
node scripts/check-imports.mjs
node scripts/check-host-anchors.mjs
node scripts/smoke.mjs
```

类型/规范两门用 `pnpm exec` 不用 `npx`：npm v11 起 npx 把工具名包成 `^"vue-tsc^"` 交给 cmd，pnpm 垫片里的 `%~dp0` 被算成当前目录，报 `Cannot find module '…\repos\vue-tsc\bin\vue-tsc.js'`（npm/cli#10344，未修；npm 自家垫片不受影响，专打 pnpm 项目）。

smoke 有精确计数纪律（`CHOICE_PASS_EXPECTED` 等期望值）：新增用例必须同步 bump 期望数，禁止注释跳过或放宽断言来「变绿」。

门序依赖（smoke 尾部两道机器门的要求）：`node scripts/dev-harness/build.mjs` 不在七门清单内，但必须在 smoke 之前对最新 dist 跑过——smoke 尾部含产物漂移门（dist 现产物经 `scripts/dev-harness/transform.mjs` 转换须与 `dist-harness/` 逐字一致）与版本链门。改 src 后推进序：`pnpm build` → `pnpm harness` → 其余各门（smoke 收口）；commit 前七门与 harness build 全绿。

dist 新鲜度复验（commit 后、push 前，发布批必做）：再跑一次 `pnpm build` 后 `git diff --exit-code -- dist`——红＝已提交的 dist 落后于已提交的 src（门禁全绿测的是工作区产物，commit 与 build 之间还可能插入改动），补 build 进 commit 再走。pre-commit 里跑不了这道（发布批 dist 必有 diff，会假红），所以放在 commit 之后。

`check-imports` 兼管源级导入环（Tarjan 强连通分量，与外置说明符隔离同属导入纪律，故不另立命令）：新增环即红；既有环在脚本内 `EXEMPT_CYCLES` 显式登记豁免（每条带理由），登记项若已消解同样判红——豁免面须与结构同进同退。

## dev-harness（无 TT 宿主时的本机 DOM 验证）

- dist 重建后**必须**重跑 `node scripts/dev-harness/build.mjs`（dist-harness/ 下是实体文件不是映射，忘了跑＝验证的是旧代码）。
- `node scripts/dev-harness/serve.mjs` → http://127.0.0.1:4173/scripts/dev-harness/
- 浏览器面机判＝`pnpm e2e`（@playwright/test，`playwright.config.ts` 自起 serve.mjs 于 4319 端口、用后即收）。**按需跑、不进七道门禁**——浏览器门要内核与网络栈，拖慢每次 commit；改壳层/UI 时手动跑。断言面＝DOM 挂载、交互逻辑与壳自身布局节奏（壳开合、tab 切换、跟随开关状态行、带边框控件到线净距、右栏停靠几何与窄栏重排断点）；CSS 依赖型 bug 仍须真机验（harness 无宿主样式表，但 harness.css 仿了宿主三列几何：#sheld 定宽 --sheldWidth 居中）。首次缺内核跑 `pnpm exec playwright install chromium`。
- 开壳正解：`document.getElementById('tt-toolkit-wand-entry').click()`。
- 陷阱：`.extensionsMenuExtensionButton` 是条目内图标 div（无文本），按它找按钮永远 undefined；`display:none` 的壳里 `querySelectorAll` 照样列出隐藏 tab（假阳性），以 `innerText` 判可见性。
- harness 存储在内存，刷新即丢端点等数据（正常现象，不是 bug）。

## UI 原语纪律（src/shell/ui/）

- tab 页面只用 TTCard/TTField/TTStatus 组件与 .tt-btn/.tt-btn-row/.tt-check-row/.tt-ctrl/.tt-row 类拼装，禁止手写裸 label+select/input 组合与私有控件 CSS；原生 select/input/textarea 一律加 .tt-ctrl 取皮；字号/间距/控件高只用令牌（shell.css --tt-*），font-size 字面量只许出现在 ui/ 组件样式内（token 元素父链恒为基准字号），tab 与 shell.css 非 token 区禁止。
- 控件到线净距：带边框控件（.tt-btn/.tt-ctrl/combobox/激活 tab 纽扣）到任何水平线（卡边/分隔线/相邻控件边框）≥ sp-2——文字行 sp-1 够，控件是实边框、贴线即「贴合」。含控件的分隔行竖向节奏走 .tt-row（单点），tab 内不手写这类行的竖向内边距；卡边归 TTCard（sp-3）。下限由 pnpm e2e 机判。
- 壳＝右栏停靠块（用户裁决：不浮动、不拖动、不拉宽，只跟随酒馆三列宽度）：.tt-shell 的 top/right/width/height 镜像宿主 #sheld 与 #right-nav-panel.fillRight 的公式，宽度吃宿主 `--sheldWidth`（var() 必带 50vw 兜底——宿主未定义时整条 width 按 calc 失效）加 260px 地板；禁止 top/left/width 写死像素、禁止行内样式套几何（拖动路径已删）。壳是容器查询锚点（container-type: inline-size，量的是内容盒＝border-box − 12px）：tab 内窄宽重排一律走 `@container` 按壳宽断点，禁 @media 视口断点（停靠后视口宽≠栏宽）；现值 ≤600 两行（ApiTab 任务网格；≤380 不另给任务网格规则）。harness 顶栏「聊天宽度」滑块＝仿 power-user.js applyChatWidth 改写 --sheldWidth，验证跟随。壳根元素复用宿主 `.drawer-content` 只取皮肤：该类自带 allow-discrete 过渡＋`@starting-style` 顶部下拉（开＝250ms 顶部擦出、关＝display:none 推迟 250ms 滞留，宿主给自家短抽屉用的），`.tt-shell` 两态 `transition: none` 压掉（开态须单独压——宿主 `:is(.openDrawer,.closedDrawer)` 同特异度且改了 transition-property）；host-sim.css 逐条复刻该类，e2e 读计算样式机判开合即时。
- 一个数据一个控件：同一字段禁止双控件拼功能（同一字段既要能输又要能选，做成一个控件）。
- 数据有无不改变布局结构：清单出现/消失只许发生在控件内部浮层，不许整行/整块冒出或行高突变。
- 新控件需求先扩原语层再使用（缺什么补什么），不在单 tab 内特化。

## 存储域纪律

写任何持久化数据前先定域（两域归属判据）：

- **跨聊天复用**（生成参数、端点表、条目池、提示词配置……）＝全局域 `extension_settings.ttToolkit`；
- **单条消息的派生数据**（该楼选项……）＝该消息 `extra.ttToolkit`——写入必须是纯数据（宿主 swipe 会 structuredClone 进新槽位）；写前做对象校验（删楼会使索引左移）、写后立即 `saveCurrentChat()`；**生成开始须主动清旧档**（宿主 `clearMessageData` 白名单不碰 `ttToolkit`，普通 regenerate 不调，宿主不会替扩展清理）；
- 角色域 `character.data.extensions.ttToolkit` 预留，无写面。

新键义务：域键常量与域类型都在**归属模块**定义（字面量仅此一份），并在该模块用 `declare module '@/storage/service'` 声明合并登记进 `GlobalDomain`（键与值类型一并登记）——漏登记或形状写错 vue-tsc 即报错（编译期登记门）。登记放在归属模块是为了让服务层不反向 import 功能模块（那会让 storage↔modules 成环）；内联在 service.ts 的例外只有一种：类型定义就在该文件的 nav。读面仍须经归属模块的 normalize 才可安全展开——类型收紧只在 API 面，坏档容忍不因此消失。排障走 `src/storage/debug.ts` 的 `dumpStorage()`。

旧扩展自身域（`extension_settings.choice` 等）与历史 localStorage 旧键的迁移、收编、一次性清理机器均已随 tt-slim 批 B 退役删除——旧键名（`pw_state_v20` 等）不再被任何代码引用，存量残留为无害孤儿，勿再新建引用。

## 提交与发布

- 提交信息中文、写清动机与范围；main 直做（用户拍板）：不建功能分支，施工直接在 main 提交、一批一笔、批末打 tag，push 即发布；push 后用户在 TT 面板「检查更新」拉取（匿名 HTTPS）。
- 回滚锚：tag `pre-rewrite`（旧三模块架构 v1.3.0）、tag `v1.0.0`。

## 深度背景（本机路径，仅限本机开发者）

- 重写方案已随 v1.0.0 收官按生命周期删除，不再有方案 SSOT 文件；跨会话进度与踩坑以下一条的 memory 条目为准。
- 跨会话进度与踩坑记忆：各机 agent-data 记忆仓的 `tt-*` 条目（`memory/machines/<机器>/`，一文件答一问，接手先读入口 `tt-toolkit-overview`；DSH 会话自动注入索引钩子，其他工具按前缀找；随 agent-data 同步，仓内无 SSOT 文件）。历史进 git log、规则进本文。
- 用户协作习惯：中文交流；咨询只答不动手，等明确「开工」才改码；施工者（子智能体）自述不作裁决证据，验收由 Lead 亲跑门禁＋亲读关键代码；用户无法打开 devtools（打包版 Tauri），验收指引只给 UI 级步骤。
