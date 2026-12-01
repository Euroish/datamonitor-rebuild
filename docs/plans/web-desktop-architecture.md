# Web 技术架构、字段契约与反腐工程规范（SIFTLINE · R7）

> **状态：R7 锁定工程技术规格（2026-12-01 更新，基于 `main` 提交 `05b237e` 核对，R5.C 已提交）。** 桌面客户端暂缓，沿用原文件路径以保持仓内链接稳定。本页定义前端基线框架、信息流/RSS 与数据分析全字段契约、高性能高并发同步/异步调用规范、可扩展图表架构、根治 4 类 AI 前端顽疾的硬门禁，以及与后端的实际对接清单。产品视觉规范见[产品设计](client-product-design.md)，实施计划见[R7 开发计划](web-productization-r7.md)，分析域补充语义见[分析契约](analysis-and-client-contract.md)。

---

## 1. 总体架构判断：紧耦合服务端真源，绝不自立门户

**服务端计算优先，前端专注流畅交互与精确呈现。** 后端（Fastify 5 + TypeBox + PG16 + 共享 CPU 执行器）承担外部采集归一化、去重、授权过滤、监测聚合与可复用分析；Web 前端通过同源 `/api/v1`（Caddy 反代到后端 `/v1`）消费适量投影，在浏览器完成布局、交互、微动效与 Canvas/SVG 绘制。

```text
用户意图 → 本地即时草稿/解析（0ms，不发请求） → 确认动作
                                                    ↓
                                       唯一 Typed API Client (/api/v1)
                                       (同源 Cookie + AbortSignal + 错误判别)
                                                    ↓
Fastify 5：主体/对象鉴权 → 读模型/聚合/202 异步队列 → TypeBox/OpenAPI 响应
                                                    ↓
TanStack Query v5 (唯一服务端缓存，按 authGeneration 隔离，有界 maxPages)
         ├─ 阅读流 / 阅读器 (≤200 KiB gzip，零图表引擎依赖)
         └─ 懒加载分析路由 → 三层可扩展图表架构 (ECharts Canvas + 原生 SVG) + Vaul 证据抽屉
```

**明确禁令：** 不新建 BFF、不引入客户端业务数据库（IndexedDB/SQLite 业务副本）、不引入 Redux/Zustand 复制服务端实体列表、不为前端发明第二套手写 DTO 接口名、不让后端 `npm run check` / `test:postgres` 依赖前端构建或浏览器。

---

## 2. 锁定前端基线技术栈与目录骨架（`apps/web`）

### 2.1 基线技术栈（易复现、长期可扩展、性能可控）

| 层级 | 锁定选型 | 职责与严格边界 |
|---|---|---|
| **框架与构建** | **React 19 + TypeScript (strict) + Vite 6** | 极速 HMR 与路由级分包；纯静态构建直接挂 Caddy，不引入第二套 SSR 服务器（除非公开全文 SEO 确认为首发硬需求，届时平滑切 React Router 框架模式）。 |
| **路由** | **React Router v7（SPA 模式）** | 路由级 `React.lazy` 拆分、URL 编码筛选状态（可分享复现）、深链接与基于 `contentId` 的阅读锚点恢复。 |
| **样式与视觉真源** | **Tailwind CSS v4 + OKLCH CSS Tokens** | CSS-first `@theme` 配置；全站色阶、间距、圆角、漫射阴影收口到唯一 `src/styles/tokens.css`，零 runtime CSS-in-JS。 |
| **无头交互与抽屉** | **Base UI (`@base-ui/react`) + Vaul + Lucide React** | Base UI 负责 Combobox/Popover/Dialog/Tabs/Tooltip 完整无障碍与焦点管理；Vaul 负责详情与证据抽屉的柔滑物理阻尼；Lucide 统一 1.5px 线性图标。 |
| **服务端状态** | **TanStack Query v5 + 原生 `fetch` Typed Client** | 唯一服务端缓存所有者；直引 `packages/contracts/src/*` 类型（`import type`）；统一 `AbortSignal`、`authGeneration`、202/409/429 判别与 `maxPages` 上界。 |
| **可视化引擎** | **原生 SVG（微图/火花线/占比条）+ 按需模块化 Apache ECharts (`echarts/core` Canvas)** | 阅读首屏 **0 KB 图表包**；监测/分析路由按需懒加载 ECharts Canvas（~110–135 KiB gzip），兼顾柔清美学、60fps 万点刷选及未来无限扩展新图种。 |
| **列表与表格** | **语义原生 Table + `@tanstack/react-virtual`** | 常规表格用语义 HTML（列配置复杂时再按需加 `@tanstack/react-table`）；长阅读流用 TanStack Virtual 控制 DOM 数量。 |
| **微动效与触感** | **CSS Transitions / WAAPI 优先 + 按需轻量 `motion/react` (`LazyMotion`)** | 按钮微弹、平滑胶囊 Tab（`layoutId`）、抽屉过渡与克制数字过渡收口到唯一 `src/styles/motion.ts`；绝不混装 GSAP/Lottie；严格遵循 `prefers-reduced-motion`。 |
| **质量与防腐工具** | **Knip + 独立 ESLint/Biome + Vitest + Playwright (`axe-core`) + `react-grab` (DEV)** | 机器强制清零死代码、浏览器点选精准微调、多视口像素截图与网络 N+1 自动验收。 |

