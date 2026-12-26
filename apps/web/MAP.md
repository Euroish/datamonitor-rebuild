# Web 源码地图

路径相对 `apps/web`。运行时路由见 [router](src/app/router.tsx)，静态入口见 [Vite](vite.config.ts)，线上回退与代理核对 `main:deploy/Caddyfile`。

| 页面 | 从哪里开始查 |
|---|---|
| 公开首页与指南 | `editorial/atlas.ts`、`src/public.tsx`、[PublicSite](src/features/publication/PublicSite.tsx)、[ProductHome](src/features/publication/ProductHome.tsx) |
| 文档与账户 | [PublicationRoute](src/features/publication/PublicationRoute.tsx)、[Operations](src/features/publication/Operations.tsx) |
| `/read` 行情发现、`/feed` 信息流 | [ReadingPage](src/features/reading/ReadingPage.tsx) 组织路由切换，[MarketDiscoverWorkspace](src/features/reading/MarketDiscoverWorkspace.tsx) 与 [MarketScreenerTable](src/features/reading/MarketScreenerTable.tsx) 提供全市场社区行情筛查，`FeedListPane` 与 `ReaderPane` 承载信息流沉浸阅读 |
| 话题、社区、作者与旧链接 | `/topics` 进入[广场](src/features/reading/Plaza.tsx)，社区和作者由 [ReadingLibrary](src/features/reading/ReadingLibrary.tsx) 分派。社区详情见 [CommunityView](src/features/reading/CommunityView.tsx) 与 [CommunityAnalyticsGrid](src/features/reading/CommunityAnalyticsGrid.tsx)。`/topics/:slug` 由 [OpenTopicsPage](src/features/topics/OpenTopicsPage.tsx) 独立读取，`/topics/published` 跳转至 `/read`，`/stories` 跳转至 `/feed?mode=trending` |
| `/explore` | 统一研究工作台 [DiscoveryWorkspace](src/features/explore/DiscoveryWorkspace.tsx) 联立一阶库存时序与二阶多图流 [AnalysisStream](src/features/explore/AnalysisStream.tsx)，非阻塞联网核价见 [LiveExplore](src/features/explore/LiveExplore.tsx)，参数编排见 [ReportComposer](src/features/explore/ReportComposer.tsx)；独立入口 `/collect` 进入 [CollectionPage](src/features/explore/CollectionPage.tsx) |
| `/explore/runs/:id` | [ReportPage](src/features/explore/ReportPage.tsx) 与 [ReportRunWorkspace](src/features/explore/ReportRunWorkspace.tsx) 恢复任务与导出，[ReportResults](src/features/explore/ReportResults.tsx) 驱动证据核对，[reportModel](src/features/explore/reportModel.ts) 解释指标，[ReportPlot](src/features/explore/ReportPlot.tsx) 渲染多维图表 |
| `/monitors` | 自选观察列表与未读异动终端 [MonitorsPage](src/features/monitors/MonitorsPage.tsx)、[MonitorWatchlistOverview](src/features/monitors/MonitorWatchlistOverview.tsx)、[MonitorDetailCanvas](src/features/monitors/MonitorDetailCanvas.tsx)、[Tracking](src/features/monitors/Tracking.tsx) 与 `MonitorWizardDrawer` |

## 页面入口与数据范围

从 [AppShell](src/app/AppShell.tsx) 与 [WorkspaceDock](src/app/WorkspaceDock.tsx) 查五大工作区导航，三栏可拖拽终端容器见 [WorkspaceTerminalFrame](src/ui/WorkspaceTerminalFrame.tsx)，统一虚拟化证据核对栏见 [EvidenceRail](src/ui/EvidenceRail.tsx)。从 [CommandPalette](src/ui/CommandPalette.tsx) 查全局标的与研究跳转。路由定义可分享的对象和视图。改造顺序和验收见[交付计划第 6 节](../../docs/plans/product.md)。

## 平台改造切入点

- 社区详情：[CommunityView](src/features/reading/CommunityView.tsx) 按权限读取公开快照或授权报告。[CommunityUpdate](src/features/reading/CommunityUpdate.tsx) 预览报价。用户确认后，页面提交付费任务并查询回执。关注操作单独处理。
- 数据展示：[社区工具](src/features/community.ts) 负责名称归一和 UTC 日裁剪，[社区报告](src/features/reading/community.ts) 负责共同有帖日标签对标。`Originals` 按系列、实际范围、可见性与标签下钻。
- 社区广场：[Plaza](src/features/reading/Plaza.tsx) 展示社区入口。`ReadingLibrary` 处理社区名、链接和搜索。区分社区目录、已发布专题和历史提及。
- 讨论树：从 `ReadingPage` 的 `threadQuery` 到 `ReaderPane` 的评论切片。优先消费 `capped` 和 `contextMissing`。接入按分支分页后再替换整页展开。
- X 教程：从原帖详情、回复和引用关系构造作者串。原帖阅读与教程步骤共享定位器。专题使用 `ReportResults` 的证据路径。
- 采集中心：`CollectionPage` 展示来源、收录日、任务和批次。`Coverage` 读取 `/sources/coverage`。`PlanForm` 处理采集范围、报价和确认。跟踪设置见 `MonitorWizardDrawer`。

## 跨端联调

从 `src/api/client.ts` 查请求。再查 `queries.ts`、页面请求、响应类型和图表。用同一提交的 [共享契约](../../packages/contracts/src/)、注册路由和 OpenAPI 核对字段。

用同一范围核对 `/analytics/query`、`/analytics/runs/:id/results`、证据和导出。检查时间依据、计量单位、分母、缺测与来源权限。时序多面板入口见 [TvMultiPaneChart](src/viz/tv/TvMultiPaneChart.tsx) 与 [MicroSparkline](src/viz/tv/MicroSparkline.tsx)，结构与对比图表入口见 [EChartView](src/viz/EChartView.tsx)、[HorizontalRankBar](src/viz/charts/HorizontalRankBar.tsx)、[ContributionWaterfallChart](src/viz/charts/ContributionWaterfallChart.tsx)、[QuantileBandChart](src/viz/charts/QuantileBandChart.tsx)、[DivergingStanceChart](src/viz/charts/DivergingStanceChart.tsx)、[MatrixHeatmapChart](src/viz/charts/MatrixHeatmapChart.tsx)、[DumbbellChart](src/viz/charts/DumbbellChart.tsx) 与 [CoverageGanttStrip](src/viz/charts/CoverageGanttStrip.tsx)。
