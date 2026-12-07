# R7 · Web 产品化、设计规范与上线计划

> 历史归档（2026-12-06）：本文保留原阶段事实与方案。当前状态以 [状态页](../../status.md) 为准，后续开发按 [后端整合 V3](../../plans/backend-consolidation-v3.md) 执行。

**状态：Web 工程基座与三大核心工作区已在独立工作树 `feat/r7-web@3a645c6` 实现，尚未切入生产 Caddy 部署。本文件为 R7 产品设计、技术架构与上线切片的唯一现行计划。**

历史拆分文档（旧产品设计、旧技术架构、前端参考研究）已归档至[R5–R6 准备期归档](../r5-r6-prep/client-product-design.md)。桌面客户端暂缓，不作为本阶段前提。后端已部署能力见[当前状态](../../status.md)与[API 契约](../../contracts.md)。

## 1. 当前已实现基线（`feat/r7-web@3a645c6`）

前端代码位于独立工作树 `/opt/datamonitor-rebuild-web/apps/web`，代码级索引见其 `apps/web/MAP.md` 与 `apps/web/DESIGN.md`。

| 模块 | 当前已落地事实 | 与已部署 `main@99cad6a` 的差异 |
|---|---|---|
| **技术栈与门禁** | React 19、TypeScript strict、Vite 6、React Router v7、Tailwind v4、Base UI、Vaul、TanStack Query v5、TanStack Table v9、ECharts v6、Motion (`LazyMotion`)、cmdk、sonner、knip、Vitest、Playwright、DEV `react-grab`。 | 独立 `package.json` 与 `check` 门禁（`typecheck && knip && test && build && check:budget`），零污染后端。 |
| **视觉系统与主壳** | Warm Editorial Paper 暖纸色阶（`#F2EFEA`/`#FDFCFA`/`#F4F1EA`/`#1C1917`/`#C85A32`）；3 模式主 Dock（`阅读 \| 话题 \| 监测`）、可折叠左侧栏（`[`）、全局 `⌘K` 检索面板、按需认证与 `202` MFA 弹窗。 | 已定型为温润纸感基线，替代早期冷蓝白草案。 |
| **阅读、RSS 与翻译** | `/` 阅读页（0 KB ECharts），支持 16:9 封面/缩略图、`"有图"` 筛选、正文与讨论树 `/thread`、图片灯箱、阅读锚点恢复；RSS 订阅预览与 OPML 导入；全局中/原文切换与批量 `/v1/content/translations` 轮询。 | 待结合真实生产代理做全视口 Playwright 与长会话内存验收。 |
| **开放话题（R Open）** | `/topics` 与 `/topics/:slug`，支持免登录 7 天趋势图、社区筛选、标题检索、原文抽屉与按需登录后保存。 | 依赖运营在生产选定并上架首个获准公开主题。 |
| **监测与 R6 矩阵** | `/monitors`（懒加载 ECharts），支持趋势 KPI、单输入监测/无项目补采向导、监测级 R6 探索与共现矩阵（已传 `resultId` 与 `expectedFingerprint`）。 | 分支同步基线为 `main@7161345`，尚缺 `2ff017f`/`04a3234` 的 `identifyNeedExpressions` 与 `population` 复核契约，且尚缺生产非空监测器联验。 |

## 2. 锁定的产品交互与可视化规范

### 2.1 视觉定调与三大核心工作区

锁定 **Folo / Readwise 阅读质感 + Base UI / Coss UI 精密控件 + Evidence.dev 极简 ECharts 主题 + OpenStatus / Dub.co「主图 → 拆解 → 证据抽屉」联动**。明确排除冷硬 1px 工业网格风与过度果冻装饰风。

| 工作区 | 用户路径与核心规则 | 对应后端契约 |
|---|---|---|
| **阅读（`/`）** | `推荐 / 关注 / 热门` 与 `资讯 / 讨论`；640–760px 黄金行宽；明确标注 `publishedAt` 与 `fetchedAt` 区别；有图按原比例防 CLS，无图紧凑排版；视频不自动播放；栏目洞察仅在可见时请求 `202` 轮询，不阻塞主列表；退出详情按 `contentId + 相对偏移` 还原锚点。 | `/v1/feed/stream`、`/v1/feed/hot`、`/v1/content/stories*`、`/v1/content/:id`、`/thread`、`/v1/workspace/annotations`、`/v1/sources/subscriptions*`、`/v1/content/translations` |
| **开放话题（`/topics`）** | 匿名直达，无登录墙；展示近 7 天去重帖子趋势、社区拆解与主题内标题检索；空结果明确说明范围；点保存时按需触发登录并返回原筛选状态。 | `/v1/open/topics`、`/v1/open/topics/:slug`、`/v1/workspace/queries` |
| **监测与分析（`/monitors`）** | 单输入本地解析关键词 / `r/subreddit` / `@handle` / URL 为标签 → 调无副作用 `preview` 展示覆盖能力与日资源估算 → 显式确认创建；主趋势图 + 拆解表 + 右侧 Vaul 证据抽屉；一键进入探索、共现矩阵与异步深层分析，不要求手工建项目。 | `/v1/intelligence/monitors*`、`/v1/research/collection-plans/*`、`/v1/intelligence/monitors/:id/research/*` |