### 2.2 扁平内聚目录结构（最多 3 层，物理隔离）

```text
apps/web/
├── package.json              # 独立依赖与脚本，零污染根 package.json
├── tsconfig.json             # strict + noUncheckedIndexedAccess + noUnusedLocals
├── knip.json                 # 零僵尸代码硬门禁配置
├── MAP.md                    # <=40 行！路由 → 文件 → API 索引，禁止全仓盲扫
├── DESIGN.md                 # 锁定后的 OKLCH 色板、排版尺阶、图表与动效红线
└── src/
    ├── app/                  # Router、全局壳、ErrorBoundary、AuthSessionProvider
    ├── api/                  # 唯一 client.ts + 按域组织的 queryOptions（直引 packages/contracts）
    ├── styles/               # tokens.css（唯一视觉真源）+ motion.ts（唯一弹簧表）+ global.css
    ├── ui/                   # 全站仅 ~10 个高复用无头原语（严禁无消费组件）
    ├── viz/                  # theme.ts（唯一 ECharts 主题）+ registry.ts + charts/*.ts + AnalysisCanvas
    ├── features/
    │   ├── reading/          # R7.1：推荐/热榜/Stories、202 洞察、阅读器与讨论树
    │   ├── monitors/         # R7.2：单输入意图解析、preview 确认、监测详情与证据联动
    │   ├── analysis/         # R7.3：问题入口、L1/L2/L3 结论与方法、同范围证据焦点
    │   └── auth/             # 登录、注册、MFA 202、会话管理
    └── dev/                  # 仅 import.meta.env.DEV 编译的 /__dev/sandbox 全状态标尺页
```

---

## 3. 数据供给与全字段契约矩阵（信息流/RSS + 社交 + 数据分析）

不能只画空壳 UI，必须从源头确保**信息流所需的时间/插图/摘要/互动**与**数据分析所需的窗口/口径/覆盖/证据**完整到达前端。

### 3.1 信息流与 RSS/Web/社交字段审计（现状 vs 必须补齐）

逐行核查 `src/connectors/web/sources.ts`、`src/connectors/reddit/reddit-fields.ts`、`packages/contracts/src/content.ts` 与 `feed.ts` 后的真实字段差距：

