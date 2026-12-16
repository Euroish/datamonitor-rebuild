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

## 跨端联调

按 `src/api/client.ts` → `queries.ts` / 页面请求 → `contracts.ts` 与页面结果类型 → 图表和明细追踪字段。主线 `packages/contracts/src`、实际路由与 OpenAPI 定义服务端行为。两个分支同路径的类型可能处于不同版本。

用同一范围核对 `/analytics/query`、`/analytics/runs/:id/results`、证据和导出。检查时间依据、计量单位、分母、缺测与来源权限。图形入口包括 [EditorialCharts](src/viz/EditorialCharts.tsx) 与 [EChartView](src/viz/EChartView.tsx)。
