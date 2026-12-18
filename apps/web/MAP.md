# Web 源码地图

路径相对 `apps/web`。运行时路由见 [router](src/app/router.tsx)，静态入口见 [Vite](vite.config.ts)，线上回退与代理核对 `main:deploy/Caddyfile`。

| 页面 | 从哪里开始查 |
|---|---|
| 公开首页与指南 | `editorial/atlas.ts`、`src/public.tsx`、[PublicSite](src/features/publication/PublicSite.tsx)、[ProductHome](src/features/publication/ProductHome.tsx) |
| 文档与账户 | [PublicationRoute](src/features/publication/PublicationRoute.tsx)、[Operations](src/features/publication/Operations.tsx) |
| `/read` 发现、`/feed` 信息流 | [ReadingPage](src/features/reading/ReadingPage.tsx) 组织范围与选文，`FeedListPane` 渲染候选，`ReaderPane` 读详情 |
| 故事、话题、社区、作者 | [ReadingLibrary](src/features/reading/ReadingLibrary.tsx)、[CommunityView](src/features/reading/CommunityView.tsx)；发布专题及详情走 [OpenTopicsPage](src/features/topics/OpenTopicsPage.tsx) |
| `/explore` | [ExplorePage](src/features/explore/ExplorePage.tsx) 组织范围，`ReportComposer` 选择模块；独立入口 `/collect` 进入 [CollectionPage](src/features/explore/CollectionPage.tsx) |
| `/explore/runs/:id` | [ReportPage](src/features/explore/ReportPage.tsx) 恢复任务与导出，`ReportResults` 组织结果与引文，[reportModel](src/features/explore/reportModel.ts) 解释指标，[ReportPlot](src/features/explore/ReportPlot.tsx) 负责图表及明细 |
| `/monitors` | [MonitorsPage](src/features/monitors/MonitorsPage.tsx)、`MonitorWizardDrawer`、`MonitorTrend` |

## 页面入口与数据范围

从 [AppShell](src/app/AppShell.tsx) 查主导航。从 [CommandPalette](src/ui/CommandPalette.tsx) 查搜索和快捷操作。路由定义可分享的对象和视图。页面请求使用当前登录身份。改造顺序和验收见[交付计划第 6 节](../../docs/plans/product.md)。

## 平台改造切入点

- 社区详情：[CommunityView](src/features/reading/CommunityView.tsx) 按权限读取公开快照或授权报告。[CommunityUpdate](src/features/reading/CommunityUpdate.tsx) 预览报价。用户确认后，页面提交付费任务并查询回执。关注操作单独处理。
- 数据展示：`community.ts` 处理输入归一、UTC 日裁剪和共同有帖日标签对标。`Originals` 按系列、实际范围、可见性与标签下钻。
- 社区广场：[Plaza](src/features/reading/Plaza.tsx) 展示社区入口。`ReadingLibrary` 处理社区名、链接和搜索。区分社区目录、已发布专题和历史提及。
- 讨论树：从 `ReadingPage` 的 `threadQuery` 到 `ReaderPane` 的评论切片。优先消费 `capped` 和 `contextMissing`。接入按分支分页后再替换整页展开。
- X 教程：从原帖详情、回复和引用关系构造作者串。原帖阅读与教程步骤共享定位器。专题使用 `ReportResults` 的证据路径。
- 采集中心：`CollectionPage` 展示来源、收录日、任务和批次。`Coverage` 读取 `/sources/coverage`。`PlanForm` 处理采集范围、报价和确认。跟踪设置见 `MonitorWizardDrawer`。

## 跨端联调

从 `src/api/client.ts` 查请求。再查 `queries.ts`、页面请求、响应类型和图表。用同一提交的 [共享契约](../../packages/contracts/src/)、注册路由和 OpenAPI 核对字段。

用同一范围核对 `/analytics/query`、`/analytics/runs/:id/results`、证据和导出。检查时间依据、计量单位、分母、缺测与来源权限。图形入口包括 [EditorialCharts](src/viz/EditorialCharts.tsx) 与 [EChartView](src/viz/EChartView.tsx)。