| 字段组 | 当前后端真实状态 | 前端消费要求与待补齐项（后端采集/投影侧补齐，前端绝不擅自爬图） |
|---|---|---|
| **RSS / Atom 插图（核心缺口）** | `src/connectors/web/sources.ts` 目前**仅对 YouTube Atom 源**读取 `media:thumbnail`；普通 RSS/Atom 漏采 `<media:content>`、顶层 `<media:thumbnail>`、`<enclosure type="image/*">`、Atom `<link rel="enclosure">` 与正文 HTML 首张有效 `<img>`；`bilibili-hot-video` 漏映射 `row.pic`；HTML `listEntries` 无封面图提取。 | **R7.1 前置补采（`src/connectors/web/sources.ts`）**：扩展 `rss-parser` `customFields`（`media:content`、`media:thumbnail`、`content:encoded`），建立确定性插图提取优先级：`media:content(image)` → `media:thumbnail` → `enclosure(image/*)` → 正文 HTML 首张有效 HTTPS `<img>`（过滤 `<32px`/追踪像素/icon）；补映射 Bilibili `row.pic` 与列表封面选择器；所有 URL 经 `httpsUrl` 校验。 |
| **RSS / Web 发布与收录时间** | `sources.ts` 仅读 `entry.isoDate`；对非标准 `pubDate`/`dc:date`/`updated`/`published` 易落 `null`；Hacker News 固定 `publishedAt: null`；`FeedCard` 目前返回 `publishedAt` 但未带 `fetchedAt`。 | 补齐 RSS 多字段时间解析与合法性校验（拒绝未来异常时间）；`FeedCard` 补充 `fetchedAt` 字段，使前端可严格区分“发布于 X”与“发布时间未知 · 收录于 Y”，绝不拿收录时间冒充发布时间。 |
| **媒体尺寸与防 CLS** | `Media` 与 `FeedCard.media` 仅有 `type/url/previewUrl/altText/durationSeconds`，无 `width`/`height`；Reddit 已在 `reddit-fields.ts` 补齐 `previewImages`/`video`，但未透出尺寸。 | `Media` / `FeedCard.media` 增加可选 `width`、`height`、`altText`（从 RSS `media:content` 属性、Reddit `preview.images[].source.{width,height}` 与 X 媒体元信息直接透出，不额外发 HEAD 探测）；缺失时前端按容器预设安全比例裁剪防 CLS。 |
| **正文完整度与摘要** | `platformDetails.textCompleteness` 区分 `full/summary/title_only`；`FeedCard` 已有 `headline`/`tldr`/`cardLayout`/`topCommentsPreview`/`tags`/`intentTag`/`reason`/`viewerState`。 | 阅读列表用 `tldr` + `cardLayout`；进入详情 `/v1/content/:id` 展示完整清洗正文与来源链接，清晰标注 `textCompleteness`（避免把 RSS 摘要伪装成全文）。 |
| **社交互动与讨论线程** | `FeedCard.discussion` 含 `score/comments/views/likes/reposts/upvoteRatio/unifiedHeat/heatVelocity`；`thread` 含 `contextMissing` 与已采/平台报告评论数。 | 跨平台互动按平台语义渲染（Reddit score+comments、X likes+reposts+views），绝不混加；线程展开显式提示“已收录 N 条 / 平台报告 M 条”及缺失父节点。 |

### 3.2 数据分析全字段需求矩阵（监测 + L1/L2/L3 + 证据联动）