### 2.2 可视化语法与「证据焦点（Evidence Focus）」

- **按问题选渲染器：** 列表微趋势与占比条使用原生 SVG（0 KB 外部包）；主趋势图、热力矩阵与分面对比使用懒加载模块化 `echarts/core` Canvas（全站唯一 `viz/theme.ts`）。阅读首屏严禁加载 ECharts。
- **口径硬规则：** 缺测断线（`connectNulls: false`），绝不补零；未完成时间桶用虚线/徽标区分；跨平台互动分面展示，绝不混加 Reddit score 与 X likes；所有数字使用 `tabular-nums`；每张主图配键盘可达的等价 `DataTable` 切换。
- **证据焦点联动：** 点击时间桶、拆解行、矩阵单元格或简报结论时，图表选区、结论指标与右侧证据抽屉同步聚焦（本地反馈 `<= 100ms`）；所有请求携带 `scopeGeneration`，直接丢弃晚到旧响应；加载新证据期间旧列表显式降饱和并提示，绝不张冠李戴。

## 3. 技术架构、运行时契约与防腐门禁

### 3.1 服务端优先与客户端状态约束

- **零 BFF / 零客户端业务库：** 浏览器仅通过同源 `/api/v1` 访问后端；不引入 IndexedDB/SQLite 业务副本，不引入 Redux/Zustand 复制服务端实体列表。
- **零手写 DTO 漂移：** `src/api/contracts.ts` 仅使用 `import type` 直引 `packages/contracts/src/*`，不拉入任何后端运行时依赖。
- **单一服务端缓存：** TanStack Query v5 管理全部服务端数据；所有查询消费 `AbortSignal`；切换账号或退出时递增 `authGeneration` 立即清空私有缓存；长列表启用虚拟滚动与 `maxPages` 上界；重分析查询受 `HeavyQueryGate <= 2` 并发门控。

### 3.2 统一 HTTP 状态处理

| 状态码 / 场景 | 客户端行为 |
|---|---|
| `202`（洞察 / MFA / 异步分析） | 判别具体语义：MFA 展示认证挑战不轮询；洞察与分析任务在页面可见时按 `Retry-After` 退避轮询，`document.hidden` 自动暂停，不锁屏。 |
| `401` | 引导按需重新登录；立即隐藏私有数据，公开阅读继续。 |
| `403` / `404` | 立即清除对应摘要、计数与证据缓存，不留过期预览。 |
| `409`（`revision` / 指纹变更 / 游标失效） | 保留安全草稿，提示差异由用户确认或重置分页，不静默覆盖。 |
| `422` | 原位字段错误说明，绝不把无效范围回退为全量。 |
| `429` / `503` / 超时 / 断网 | 纯读有限退避；付费采集与异步任务提交仅复用原 `Idempotency-Key` 查回执，绝不自动盲目重发。 |

### 3.3 根治 AI 前端退化的四项机器门禁

1. **视觉真源门禁：** 所有色阶、圆角、阴影与弹簧参数收口在 `src/styles/tokens.css`、`src/ui/MotionShell.tsx` 与 `src/viz/theme.ts`；UI 变更必须附多视口真实截屏自检（含中文长标题、缺测、空态、失权态）。
2. **零死代码门禁：** 每次提交必须通过 `npm run typecheck && npm run knip && npm run test`（0 未使用文件、0 未使用导出、0 未使用依赖）。
3. **精准定位门禁：** 维护 `<= 40` 行 `apps/web/MAP.md` 与 `data-slot` 语义标记；DEV 模式启用 `react-grab` 直达 `Component @ file:line`（生产构建 0 字节）。
4. **路由隔离与网络断言：** `scripts/check-bundle-budget.mjs` 强制验证 ECharts 不泄漏进阅读首屏；Playwright 断言阅读首屏 `<= 2` 个关键并行 API（`/auth/session` + 主流）且零 per-row N+1 请求。

