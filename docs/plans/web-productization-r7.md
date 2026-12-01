# R7 · Web 前端产品化完整开发计划

> **状态：已锁定视觉方向、基线技术栈与联合切片计划（2026-12-01 更新）。** R7 是 Web 交付责任，消费已提交的 R5.A/B/C，并与后端剩余收口并行，**不等 R6 全部完成**。AI 行业情报（目录、同步、发现、审核）按[冻结规则](v2-reconstruction.md#ai-行业情报开发冻结)不新增专属前端。产品与视觉规格见[产品设计](client-product-design.md)，技术框架、字段补采与高并发调用规范见[技术架构](web-desktop-architecture.md)，选型依据见[参考研究](frontend-reference-research.md)。

---

## 1. 并行开发与隔离纪律

- **独立 `git worktree` 并行开发**：后端收尾与 R6 在 `main` 推进时，前端在独立 worktree（如 `/opt/datamonitor-rebuild-web`，分支 `feat/r7-web`）开发 `apps/web/`，隔离文件编辑；共享契约仍需协调。R5.B/C 已合入 `main`，从 `05b237e` 或其后继提交对齐，不再等待这两轮合入。
- **后端验证保持完全独立**：`apps/web` 自有 `package.json`、构建、类型、Knip 与 Playwright 验证；合入时在根 `eslint.config.mjs` 显式忽略 `apps/web`，不让后端 `npm run check` / `test:postgres` / `smoke:compiled` 依赖任何前端工具或浏览器。
- **联合切片职责**：前端消费端确需补齐的字段与契约（RSS 插图/时间、Stream 游标、收藏单真源、`planHash`/幂等、`research/prepare`）回到对应拥有者模块实施，不造 BFF，也不用前端假逻辑掩盖缺口。
- **R med 并行整备**：按[研究整备](research-readiness-rmed.md)联交供给解耦、字段/关系/观测→分析→DTO/证据贯通及准确覆盖/分母；后端解除名称名单耦合，不让 UI 重建平台事实。任务成功不显示为完整覆盖，样本窗口不显示为全网增长，未知桶不补零。R7.1 阅读不等待；R7.2/3 只等待其消费字段真实发布，不改变本页视觉/技术选型。

```text
已有实现：R1 (research) + R4 (阅读/洞察读模型) + R5.A (监测预览) + R5.B (采集恢复) + 211a045 (分析证据/50k) + 05b237e (R5.C 窗口/freshness/独立刷新)
后端剩余：结果授权、持久长任务、低消耗准入/契约、raw 保真及 R5.D；按消费风险补齐，不整轮返工
并行启动：R7.0 (隔离基座+视觉标尺) → R7.1 (RSS补采+公开阅读) → R7.2 (单输入监测+证据联动) → R7.3 (渐进分析) → R7.4/7.5 (联验与首发)
后置不阻塞：R6 (更复杂模型 / 深度关系图 / 带引用 AI 草稿 / 外部 Agent)
```

---

## 2. R7.0 · 隔离工程基座、防腐门禁与视觉标尺（先审品味再铺页面）

**目标：** 建立零腐烂前端基座，先用 1 个标尺页把视觉质感与动效手感定死，杜绝写完业务页才发现风格返工。

1. **初始化 `apps/web/`**：React 19 + TypeScript (strict + `noUncheckedIndexedAccess` + `noUnusedLocals`) + Vite 6 + React Router v7 + Tailwind CSS v4 (OKLCH) + Base UI + Vaul + TanStack Query v5 + Lucide + 按需模块化 ECharts + `motion/react` (`LazyMotion`)。
2. **建立防腐四件套**：
   - `apps/web/DESIGN.md` & `src/styles/tokens.css` & `src/styles/motion.ts`（锁定“Folo/Readwise + Coss/Base UI + Evidence.dev + OpenStatus/Dub.co”平衡基准，排除过软与过硬两端）；
   - `apps/web/knip.json`（零僵尸文件/导出/依赖硬门禁）；
   - `apps/web/MAP.md`（≤40 行活体索引）+ DEV 态 `react-grab` 点选坐标；
   - `src/api/client.ts`（统一同源 `/api/v1`、`AbortSignal`、`authGeneration`、`202/401/403/409/422/429` 判别，直引 `packages/contracts/src/*` 类型）。
3. **建立三层可视化底座**：`src/viz/theme.ts`（唯一软清 ECharts 主题）、`src/viz/registry.ts`、`<AnalysisCanvas>` 与原生 SVG 火花线/占比条。
4. **交付 DEV 标尺页 `/__dev/sandbox`**（仅 `import.meta.env.DEV` 编译，生产 0 字节）：同屏展示真实中文长标题/插图/无图阅读条目、带缺测断线的 ECharts 趋势图、可点击贡献拆解条与 Vaul 证据抽屉。

**停止条件：** `tsc --noEmit`、`knip`、`vite build`（首屏 ≤200 KiB gzip）全绿；Playwright 输出 `1440×900`、`1366×768`、`390×844` 真实截屏并通过人工品味验收。

---

## 3. R7.1 · 信息流字段补采与公开阅读完整贯穿

**前置联合字段补齐（小而准，直接提升信息流质量）：**
1. **RSS / Web 插图与时间补采（`src/connectors/web/sources.ts`）**：补齐普通 RSS/Atom 的 `<media:content>`、`<media:thumbnail>`、`<enclosure type="image/*">` 与正文有效首图提取（过滤追踪像素），补齐多格式时间解析与 Bilibili `row.pic`；`Media`/`FeedCard.media` 透出可选 `width`/`height`/`altText`，`FeedCard` 补充 `fetchedAt`。
2. **阅读流两处契约收敛**：收敛收藏为 `workspace/annotations` 单一真源（Feed 读同值）；在 `/v1/feed/stream` 补轻量续读游标与耗尽语义（落地前前端诚实遵守 120 上限并显示“本轮已看完”）。

**前端交付：**
- 公开阅读主壳：`推荐 / 关注 / 热门` + `资讯 / 讨论` 栏目切换，主内容流 `640–760px` 黄金行宽，适配 5 种 `cardLayout`，真实插图柔角呈现防 CLS、视频不自动播放。
- 栏目洞察侧栏：仅在展开/可见时请求 `/v1/content/stories/insights`，严格处理 `202 pending` 有界退避轮询，绝不阻塞基础阅读。
- 内容详情与讨论树：宽屏稳定侧页 / 窄屏独立页，支持深链接与 `contentId + 相对偏移` 锚点还原；按需拉取 `/content/:id/thread`，显式标注收录数 vs 平台报告数及 `contextMissing`。
- 单会话与反馈：`/auth/session` 与主流固定 **2 个并行请求**；登录/MFA `202`/会话管理流畅串联；曝光/停留有界批量上报（每批 ≤50）；切账号严格递增 `authGeneration` 清空敏感缓存。

**最少验收：** Playwright 贯穿“匿名浏览 → 切换栏目 → 202 洞察就绪 → 点开详情与评论 → 返回锚点 → 收藏/登录 → 退出清缓存”；网络断言首屏无 per-row N+1；长会话 100 次详情往返与 TanStack Virtual DOM/内存稳定；`knip` 0 僵尸代码。

---

## 4. R7.2 · 单输入监测创建、精确窗口图表与「证据焦点」联动

**前置对齐（R5.A/C 已提交，基线 `05b237e`）：**
- 直接消费 R5.A `POST /v1/intelligence/monitors/preview` 与 R5.C 落地的 `overview`/`posts` 显式 `from`/`to`、`freshness`、`metricSamples`；
- 联合补齐 `preview` 的短周期 `planHash`/存量估算及 `POST /monitors` 的 `Idempotency-Key` 与 `409` 差异重确认。

**前端交付：**
- **单输入新建监测**：单一输入框本地解析关键词 / `r/subreddit` / URL / `@handle` 为可编辑标签 → 调 `monitors/preview` 展示采集范围、`native/post_filter/unsupported` 能力、日资源估算与阻塞原因 → 明确确认后创建，默认收起高级过滤。
- **监测详情与证据联动**：顶部清晰区分运行态与最后有效入库时间；一句有口径变化结论 + 模块化 ECharts 主趋势图（缺测断线、未完成桶标记、拖拽本地预览 → 释放精准传 `from/to`）+ 按问题切换的紧凑拆解表（声量对比/平台社区/高频词/作者）+ 柔滑 Vaul 证据抽屉。
- **手动补充采集与状态恢复**：接入 `estimate` → `collect`（`Idempotency-Key`），遇 `429/503`/费用未知仅查回执绝不重放；`PATCH/DELETE` 严格带 `revision` 处理 `409`。

**最少验收：** 预览 0 副作用；区间选择与拆解行点击同步驱动「证据焦点」且 `scopeGeneration` 拦截晚到响应；图表与等价数据表键盘可达；监测路由增量包 ≤350 KiB gzip。

---

## 5. R7.3 · 无手工项目渐进分析与可追问结论

**前置联合契约：**
- 落地 `POST /v1/research/prepare`（按 `monitor` / `saved_query` 幂等准备内部项目），后续完全复用现有 `l1`/`l2`/`tasks`/`result`/`evidence`；按需补充 `/tasks` 的 `Idempotency-Key` 与 `/evidence` 词项筛选。

**前端交付：**
- 从监测页或已保存查询一键进入分析页（无手工建项目流程），继承精确时间窗与平台范围。
- 问题导向视图：`变化趋势 | 对象对比 | 词频与漂移 | 主题与情感`，消费 `AnalysisBlock` 的 `summaryText`/`methodology`/`coverage`、`L2WindowTermShift` 的 `beforeEvidenceIds`/`afterEvidenceIds` 与 L3 `inputLimits`。
- L3 异步建模（情感/主题）：提交 `202` 后轻状态轮询，支持离开页面继续阅读并回来恢复；结果、方法与同范围证据抽屉一致联动，支持“保留发现”与带口径导出。

**最少验收：** 固定数据集贯穿“监测 → 渐进分析 → 至少两个问题（如对比 + 词频/主题）→ 图/表切换 → 同范围证据与反例 → 保留重开”；权限撤销或切换账号时旧结果立即不可见。

---

## 6. R7.4 & R7.5 · 全链路精修、混合负载联验与首发交付

1. **视觉、无障碍与防腐回归（每个切片持续做，首发前全量复核）**：
   - `1440×900`、`1366×768`、`390×844`、`200%` 缩放全量 Playwright 截屏 + `axe-core` WCAG 2.2 AA 检查；
   - `knip` 0 死代码、`tsc` 0 错误、阅读首屏 ≤200 KiB gzip、分析增量 ≤350 KiB gzip；
   - `prefers-reduced-motion`、键盘完整走通主链路、长会话内存无持续增长。
2. **端到端 2–5 秒与混合负载联验**：
   - 隔离 PG16 固定种子数据下，分别验证纯阅读、叠加采集、叠加研究负载的端到端可用结果耗时（冷/热缓存分开记录）、后端池等待/CPU/RSS 与错误恢复。
3. **同源代理与独立构建发布**：
   - 更新 `deploy/Caddyfile`（hash 资产 `immutable`、`index.html` 协商缓存、非 `/api/*` SPA fallback、私有接口 `no-store`）；
   - 验证后端从干净安装独立通过 `npm run check`、`npm run test:postgres`、`npm run build && npm run smoke:compiled`；客户端独立构建与 E2E 全绿。