| 分析层级 | 必备核心字段（前端严禁自行估算或补造） | 当前后端供给状态（基于 `05b237e` 核对） |
|---|---|---|
| **范围、新鲜度与覆盖（所有分析公共头）** | `window (from, to, previousFrom, bucket, timeBasis)`、`freshness (mode, asOf)`、`coverage (model: stored_sample, sampleSize, metricSamples, activeSources, failedSources, missingBuckets)`、`methodology (dedupBasis, groupingBasis)`、`inputLimits` | L1 已具备 `population`、`missingBuckets: "unknown_coverage"`、`methodology`、`coverage`；L3 已具备 `inputLimits` 与 `sampleLimit≤50,000`；监测 `MonitorOverview` 已随 R5.C 发布 `freshness`、`window.from/to/previousFrom`、`metricSamples`。 |
| **变化趋势与异常检测** | 时间桶数组（区分真实 `0` 与未收录缺测桶、未完成当前桶）、周期差值对象 `{ current, previous, delta, deltaPct, status: up\|down\|flat\|new\|unknown }`、异常点 `{ bucket, baselineAvg, zScore, direction, topTerms, topItemIds }` | `overview.kpis` 与 `timeline`、`L1.trend`、`L2.windowComparison`、`L2.anomalyDetection` 已具备结构化字段；前端按 `status === "unknown"` 如实灰显，绝不把 `0` 基期算成 `Infinity%`。 |
| **对比与贡献拆解** | 对象/关键词/平台/社区的 `contentCount`、`sharePct`、`exclusiveCount`、`overlapCount`、`shareOfVoiceMethod`/`shareOfVoiceNote`、跨平台分面互动（`L1PlatformEngagementSummary`） | `overview.shareOfVoice` + `method/note`、`L1.keywords/platforms/sources/engagement`、`L2.objectCounts/objectTrends/objectPlatformMatrix/objectCommunityMatrix/overlapMatrix` 已齐备。 |
| **词频漂移、主题与情感** | 词项 `{ term, docCount, termCount, sharePct, beforeCount, afterCount, deltaPctPoints, beforeEvidenceIds, afterEvidenceIds }`；主题 `{ topicIndex, label, topTerms, docCount, unassignedCount, representativeExcerpts }`；情感 `{ label, count, sharePct, trend, byPlatform, byTarget, exemplars }` | `211a045` 已为 `L2WindowTermShift` 补齐 `beforeEvidenceIds`/`afterEvidenceIds` 与前后样本量；`L3SentimentSummary` / `L3TopicSummary` 结构完整；`GET /tasks/:taskId/evidence` 现支持 `sentiment`/`topicIndex` 过滤。 |
| **同范围证据下钻条件** | 类型化有界筛选参数：`from/to`、`platform`、`community`、`author`、`domain`、`intent`、`term`、`topicId`/`topicIndex`、`sentiment`、`contentIds`（严禁下发任意 SQL 或用全库模糊搜索冒充同范围证据） | `stories` 已支持 `term/topicId/bucketFrom/bucketTo/insight*`；监测 `posts` 已随 R5.C 支持 `from/to`；研究 `tasks/:taskId/evidence` 后续按需补 `termKey` 过滤。 |

---

## 4. 高性能高并发调用、同步异步编排与可扩展图表架构

### 4.1 四类接口的同步 / 异步分层调用协议

前端将全部 API 严格分为四类，分别施加不同的并发、缓存、取消与重试策略，**保护后端 4 GB 单机 PG16 连接池（API 池 8 / 后台池 4）并支撑 2–5 秒端到端目标**：