## 4. 上线切片交付计划（R7.1 → R7.4）

### R7.1 · 同步 R6.0（`main@99cad6a`）契约与去演示回退

1. 将 `feat/r7-web` 同步至已部署 R6.0 基线 `main@99cad6a`（包含 `04a3234` 契约），通过 `@contracts/research` 直接消费 `identifyNeedExpressions` 与 `review.population`（`co_mentions | need_expressions`）。不恢复已下线的项目 L1/L2 接口。
2. 在 `R6DiscoveryMatrixView` 补齐需求表达线索开关、上下文摘录展示及分集合人工判断切换。
3. 核查全部 API hook：非 DEV 模式下严禁请求失败后静默回退至演示数据，严格区分网络错误、空范围与 DEV 预览态。

**退出条件：** `apps/web` `npm run check` 全绿；单测覆盖 `resultId`、`expectedFingerprint`、`409/410` 与 `identifyNeedExpressions` 请求/响应分支。

---

### R7.2 · 真实监测器与 R Open 首题全链路联验

1. 对接 R6.1 在生产建立的真实存量监测器，验证趋势图、窗口选择、探索、矩阵、需求线索与证据抽屉全链路无报错。
2. 运营选定 1 个获准公开主题后，端到端验收 `/topics` 匿名访问、7 天趋势、社区筛选、标题检索与登录保存闭环。
3. 执行多视口（`1440×900`、`1366×768`、`390×844`、`200%` 缩放）Playwright 截屏、`axe-core` WCAG 2.2 AA、键盘全流程、`prefers-reduced-motion` 与 100 次详情往返内存回归。

**退出条件：** 多视口无布局溢出、无阻塞级无障碍违规、首屏零 N+1 请求、长会话 DOM/内存无持续上涨。

---

### R7.3 · 接入 R6 好奇心探索与需求痛点工作区（随 R6.1–R6.2 迭代）

1. **同一监测/搜索入口提供双视角切换（共享同一底层结果，零重复请求）：**
   - **探索结论视角：** 输入任意感兴趣话题或从阅读流一键进入 → 秒看存量四块结论卡（发生了什么 / 共鸣与争议原声 / 关联延伸词与社区外链 / 独立作者可信度）→ 存量不足时同页一键预览并触发按需补采，点词/点社区即可继续下一跳探索。
   - **需求痛点视角：** 展示五大需求分桶（替代/求推荐/流程卡点/定价摩擦/对比）、Monroe Log-Odds 未知痛点与新兴词榜、高争议/高收藏需求雷达、评论区高频替代品外链与受众社区，支持一键带入 `mention-matrix` 深挖及触发监测器异步情感/NMF 主题任务。
   - 所有图表、结论卡与分桶行统一通过「证据焦点」联动右侧原文与评论上下文抽屉。冷启动先展示轻量统计与异步进度；只有通过重验的有效结果可秒显。争议与负向线索不自动标记为反方立场。
2. 随 R6.2 接入一键导出高密度痛点/探索证据包；若后端开启可选 `pain_point_synthesis` 开关，在同一工作区增量展示归并后的痛点需求榜、竞品弱点矩阵与带逐句引用的直接回答简报，并显式呈现 `totalScopedCount`、`selectedCount`、`uniqueAuthorCount`、`droppedUngroundedCount` 与实际费用。

**退出条件：** 固定数据集贯穿“输入好奇话题 → 秒看存量四块结论 → 按需预览/补采 → 切换痛点分桶与未知痛点榜 → 点图查评论上下文与原文 → 导出证据包（及可选简报）→ 切号清缓存”。

---

### R7.4 · 单套部署 Caddy 上线切流与混合负载联验

1. 更新 `deploy/Caddyfile` 与发布构建流程：hash 静态资产设为 `Cache-Control: public, max-age=31536000, immutable`，`index.html` 协商缓存，非 `/api/*` SPA fallback，`/api/*` 保持 `no-store`；严禁私有内容进入公共缓存。
2. 在隔离 PG16 固定种子数据上联验纯阅读、叠加采集、叠加研究负载的端到端耗时（目标 2–5 秒可用结果，冷/热缓存分别记录）及后端连接池/CPU/RSS。
3. 确认后端独立流水线（`npm run check`、`npm run test:postgres`、`npm run build && npm run smoke:compiled`）完全不依赖 `apps/web`。

**退出条件：** 生产唯一部署 `siftline-production` 经公网 HTTPS 正常提供 Web 与 `/api/v1`；回退方案保留旧代理与旧镜像并验证可用。
