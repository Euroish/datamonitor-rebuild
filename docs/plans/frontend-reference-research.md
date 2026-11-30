# 前端参考研究：产品、源码与技术取舍

**研究日期：2026-11-30。** 本次读取了仓内 API/契约/代理、下列公开官方文档和列出的具体源码文件。源码链接固定到读取时提交，**不是依赖版本推荐**。没有运行这些外部仓库、桌面宿主或客户端性能基准，也没有审计整个项目；厂商性能/相关性宣传不作为 SIFTLINE 的验收数据。

最终设计见[产品设计](client-product-design.md)、[技术设计](web-desktop-architecture.md)与[分析契约](analysis-and-client-contract.md)。本页保存“证据 → 机制 → 采用/排除”的依据，不另列开发路线。

## 1. 成熟产品：借工作方式，不复制页面皮肤

| 产品 / 直接来源 | 可核对机制 | SIFTLINE 采用 | 不照搬 |
|---|---|---|---|
| [Readwise Reader：Filtered Views](https://docs.readwise.io/reader/docs/faqs/filtered-views) | 作者/来源/标签可生成并保存查询视图；split 在该文中特指按 Location/Seen 分成状态标签 | 保存范围、点击来源进入过滤视图、返回保留阅读上下文 | 不把这篇文档的 split 误读为双栏布局；不要求普通用户先学过滤 DSL，也不复制离线库 |
| [Feedly：构建 Market Intel Feed](https://docs.feedly.com/article/699-guide-to-ai-feeds-market-intel) | 查询构建、限定来源、NOT 排噪、存量预览、保存后迭代，内容可进入 Boards | 监测先预览再开始、逐步显露高级条件、收藏与研究连接 | “AI 理解”“9X 更相关”等属于厂商主张，不是本项目能力；也不复制自动化/第三方集成平台 |
| [Folo 源码](#21-folo阅读与本地架构必须拆开看) | 多类阅读条目、虚拟列表、桌面 renderer/main 分离 | 连续阅读、合适的媒体呈现、虚拟化与快捷操作思路 | 其本地 SQLite/IDB 与本需求冲突；不 fork 整个应用，不复制 AGPL 实现 |
| [Linear：快捷键帮助](https://linear.app/changelog/2021-03-25-keyboard-shortcuts-help) | 快捷键覆盖常用操作，有可搜索帮助，也有鼠标入口 | 可发现的加速操作、紧凑而一致的任务 UI | 不声称读过 Linear 私有源码；不将其本地同步架构、营销“快”或黑色 UI 当技术证据 |
| [Metabase：drill-through](https://www.metabase.com/docs/latest/questions/visualizations/drill-through)、[dashboard interactivity](https://www.metabase.com/docs/latest/dashboards/interactive) | 点图/表可过滤、缩放和看记录；其下钻可能生成新查询，且受查询权限约束 | 图→明确范围→证据的连续动作、统一过滤条 | SIFTLINE 点击词必须回同任务证据，不能不加区别照搬“生成新查询”；不引入其通用 BI/任意 SQL 权限模型 |
| [Grafana：dashboard practices](https://grafana.com/docs/grafana/latest/dashboards/build-dashboards/best-practices/)及[面板源码](#25-grafana借数据与绘图分离不借插件平台) | 围绕问题组织监测，数据、字段配置和绘图组件分离 | 统一时间/单位、缺测表达、绘图生命周期与错误边界 | 不把监测全做成可拖拽面板墙，不引入 datasource/plugin/dashboard JSON 平台 |

**共同结论：** 成熟产品靠稳定对象模型、上下文连续、渐进复杂度、可发现操作和真实数据质量建立体验；卡片数量、暗色主题和动效不是这些机制的替代品。阅读借 Reader/Folo，变化入口借 Feedly，证据下钻借 Metabase；本产品仍只保留自己必需的对象和权限语义。

## 2. 实际读取的源码与推导

### 2.1 Folo：阅读与本地架构必须拆开看

仓库 `RSSNext/Folo`，提交 `c37bfebe80454e5a8cc5774179aaa20277197387`，公开仓库标识 AGPL-3.0；读取到的内部数据库包为 AGPL-3.0-only。

- [`useEntryVirtualization.ts`](https://github.com/RSSNext/Folo/blob/c37bfebe80454e5a8cc5774179aaa20277197387/apps/desktop/layer/renderer/src/modules/entry-column/hooks/useEntryVirtualization.ts)：调用 TanStack `useVirtualizer`，有 estimateSize、overscan 和 measureElement；该快照默认估计 112、overscan 5。说明连续阅读可以只挂载视窗附近条目；这些数值依其内容模型，不复制成 SIFTLINE 魔法常量。
- [`useLocalEntries.ts`](https://github.com/RSSNext/Folo/blob/c37bfebe80454e5a8cc5774179aaa20277197387/apps/desktop/layer/renderer/src/modules/entry-column/hooks/useLocalEntries.ts)：依赖本地 entry store 查询与排序。不能只抄 UI hook，再假定已适配服务器分页。
- [`db.desktop.ts`](https://github.com/RSSNext/Folo/blob/c37bfebe80454e5a8cc5774179aaa20277197387/packages/internal/database/src/db.desktop.ts)：明确导入 `wa-sqlite`、`IDBMirrorVFS` 和 Drizzle sqlite-proxy，初始化数据库、迁移并支持导出。它不是本需求下的无数据库客户端。
- [`database/package.json`](https://github.com/RSSNext/Folo/blob/c37bfebe80454e5a8cc5774179aaa20277197387/packages/internal/database/package.json)：SQLite/ORM 依赖与包许可可复核。

**决定：** 借阅读结构、虚拟化机制，不搬本地 store/同步/数据库或组件源码。AGPL 项目只作公开机制研究；若未来要复用代码，先做相应许可决策。

### 2.2 TanStack：取消与虚拟化分别解决不同问题

- Query 提交 `e7916a9e2eb695531fe3aa7bc9983e3bc734889a`，MIT。[`query.ts`](https://github.com/TanStack/query/blob/e7916a9e2eb695531fe3aa7bc9983e3bc734889a/packages/query-core/src/query.ts)中 `AbortController` 与 `#abortSignalConsumed` 决定最后观察者移除时如何取消；消费 signal 和只取消重试不是一回事。
- [官方默认行为](https://tanstack.com/query/latest/docs/framework/react/guides/important-defaults)说明默认 stale、重新挂载/聚焦/重连会触发刷新等。工作台必须按数据类型配置，不能让每个图聚焦都重读大语料。
- [取消指南](https://tanstack.com/query/latest/docs/framework/react/guides/query-cancellation)要求查询函数使用 signal。客户端 abort 不证明服务器 SQL 已停，也不撤销持久任务。
- Virtual 提交 `d4a079b165be7429b332e8894f6ee6b63219826c`，MIT。[`virtual-core/index.ts`](https://github.com/TanStack/virtual/blob/d4a079b165be7429b332e8894f6ee6b63219826c/packages/virtual-core/src/index.ts)包含 estimateSize、overscan、measureElement、getVirtualItems；[介绍](https://tanstack.com/virtual/latest/docs/introduction)明确它不提供样式/标记。

**决定：** Query 拥有服务器状态、Virtual 控制 DOM；二者都不限制工作集总内存，也不会自动建立账号隔离、付费幂等或图表质量。使用真实分页/大小预算和账号代际，不造额外实体缓存。

### 2.3 ECharts：实例生命周期和视觉语义比换皮重要

仓库 `apache/echarts`，提交 `34f4d927eafe251f26f63afd3aeefa30f2feba30`，Apache-2.0。

- [`src/core/echarts.ts`](https://github.com/apache/echarts/blob/34f4d927eafe251f26f63afd3aeefa30f2feba30/src/core/echarts.ts)：`setOption`、`lazyUpdate` 和 dispose 负责更新/清理；频繁创建实例不是正常数据更新方式。
- [Canvas vs SVG](https://echarts.apache.org/handbook/en/best-practices/canvas-vs-svg/)说明元素多时 Canvas 往往更合适，较少数据/很多图实例时 SVG 有内存优势，最终需按环境与场景实验。文中的 1k 是经验值，不是本产品自动切换阈值。
- [模块导入](https://echarts.apache.org/handbook/en/basics/import/)与[图表大小/清理](https://echarts.apache.org/handbook/en/concepts/chart-size/)支持按组件加载、ResizeObserver/resize 与 dispose。
- [ARIA 指南](https://echarts.apache.org/handbook/en/best-practices/aria/)只覆盖部分描述/纹理能力；不代表 Canvas 图已有完整键盘证据下钻。

**决定：** 首选一个主要图表引擎，建立自己的语义编码、交互与主题。React 只挂容器/控件，复杂数据不转成海量 React 节点；有文字/表格等价路径。未选择词云插件，需独立核对其维护、许可、布局性能和可访问性。

### 2.4 Perspective：证明内存切片可行，不代表应该整套接入

仓库 `finos/perspective`，提交 `88f5a08ec64c6153c68b2b9c723c48720e1d83e2`，Apache-2.0。

- [`perspective-server.worker.ts`](https://github.com/finos/perspective/blob/88f5a08ec64c6153c68b2b9c723c48720e1d83e2/rust/perspective-js/src/ts/perspective-server.worker.ts)：创建内存引擎/session，回传 buffer 使用 transfer list。
- [`wasm/engine.ts`](https://github.com/finos/perspective/blob/88f5a08ec64c6153c68b2b9c723c48720e1d83e2/rust/perspective-js/src/ts/wasm/engine.ts)：WASM 与消息处理边界；借用的 WASM 内存有生命周期，不是所有数据都能安全零拷贝长期引用。
- [client-only 架构](https://perspective-dev.github.io/guide/explanation/architecture/client_only.html)明确整个数据集先下载，本地计算/操作刷新后丢失（除非应用另行持久化）。其中大数据表现是项目说明，不是此产品已测容量。
- [replicated 架构](https://perspective-dev.github.io/guide/explanation/architecture/client_server.html)增加服务器内存表、Arrow 增量与 WebSocket 复制；与 SIFTLINE 当前 PG/授权/任务架构不是无成本拼接。

**决定：** 初版用具名 Worker 计算。真正出现 pivot 工作流时，可比较 Perspective 的纯本机内存引擎与自有计算；不接其复制服务器、不让 viewer 字段配置成为后台协议、不把内存表偷偷持久化。

### 2.5 Grafana：借数据与绘图分离，不借插件平台

仓库 `grafana/grafana`，提交 `489bfcd2c8249e18efeecf4b7312191881592256`，仓库标识 AGPL-3.0，具体包/文件可能有单独许可。

读取 [`PanelRenderer.tsx`](https://github.com/grafana/grafana/blob/489bfcd2c8249e18efeecf4b7312191881592256/public/app/features/panel/components/PanelRenderer.tsx)：按需加载 panel plugin，处理缺组件/数据状态，给组件传 data、width/height、fieldConfig、时间等，并设置错误边界。

**决定：** 借数据、尺寸、展示配置的边界和异常隔离；不搬 importPanelPlugin、全局模板变量、datasource 和插件平台。SIFTLINE 只需要具体结果类型到有限组件的映射，且证据过滤必须有业务语义。

### 2.6 Tauri：权限层可复核，渲染收益仍要测

仓库 `tauri-apps/tauri`，提交 `1d56d1869016cfda0c5529657d299eae82d1534d`。

- [`ipc/authority.rs`](https://github.com/tauri-apps/tauri/blob/1d56d1869016cfda0c5529657d299eae82d1534d/crates/tauri/src/ipc/authority.rs)：区分 Local/Remote origin，解析运行时权限与 capability；这不是 renderer 自动有系统权限。
- [进程模型](https://v2.tauri.app/concept/process-model/)明确 core 与系统 WebView，不自带统一 Chromium 基线。
- [capabilities](https://v2.tauri.app/security/capabilities/)明确默认只允许打包本地代码访问 API，远程地址须显式授权。产品内容、Markdown 和外链都不应因此获得任意原生访问。
- [updater](https://v2.tauri.app/plugin/updater/)要求制品签名；[macOS](https://v2.tauri.app/distribute/sign/macos/)与[Windows 签名](https://v2.tauri.app/distribute/sign/windows/)是另一层分发工作。

**决定：** 列为桌面首选验证候选，不将包小推导成图更快。只有具名 IPC/字段白名单，不开放远程 URL、shell 或整个文件系统；选定版本时再按文件/包确认许可与 notice。

### 2.7 Electron：一致运行时的收益与代价

本次读取[官方进程模型](https://www.electronjs.org/docs/latest/tutorial/process-model)与[安全指南](https://www.electronjs.org/docs/latest/tutorial/security)，未源码审计 Electron。仓库读取时提交 `b5e057bafe526dea89ee79d024da6bce638dbe18`，标识 MIT；捆绑 Chromium/第三方依赖另有 notice。

renderer、main、preload/IPC 必须分界；contextIsolation、sandbox、不向页面暴露 Node/原始 IPC、校验 sender/导航/外链是设计要求。打包本地 UI 优先使用受控自定义协议，而不是以 file:// 获得多余文件能力。

**决定：** 是正式竞争方案，不是“Tauri 不行随便套 Electron”。同 UI/Worker 原型比较跨平台表现和维护成本；若选它，需要承担 Chromium 安全升级与较大资源/更新成本。本机计算也不放 main/UI 线程。

## 3. 其他可视化方案的定位

| 技术 / 原始来源 | 有价值的机制 | 对本产品的判断 |
|---|---|---|
| [Observable Plot](https://observablehq.github.io/plot/features/plots)，仓库 `observablehq/plot` `2245188895e95ef2043f0ad12c2f900d6e48ef1a` | 声明式统计编码与 SVG/HTML 输出 | 统计视觉质量很有价值；可作为 ECharts 主栈替代对照，不默认两套全装。读取了该提交 [ISC 许可](https://github.com/observablehq/plot/blob/2245188895e95ef2043f0ad12c2f900d6e48ef1a/LICENSE)，未运行性能测试 |
| [uPlot](https://github.com/leeoniya/uPlot)，读取元数据提交 `06f1a9c32052447f7edef51db7a2f5cd89c3c14a`，MIT | 专注轻量时间序列 Canvas | 只在时间序列热点验证后使用；本次未读其渲染实现，不能引用 README/第三方榜单作为对 ECharts 的实测结论 |
| [Vega-Lite encoding](https://vega.github.io/vega-lite/docs/encoding.html) | 数据字段到视觉通道与分面的声明 | 借“事实与编码分离”，不让可执行配置/表达式/URL 进入业务结果 |
| [WebGPU / MDN](https://developer.mozilla.org/en-US/docs/Web/API/WebGPU_API) | 显式 GPU 计算与图形资源 | 不作为首发必须能力；驱动/平台支持、传输和生命周期须纳入收益，不因“重型可视化”默认 GPU 全栈 |
| [tldraw 许可](https://github.com/tldraw/tldraw/blob/f6b89d68d40d3a7e3181d461dbaeca801b2078e9/LICENSE.md) | 成熟空间交互 SDK 可启发证据画布 | 该快照许可证禁止在生产环境使用，另有商业/试用安排；不能视为 MIT 免费生产依赖。只读取许可，未源码研究画布内核 |

不引入 DuckDB-WASM、SQLite/wa-sqlite、PGlite：即使只在内存中运行，仍是本地数据库，不符合本轮约束。Apache Arrow 只作为候选列式载荷；Perspective 的受控内存计算与是否构成不希望的产品复杂度，需要在真实 pivot 需求下确认，初版不依赖它。

## 4. 本仓源码对方案的约束

| 证据 | 能确定的事实 | 设计后果 |
|---|---|---|
| [`apps/api/src/app.ts`](../../apps/api/src/app.ts) 的 extractRequestToken、cookie、onRequest | Bearer → machine；浏览器 cookie 签名、HttpOnly/SameSite=Lax；非 Bearer 写需配置 origin | 打包 UI 的桌面身份是明确新设计，不能以 CORS 或万能 Key 糊过去 |
| [`route-auth.ts`](../../src/platform/route-auth.ts)、[`access/routes.ts`](../../src/modules/access/routes.ts) | 声明式授权、browserOnly、既有 session/MFA | 桌面许可与近期 MFA 需正式处理，不重建账号系统 |
| [`research/routes.ts`](../../src/modules/research/routes.ts) | 已有 scope、l1/l2、tasks、独立 result/evidence | 不为客户端新建另一套任务 API；有路由不代表恢复/新分析类型已完成 |
| [`contracts/research.ts`](../../packages/contracts/src/research.ts) | 当前任务类型、参数/响应类型与设计目标有差距 | 新 UI 不按计划字段编造运行行为，契约逐路径补齐 |
| [`content/routes.ts`](../../src/modules/content/routes.ts)、[`feed.ts`](../../packages/contracts/src/feed.ts) | 内容 keyset 与不同 Feed 读模型；DTO 是业务形状而非图表形状 | 用真实分页与服务器排名；本机工作集另有窄投影，不拿列表页推断全量 |
| [`projects.ts`](../../packages/contracts/src/projects.ts)、[`project routes`](../../src/modules/projects/routes.ts) | 项目资料只有 source_filter / batch，不接任意单帖成员 | 阅读进入研究必须说明范围；不静默把一帖转换为整个来源 |
| [`feed/sql.ts`](../../src/modules/feed/sql.ts)、[`workspace/sql.ts`](../../src/modules/workspace/sql.ts)、[`workspace routes`](../../src/modules/workspace/routes.ts) | bookmarked 由行为事件推得，favorite 则是独立可改注释；saved query 已有 name/filter | 收藏真源需在消费切片收敛，前端不双写补洞；保存筛选复用已有能力 |
| [`Caddyfile`](../../deploy/Caddyfile) | API no-store、非 API 路径当前 404 | 新增 Web 静态托管，不误称现有 Web 已可发布，不公共缓存私有 API |

读取时处于 `main` 且有 R4 在途改动，仓库说明的独立重构线称为 `private`。本轮没有切换分支、复制旧前端或操作远端；这里记录事实，不据此重写另一线程状态。

## 5. 性能、安全与可访问性的原始依据

- [React useTransition](https://react.dev/reference/react/useTransition)：可中断的状态更新不等于 CPU 线程隔离；不要把同步文本处理包进去就说并行。
- [Vite features](https://vite.dev/guide/features.html)：应用与 Worker 构建能力；静态资产可支撑完整交互应用，不需要为此再养一层 SSR/BFF。
- [MDN Transferable objects](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Transferable_objects)：ArrayBuffer 转移会 detach 原持有者；不是所有类型都可转移、也不是所有传输都零复制。
- [MDN SharedArrayBuffer](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/SharedArrayBuffer)：跨源隔离与共享内存协调是额外约束，初版无此需要不引入。
- [Web Vitals 阈值](https://web.dev/articles/defining-core-web-vitals-thresholds)：LCP/INP/CLS 以真实用户 p75 分别统计；本产品自己的加载、刷选、内存和混合负载仍需独立测试。
- [WAI 复杂图像](https://www.w3.org/WAI/tutorials/images/complex/)与 [WCAG 2.2](https://www.w3.org/TR/WCAG22/)：可理解的文字说明、等价数据与键盘操作。图表 ARIA 自动描述不替代任务可访问性。
- [RFC 8252 原生应用授权](https://www.rfc-editor.org/rfc/rfc8252)：系统浏览器与授权码/PKCE 的安全机制参考；SIFTLINE 当前没有 OAuth 服务端，不把参考协议写成已接入。

Context7 本次选用的库 ID：`/tanstack/query`、`/tauri-apps/tauri-docs`、`/apache/echarts-handbook`，分别核对请求取消、Tauri IPC capability 和图表更新/清理。实现时按实际锁定版本重查；没有在本轮安装这些依赖。

## 6. 决策收敛与尚缺证据

**现在可以确定：** 双路径产品、证据下钻、单一协议与有限读模型、Worker 隔离、无本地业务数据库/离线副本、服务器授权与费用真源、后端独立验证。

**明确推荐但可由实验推翻：** React/Vite + Query/Virtual + ECharts；阅读分栏与问题工作台结合；Tauri 为第一桌面验证候选，Electron 为正式对照。

**仍未验证：** 真实用户偏好的密度/布局、Windows/macOS 宿主表现、JS/WASM/原生净收益、工作集大小、Arrow 是否必要、实际 RPS 与混合负载退化。验证输入、预算与停止条件在[技术设计](web-desktop-architecture.md#10-测量预算与取舍实验)；没有这些数据就不输出“最优性能”或“已生产就绪”的结论。