| 接口类别 | 代表端点 | 同步/异步与并发策略 | 严禁行为 |
|---|---|---|---|
| **A. 同步轻读（首屏关键链）** | `/v1/auth/session`、`/v1/feed/stream`、`/v1/feed/hot`、`/v1/content/stories`、`/v1/content/:id`、`/v1/content/:id/thread` | 首屏固定 **2 个并行请求**（会话 + 主流）；切换栏目透传 **`AbortSignal`** 立即取消旧页；详情与线程仅在用户点开时按需加载；列表 `staleTime: 30–60s`，关闭窗口聚焦盲目重拉。 | 列表 per-row 预拉详情/线程（N+1）；同时预加载三个隐藏 Tab；在首屏串行等偏好/配额/项目列表。 |
| **B. 受控同步聚合（分析/监测读）** | `GET /v1/intelligence/monitors/:id/overview` & `/posts`、`POST .../research/l1`、`POST .../research/l2` | 筛选草稿与已应用范围分离（拖拽/多选仅本地预览，点击应用或释放选区才发 1 次请求）；强制透传 **`AbortSignal`** + **`scopeGeneration`** 代际号丢弃晚到响应；L1/L2 同范围结果缓存复用（`staleTime: 5min`），切图/切表/hover **0 网络请求**。 | 输入每个字符或每次鼠标拖拽实时打后端；切图表类型或看 Tooltip 时重跑聚合。 |
| **C. 异步 202 任务与派生轮询** | `GET /v1/content/stories/insights`（`202`）、`GET /v1/content/stories?topicId=...`（`202`）、`POST .../research/tasks`（`202`）→ `GET .../tasks/:taskId` → `/result` → `/evidence` | 严格判别 HTTP `202` 响应体，**不把 `202` 当空数据或报错**；遵循服务端 `Retry-After` / `retryAfterMs` 有界退避轮询（如 `1s → 1.5s → 2s → 3s`，有最大次数）；**页面切后台（`document.hidden`）或折叠面板时自动暂停轮询**；持久任务离开页面不取消，切回无缝恢复。 | 洞察 `202` 阻塞主内容渲染；把 `202` 伪装成“加载完成”；无上限高频死循环轮询；多子图重复轮询同一任务。 |
| **D. 有副作用写命令（幂等与防重放）** | `POST /v1/intelligence/monitors/preview`（只读预览）→ `POST /v1/intelligence/monitors`、`PATCH/DELETE`、`POST :id/collect`、`PUT /v1/workspace/annotations/:id` | 写操作禁用 TanStack Query 自动重试（`retry: false`）；`PATCH`/`DELETE`/`annotations` 强制携带 `revision`，遇 `409` 展示差异让用户确认；`collect` 与后续创建带 `Idempotency-Key`；遇 `429`/`503`/断网/未知费用只查原回执，**绝不自动换键重发付费命令**。 | 预览阶段调用默认 `create(enabled=true)`；登录恢复回调自动重放付费动作；收藏同时双写 `workspace` 与 `feed/events`。 |

### 4.2 高并发资源与背压控制
- **客户端请求闸门**：单页面同时在途重分析请求 ≤2；`feed/events` 曝光/停留本地有界合并（前台可见 ≥50% 且 ≥1s 才记曝光，超高长文按可视区修正；切后台暂停停留计时；每批 ≤50 条，不报正文/私有查询）。
- **长会话内存封顶**：TanStack Query 列表设置 `maxPages`（如 5 页 × 30 条投影）；长流配合 `@tanstack/react-virtual` 与图片 `loading="lazy" decoding="async"`；离开分析页及时 `chart.dispose()` 释放 Canvas 与 Worker 引用。
- **单会话零串联**：全局唯一 `/auth/session` 查询；登录/退出/切账号/401 严格执行：**取消所有在途请求与 Worker → 递增 `authGeneration` → `queryClient.clear()` 清空所有敏感数据/图表/阅读器正文 → 切入新主体**。

### 4.3 三层长期可扩展图表架构（支持未来持续加图/加分析不腐烂）

为避免后期每新增一个分析模块就堆出一堆风格分裂、难以维护的图表组件，全站可视化收敛为极简三层：
1. **唯一软清主题工厂（`src/viz/theme.ts`）**：统一收敛 OKLCH 语义色板、无硬边框坐标轴、淡虚线网格、适度平滑曲线与柔角柱条、浮空柔影 Tooltip 模板与缺测断线样式。所有图表必须消费该工厂，天然风格一致。
2. **纯函数图表注册表（`src/viz/registry.ts` + `src/viz/charts/*.ts`）**：每新增一种图表/分析视图，仅新增 **1 个 ≤80 行的纯函数 `buildXxxOption(contractDto, theme)`**（入参直连 `packages/contracts` 类型，无副作用、可单测）并注册一行。删掉某项分析只需删 1 个文件，Knip 自动检出零残留。
3. **统一交互外壳（`<AnalysisCanvas>`）**：统一封装标题与口径角标、顶部变化结论、平滑“图 / 等价数据表”胶囊切换、区间/对象点击触发「证据焦点」联动、以及 `202`/空范围/缺测态展示。新增分析直接复用外壳，无需重复写状态机与交互动效。

---

## 5. 与当前后端的实际对接缺口

> 后端事实已同步到 `main` / `05b237e`（R5.C 已提交）；区分**已就绪 / 仍需联合补齐**，前端严禁用假交互掩盖未落地能力。完整能力与实际验证见[当前状态](../status.md)，R1–R5 剩余可靠性/资源项见[后端收尾](backend-followups-r1-r5.md)。

