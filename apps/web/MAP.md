# Openfield Web 实现与迁移地图 · RFrontend

2026-12-08：RF1 已发布到生产。`editorial/atlas.ts` 预渲染 `PublicSite`；首页与工作区共用标识、控件及设计变量；`app.html` 承载阅读等工作区；`src/features/publication/PublicationRoute.tsx` 承载文档、账户及邮件确认页。下表保留迁移前基线与分阶段目标。

基线：`feat/r7-web@b9e8e7c`。跨仓接口真源见 `main:docs/contracts.md`，总方案与 S11 F–I 验收见 `main:docs/plans/rfrontend.md`，视觉与图表规范见 [DESIGN](DESIGN.md)。所有请求经同源 `/api/v1`。

## 1. 源码切入点映射（相对 `apps/web`）

| 基线文件 | 当前职责 | RFrontend 目标切入点（RF1–RF4） |
|---|---|---|
| `vite.config.ts`、`index.html`、`main:deploy/Caddyfile` | 单 HTML 入口 + 全路径 `try_files /index.html` 软 404 | **RF1** 拆 Vite 多入口：构建期预渲染 `/`、`/guides/community-research`、`/methodology`、`/404.html` + `sitemap.xml`/`robots.txt`；独立 `app.html` 承载工作区 SPA；Caddyfile 精确分流并返回真实 HTTP 404 |
| `src/app/{router,AppShell,AppContextSidebar,AuthSessionProvider}.tsx`、`src/ui/{MotionShell,CommandPalette,FloatingGuide}.tsx` | 4 模式路由、导航与重复帮助；`MotionShell` 误用 `domAnimation` | **RF1** 升级 `MotionShell` 为异步 `domMax` + `LayoutGroup`；公开页与工作区 5 入口 Dock 分壳；品牌统一 `Openfield`；清退 `FloatingGuide`；扩展路由至完整蓝图 |
| `src/features/auth/{AuthDialog,RegistrationForm,Turnstile}.tsx` | 会话注册与两步验证码 | **RF1** 随 `GET /auth/session` 三态适配入口；新增 `AccountConfirmPage`（`/account/confirm` 消费 `#purpose=reset\|verify&token=` 并立即擦除 hash）；登录后返回原条目/草稿；同步主线 `email-provider.ts` 为 `Openfield` |
| `src/features/topics/OpenTopicsPage.tsx` + 新增 `features/docs/` | 公开话题与示例 | **RF1** 复用公开投影（撤稿失效就绪前 `noindex`）；新增 `/docs[/:slug]` 消费 `GET /v1/docs`（含授权 PDF） |
| `src/features/reading/*`、`features/translation/*`、`features/subscriptions/*` | Feed、详情、评论、译文、RSS/OPML | **RF2** 频道与热门解耦（显 `effectiveWindow`）；接入热点故事 `/content/stories[/insights]`；持久分段翻译原位替换；保留签名轮次游标、返回锚点与 `annotations` revision 保护 |
| 新增 `features/communities/`、`features/authors/` | 尚无独立页面 | **RF2** 消费 `/intelligence/communities[/:subreddit]`（`@tanstack/react-virtual` 渲染 1,601+ 社区与 90 天图）与 `/intelligence/authors[/:platform/:handle]` |
| `src/api/{contracts,client,queries,queryClient,researchApi}.ts` | 旧 research/monitor API 与缓存 | **RF2–3** 按主线 `packages/contracts/src/analytics*.ts` 做 `type-only` 导入；补齐 `authGeneration` 瞬清、稳定 `Idempotency-Key`、`HeavyQueryGate <= 2`、`AbortSignal` 与隐藏页暂停轮询 |
| `src/features/explore/*`、`src/viz/{EChartView,theme,registry,charts/*}`、`src/ui/DataTable.tsx` | 旧 preview/discovery 与单栏壳 | **RF2** 接 `explore/overview` 30 社区脉冲、Omnibox 意图芯片、可视化布尔积木与 `POST /analytics/query`；**RF3** 接入可拖拽三栏（`react-resizable-panels`）、Focus/Grid/Report 视图、七模块专属图/表/检视器、`/explore/runs/:id`、`partial` 渐进展示、UTF-16 证据栏与流式导出 |
| `src/features/monitors/*` + 新增 `features/{projects,account,admin}/` | 监测、向导与旧同步矩阵 | **RF3** 对比迁入探索台并清退 `R6DiscoveryMatrixView`；**RF4** 拆分“存量关注 / 定时采集 / 补采预览与 `supplementBatchId` 归因”，补齐 `/projects`（项目/批次/配方）、`/account`（会话/MFA/配额回执）与隔离 `/admin`（含 `admin_mfa` 对账） |

