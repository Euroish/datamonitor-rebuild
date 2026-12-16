# Web 源码地图

路径相对 `apps/web`。运行时路由见 [router](src/app/router.tsx)，静态入口见 [Vite](vite.config.ts)，线上回退与代理核对 `main:deploy/Caddyfile`。

| 页面 | 从哪里开始查 |
|---|---|
| 公开首页与指南 | `editorial/atlas.ts`、`src/public.tsx`、[PublicSite](src/features/publication/PublicSite.tsx)、[ProductHome](src/features/publication/ProductHome.tsx) |
| 文档与账户 | [PublicationRoute](src/features/publication/PublicationRoute.tsx)、[Operations](src/features/publication/Operations.tsx) |
| `/read` | [ReadingPage](src/features/reading/ReadingPage.tsx) 组织范围与选文，`FeedListPane` 渲染候选，`ReaderPane` 读详情 |
| 故事、话题、社区、作者 | [ReadingLibrary](src/features/reading/ReadingLibrary.tsx)、[CommunityView](src/features/reading/CommunityView.tsx)；发布专题及详情走 [OpenTopicsPage](src/features/topics/OpenTopicsPage.tsx) |
| `/explore` | [ExplorePage](src/features/explore/ExplorePage.tsx) 组织范围，`ReportComposer` 选择模块；`?view=collect` 进入 [CollectionPage](src/features/explore/CollectionPage.tsx) |
| `/explore/runs/:id` | [ReportPage](src/features/explore/ReportPage.tsx) 恢复任务与导出，`ReportResults` 组织结果与引文，[reportModel](src/features/explore/reportModel.ts) 解释指标，[ReportPlot](src/features/explore/ReportPlot.tsx) 负责图表及明细 |
| `/monitors` | [MonitorsPage](src/features/monitors/MonitorsPage.tsx)、`MonitorWizardDrawer`、`MonitorTrend` |

## 需求入口与视图编排（待实施）

广场、阅读、社区、分析、对比和跟踪均有直接入口。路由表达对象、范围和视图。跨页保留选择与焦点。实时取数由服务端按对象与动作发起。页面订阅各自需要的区块。高级范围预览、任务管理和冻结报告继续独立可用。

## 平台改造切入点（待实施）

- 社区情报：`CommunityView.tsx` 目前先请求 `?window=`。登录后遇到 `public_snapshot_audience` 再请求 `?days=`。目标是匿名继续读公开投影，登录直接读适用的授权详情，后续接入按主体缓存的快照。
- 数据展示：即时详情 `Stored` 目前只取趋势。按主线 `docs/contracts.md` 消费摘要、标签、UTC 热力、头部作者和热帖。拆分发帖与评论系列。按选中系列改变明细的 `kind`，并把日期范围裁到原始窗口。查询键加入系列、实际时间边界、版本和权限。
- 社区广场：从 `ReadingLibrary` 与 `CommunityView` 进入。社区目录、上架专题和历史提及分开处理。
- 讨论树：从 `ReadingPage` 的 `threadQuery` 到 `ReaderPane` 的评论切片。优先消费 `capped` 和 `contextMissing`。接入按分支分页后再替换整页展开。
- X 教程：从原帖详情、回复和引用关系构造作者串。原帖阅读与教程步骤共享定位器。专题使用 `ReportResults` 的证据路径。
- 高级采集：`CollectionPage` 保留人工任务、回执与批次管理。普通研究在结果页就地确认额外费用。`MonitorWizardDrawer` 保留高级配置；一键跟踪直接继承研究条件。

## 跨端联调

按 `src/api/client.ts` → `queries.ts` / 页面请求 → `contracts.ts` 与页面结果类型 → 图表和明细追踪字段。主线 `packages/contracts/src`、实际路由与 OpenAPI 定义服务端行为。两个分支同路径的类型可能处于不同版本。

用同一范围核对 `/analytics/query`、`/analytics/runs/:id/results`、证据和导出。检查时间依据、计量单位、分母、缺测与来源权限。图形入口包括 [EditorialCharts](src/viz/EditorialCharts.tsx) 与 [EChartView](src/viz/EChartView.tsx)。