| 模块与代码事实 | 现状与对接缺口 | 落点与处理策略 |
|---|---|---|
| [`sources.ts`](../../src/connectors/web/sources.ts)（RSS/Web 采集） | 普通 RSS/Atom 未提取 `<media:content>`/`<media:thumbnail>`/`<enclosure>`/正文首图，时间仅读 `isoDate`，Bilibili 漏 `row.pic`；`Media`/`FeedCard` 缺 `width`/`height` 与 `fetchedAt`。 | **R7.1 前置切片**在 `web/sources.ts` 与 `feed` 投影补齐（保持 SSRF 与 URL 校验不变）。 |
| [`feed.ts`](../../packages/contracts/src/feed.ts)（推荐流） | 已有 `foryou/hot/following/explore`、`reason`、`events`、`preferences`；**Stream 仍无 continuation cursor**（`excludeIds` 硬上限 120）。 | R7.1 前端先按 120 条诚实展示“本轮已看完”；在 `feed` 模块补轻量续读游标与耗尽协议后直接替换 `getNextPageParam`。 |
| [`workspace/sql.ts`](../../src/modules/workspace/sql.ts) 与 `feed/sql.ts`（收藏态） | `content_annotation.favorite` 与 `feed_user_event(bookmark)` 仍为两套状态。 | R7.1 收敛为 **`workspace favorite` 为唯一当前真源**，Feed 事件仅记行为事实并读同值，前端绝不双写兜底。 |
| [`story-routes.ts`](../../src/modules/feed/story-routes.ts)（R4 已就绪） | Stories 与 `202` 异步洞察、共享 CPU Worker、drilldown 过滤均已就绪。 | R7.1 直接对接；洞察面板仅在可见时有界续查，不阻塞故事阅读。 |
| [`intelligence/sql.ts`](../../src/modules/intelligence/sql.ts)（R5.A 已就绪） | `POST /v1/intelligence/monitors/preview` 已落地无副作用计划编译、能力标记与日估算；但尚未返回 `planHash`/存量预览数，`POST /monitors` 尚未接入 `Idempotency-Key` 与计划变更 `409`。 | R7.2 前端已可直接接入 `preview`；联合在 `intelligence` 补 `Idempotency-Key` 与 `planHash` 校验。 |
| [`analytics.ts`](../../src/modules/intelligence/analytics.ts)（R5.C 已就绪） | `05b237e` 已发布 `overview`/`posts` 显式 `from`/`to`（左闭右开、≤90 天）、`MonitorOverview` 响应 schema、`freshness`、`metricSamples` 及独立刷新循环。overview 仍允许实时 SQL/准确窗口边界，不等于无查询成本。 | R7.2 对齐 `05b237e` 即可直接消费；不再等待 R5.C 合入或重复实施刷新。 |
| [`research/routes.ts`](../../src/modules/research/routes.ts)（`211a045` 已增强） | L1/L2/L3 已有 `summaryText`/`methodology`/`coverage`、词项漂移证据 ID、50k 采样与字节上限；但所有路由仍强依赖 `:id (projectId)`，L3 队列仍在内存，`/tasks` 缺 `Idempotency-Key`。 | R7.3 落地拟议 `POST /v1/research/prepare`（见 §5.2）；前端先对带 `projectId` 的监测/项目完整打通，再挂无项目入口。 |
| [`Caddyfile`](../../deploy/Caddyfile) | `/api/*` 反代且 `no-store`，其余当前 `404`。 | R7.5 增补静态 hash 资产（`immutable`）、`index.html` 协商缓存与非 `/api/*` SPA fallback。 |