## 2. 四个切换期高发工程陷阱

1. **同名图形，计量错位**：`viz/charts/matrixChart.ts` 旧文案硬写“篇帖子”；V3 `comparison.data.cells[].unit` 为 `sentence` 或 `document`，必须严格映射为“同句共现 N 次 / N 条内容”。`EChartView` 点击不得依赖 `dataIndex`，改从结果数据集取稳定节点键与服务端 `evidenceRef`。
2. **`LazyMotion` 与 `layoutId` 错配**：基线 `AppShell`、`MonitorsPage`、`FeedListPane` 已用 `layoutId`，但 `MotionShell` 传了 `domAnimation`。工作区 SPA 必须异步加载 `domMax` 并在容器外包裹 `LayoutGroup`。
3. **邮件链接 404 与同一输入三种提交**：后端 `email-provider.ts` 发出的验证/重置链接指向 `/account/confirm`，开启 Caddy 真实 404 前必须先挂该路由；`parseMonitorPrompt.ts` 仅共享纯意图解析，确认后按需分别构建 `analytics/query`、`analytics/runs` 或 `monitors/preview`，绝不把监测默认 provider 混入分析 Scope。
4. **僵尸功能躲过 Knip**：`api/researchApi.ts → ExplorePage / R6DiscoveryMatrixView → viz/registry.ts` 若仍有死路由或隐藏开关引用，Knip 不会报错。须在对应 RF 切片内整批删除 `FloatingGuide`、`demoFixtures`、`demoMetrics`、`r6DemoFixtures`、`R6DiscoveryMatrixView`、`R6EvidenceDrawer` 与旧同步研究调用，并以 `npm run check` + 按钮网络录屏双重验收。

## 3. 目标路由迁移与分流表

| 路径 | 交付方式与索引 | 兼容与行为要点 |
|---|---|---|
| `/`、`/guides/community-research`、`/methodology` | 构建期静态 HTML（`index`） | 公开问题图册与指南；`/?item=…`、`/?mode=…` 302/跳转至 `/read` 保参数 |
| `/topics`、`/topics/:slug`、`/docs`、`/docs/:slug` | `/app.html` SPA（动态只读） | 公开话题接入撤稿缓存失效前 `noindex`；未知或撤稿 slug 返回 404 态 |
| `/read`、`/explore`、`/explore/runs/:id` | `/app.html` SPA（`noindex`） | 阅读器、探索台与可恢复运行页；兼容 `/explore?monitorId=…` |
| `/communities[/:subreddit]`、`/authors/:platform/:handle` | `/app.html` SPA（`noindex`） | 1,601+ 授权社区目录与跨平台作者档案；一键带入 `Scope` |
| `/monitors[/:id]`、`/projects[/:id]` | `/app.html` SPA（`noindex`） | 持续监测/补采回执、研究项目/批次/已保存查询与配方 |
| `/account`、`/account/confirm`、`/admin` | `/app.html` SPA（`noindex`） | 个人会话/MFA/配额、邮件验证与改密落地页、Owner/Admin 隔离运营区 |
| 其余任意路径 | 静态 `/404.html`（HTTP `404`） | 真实 404 状态码，杜绝软 404 |