### 5.1 无副作用的监测计划预览与确认绑定
R5.A 已交付只读 `POST /v1/intelligence/monitors/preview`（返回规范化 `config`、`sources[]`、过滤器 `native`/`post_filter`/`unsupported`、`scheduled.providerReady`、`estimatedDaily`、`blockers`、`notes`）。R7.2 在此基础上仅做两处最小增强：
1. 预览补充有界存量命中估算（明确标识估计）与绑定主体/策略版本的短周期 `planHash`；
2. 确认创建 `POST /v1/intelligence/monitors` 支持 `Idempotency-Key` 与可选 `planHash`，若配置/预算发生实质变化返回 `409` 供用户重确认，避免弱网重试重复建监测或静默漂移。

### 5.2 无手工项目创建：两种后端方案与裁决

| 方案 | 变化与收益 | 代价 / 判断 |
|---|---|---|
| **A：显式分析命令中准备内部 project（锁定方案）** | 复用现有 project 权限/成员、research 路由、任务/证据链；用户不见任何创建项目表单 | 需定义主体内幂等、归属与清理语义，绝不是前端悄悄串 POST |
| B：让 research 原生接受 monitor/query 等多种父级 | 领域模型直接挂接不同父级 | 改动任务 FK、权限、缓存与证据面过大，不作首发前提 |

按方案 A，R7.3 落地 `POST /v1/research/prepare`：
1. 仅接受具名来源意图（`monitor` / `saved_query`）与已校验范围；匿名公开观察走公域接口，不调用此命令。
2. 由 `research` 编排、`projects` 拥有内部项目写入、`intelligence` 经公开入口提供目标解析，保持模块依赖无环。
3. 仅在用户明确“深入分析 / 保留发现”时携 `Idempotency-Key` 调用；仅当主体、范围与权限完全匹配时复用监测既有 `projectId`，绝不修改共享项目或扩大可见范围。
4. 缺承载时幂等创建主体归属的内部项目并返回 `projectId` 与规范化范围，后续全部复用现有 `l1`/`l2`/`tasks`/`result`/`evidence`，不新建第二套 `analysis_session` 或任务表。

---

## 6. 一次会话与授权边界

- 复用 `/v1/auth/session`、HttpOnly Cookie、同源写校验、登录/注册/MFA `202` 挑战与管理员 `step-up`，不另建研究账号或前端存 Token。
- 公开阅读与 `/auth/session` 并行；身份确认后再拉个人偏好与收藏，绝不把私有数据写入匿名公共缓存。
- 切账号/退出/401/403 立即执行：**取消在途请求与 Worker → 递增 `authGeneration` → 清空敏感 Query 缓存与阅读器/图表状态**；登录中仅保留匿名阅读锚点与草稿，不把旧账号私有草稿交给新账号，不自动重放付费动作。
- 套餐/capability 仅用于说明提示，不代替服务端鉴权；Machine Key 永不充当浏览器会话。

---

## 7. 根治 4 类 AI 前端顽疾的工程硬门禁（人机协作基线）

为杜绝传统 AI 前端开发常见的**审美机械、僵尸代码堆积、微调改不动空转 Token、脱离后端性能差**四大顽疾，`apps/web` 从第 1 天强制执行以下工程纪律：

| 顽疾 | 强制工程门禁（机器可执行，不靠口头提醒） |
|---|---|
| **1. 审美机械（AI Slop）** | 先固化 `DESIGN.md` + 唯一 `tokens.css`（OKLCH）+ 唯一 `viz/theme.ts`；先交付 `/__dev/sandbox` 视觉标尺页经 **Playwright 多视口真实截屏**由人机共同确认品味后，再铺业务页面；每个 UI 切片交付必附真实渲染截屏自检（含中文长标题、缺测、空态、失权态）。 |
| **2. 复杂度失控与僵尸代码** | 扁平 3 层切片目录；**每次提交必跑 `npx knip`（0 未用文件、0 未用导出、0 未用依赖）** + `tsc --noEmit` 严格模式；禁止单消费者过早抽象；将 Query Hook、纯图表 Option、视图组件分离，单文件保持小而清晰。 |
| **3. 微调改不动、狂烧 Token** | 开发态接入 **`react-grab`**（浏览器鼠标点选元素一键复制精确 `Component @ file:line` 发给 Agent，消灭盲搜）；关键区域标清晰 `data-slot` 语义属性；维护 ≤40 行 `apps/web/MAP.md` 索引；全站样式收口到 `tokens.css` 单一真源，绝不混写多层覆盖 CSS。 |
| **4. 自立门户与性能差** | 零手写重复 DTO（直引 `packages/contracts` 类型）；TanStack Query 为唯一服务端状态（零 Zustand 业务副本）；Playwright 测试内置 **网络请求数断言（首屏 ≤2 关键 API、零 per-row N+1）** 与 **`vite build` 包体体积检查**。 |

---

## 8. 部署与并发保护

- `apps/web` 独立安装、构建、类型检查与 Playwright 测试；根 `eslint.config.mjs` 显式忽略 `apps/web`，确保后端 `npm run check`、`test:postgres`、`smoke:compiled` 完全独立。
- `deploy/Caddyfile` 保持 `/api/*` 反代与 `no-store`，新增：hash 静态资产 `Cache-Control: public, max-age=31536000, immutable`；`index.html` 协商缓存；非 `/api/*` 且非缺失静态文件的 SPA fallback；严禁私有数据进入公共缓存或 OG 元信息。
- 图片懒加载、限制预解码，不建设可代理任意 URL 的开放图片代理。

---

## 9. 失败恢复与状态完整性

| 响应 / 状态 | 统一客户端行为 |
|---|---|
| `202`（洞察 / L3 任务） | 判别响应，主内容正常可读；仅在可见时按 `Retry-After` 有界续查 |
| `401` | 触发一次会话恢复引导；立即隐藏私有结果，纯公开阅读按 `publicRead` 继续 |
| `403 / 404` | 立即清掉对应摘要、计数与证据缓存，不留“过期离线预览” |
| `409`（`revision` / 计划变更 / `cursor_scope_changed`） | 保留安全输入，清晰展示差异并由用户重确认或重置分页，不静默覆盖 |
| `422` | 原位字段说明，绝不把无效范围静默回退为全量 |
| `429 / 503` / 断网 / 超时 | 纯读有限退避；付费与任务提交仅查原回执，绝不自动重发或换键 |

---

## 10. 测量预算与取舍实验

> **说明：** 以下为可执行起始预算与验证方法，不将未执行的预算写成已达成成绩。主验收看**全链路端到端 2–5 秒可用结果**（含排队、后端、传输、解析与绘制），同时报告吞吐、资源占用、数据完整性与恢复，不以单个接口毫秒数或 Lighthouse 分数替代。

| 预算项 | 起始验收目标 | 测量方式 |
|---|---|---|
| **阅读入口首屏 JS** | ≤ 200 KiB gzip（含 React / Router / Query / Base UI） | `vite build` 依赖体积报告，不含 ECharts |
| **监测/分析路由增量 JS** | ≤ 350 KiB gzip（含按需 ECharts Canvas + Vaul） | 路由懒加载分包报告 |
| **阅读首屏请求数** | 2 个关键并行 API（`/auth/session` + 主流）；翻页 1 个 | Playwright 网络监听断言，零 per-row N+1 |
| **单次列表/概览载荷** | 警戒线 ≤ 128 KiB 未压缩 | Resource Timing + 响应体核验 |
| **端到端可用结果** | 2–5 秒（冷/热缓存与首次外部采集分别记录） | 固定数据/并发下分段计时（排队/API/解析/绘制） |
| **交互响应与流畅度** | 本地视觉反馈 ≤ 100ms；INP ≤ 200ms、LCP ≤ 2.5s、CLS ≤ 0.1 | Playwright + Chrome Performance Trace（桌面与 4× 节流） |
| **长会话内存稳定性** | 约 5 页 × 30 条活跃投影；15–30 分钟阅读与 100 次详情往返不线性上涨 | 浏览器 Heap / DOM / 媒体节点前后基线对比 |
| **混合负载联验** | 纯阅读 vs +采集 vs +研究混合负载下客户端延迟 + 后端 PG 池/CPU/事件循环共同报告 | 隔离 PG16 固定种子数据联验 |
