# RFrontend：Openfield 开放式研究前端总设计（含 S11 消费验收）

**RF1 已发布修订：** 首页以产品预览取代单篇图册封面。阅读、探索、监测三个场景可切换或连播；指南继续保留公开案例。工作区与公开页共享 React 组件和设计变量。


**阶段设计，待实施。** Openfield 后端 V3（S01–S09 及 S10 主体链路）已承担重型 SQL 聚合、分层抽样、七模块深度分析、预计算快照与持久翻译。RFrontend 阶段的目标是把单薄的 R7 产品壳升级为**开放自由、视觉考究、交互灵活、全程可溯源、零僵尸代码**的现代化研究前端：

- **公开入口（问题图册）**回答初访者“这里能看什么、能做什么、数据怎么算”；
- **阅读器（边注阅读器）**让用户在资讯、社区讨论与热点故事间连贯阅读并原位译文、收藏、附注；
- **分析工作台（对照制图台）**把完整后端能力转化为低门槛意图输入、可编排多视图分析、逐句原文钻取与持续监测闭环。

三处传递同一个授权研究范围（`Scope`）。原 S11 的 F–I 验收包完整并入本阶段切片，不再单独排期。[V3 总方案](backend-consolidation-v3.md)继续维护后端架构与 S10 生产门禁；线上运行快照见[当前状态](../status.md)；独立 Web 工作树 `apps/web/DESIGN.md` 与 `apps/web/MAP.md` 分别维护视觉交互规范与源码级迁移地图。

---

## 当前交付：修复生产阅读、话题与监测（2026-12-09 已发布）

本节已联合发布。第 1–8 节保留后续设计。本节替换旧设计中的社区入口、默认热门频道和监测占比口径。后端按 [RSource&Show](./r-source-and-show.md) 提供正文状态、社区目录和采集准入结果。Web 由独立工作树构建并发布。

| 路径 | Web 动作 | 生产验收 |
|---|---|---|
| 今日阅读 | 正文栏打开时，按当前文章 ID 请求 `/content/:id`。等待时显示加载状态。摘要详情显示“摘要”和原站链接。 | 首屏自动选中和手动选中同一长文时，两者显示相同末段。用后端交接表中的 Quanta 导语核对摘要标识。 |
| 热门讨论 | 默认请求 `/feed/stream?mode=hot&channelScope=social&lens=discussion&window=7d`。将版本发布留在更新列表。分别标注平台回复数和已收录回复数。 | 从侧栏进入后核对请求参数。打开有平台回复且站内回复为零的 Bluesky 原帖，页面显示两个计数及原帖链接。 |
| 热点故事 | 跨平台请求 `/content/stories?view=hot&crossSource=true`。每组展示一个事件标题、一篇可读主报道及独立出处。折叠相关报道。剔除仅含 `Comments` 的占位摘要。合格组少时按实际数量展示。 | 点开主报道可读正文。点开另一独立出处可核对同一事件。 |
| 话题 | 将社区目录移到“话题”。保留原社区深链。一个 subreddit 对应一个详情页。复用示例话题的趋势图、日期筛选和原帖列表。使用当前身份的真实数据。授权社区快照未就绪时，读取该社区同窗口的存量原帖。 | 从目录打开两个不同社区。核对 URL、标题和原帖归属。匿名用户只看到发布白名单允许的字段。 |
| 监测 | 按选定窗口读取 V3 快照。用同一主题结果计算占比并标明分母。点击主题时传该节点的 `evidenceRef`。无结果时显示空态。等待时显示加载状态。分别显示监测开关、自动派发资格、手动预览及阻断原因。 | 用 30 社区监测核对快照窗口、分母和证据。占比为空时不显示高频词百分比；加载时不显示示例数值。缺报价时禁用采集按钮并显示原因。 |

五条路径已通过生产浏览器验收。页面、请求参数、返回记录 ID 与生产版本见[状态页](../status.md)。本轮核心修复完成。后续功能按原计划单独排期。

## 1. 基线诊断、产品原则与参考取舍

### 1.1 现有基线（`feat/r7-web@b9e8e7c`）与源码级缺口

以下诊断全部来自 `apps/web` 与 `main` 源码核对，后端契约以[数据与 API 契约](../contracts.md)、[Scope 契约](../../packages/contracts/src/analytics-scope.ts)、[运行参数](../../packages/contracts/src/analytics.ts)及实际 OpenAPI 为准：

| 现场（源码基线） | 用户与工程问题 | RFrontend 架构决定 |
|---|---|---|
| `index.html` 仅固定 `<title>` 与空 `#root`；`deploy/Caddyfile` 对全部路径 `try_files {path} /index.html` | 搜索来访者看到空壳且无公开介绍；未知路径返回 200 软 404 | 构建期输出静态 HTML 公开页（`/`、`/guides/*`、`/methodology`、`/404.html`），独立输出工作区 SPA（`/app.html`），Caddyfile 精确分流并返回真实 HTTP 404 |
| `AppContextSidebar`、`FloatingGuide`、`CommandPalette` 各自宣传同一能力；正文存在“零 LLM / 零幻觉 / 秒看 / R6 / SIFTLINE”等泄露词 | 界面机械且不正式，读三套引导才找到按钮 | 统一品牌为 **Openfield**；清理全部实现话术；侧栏只放当前上下文对象，命令面板找动作，帮助就地解释当前选择 |
| `MotionShell.tsx` 使用 `LazyMotion(domAnimation, strict)`，但 `AppShell` / `MonitorsPage` / `FeedListPane` 已使用 `layoutId` | `layoutId` 共享元素动画在 `domAnimation` 下缺失布局能力，交互生硬 | 静态公开页保轻（按需增强），工作区 SPA 异步加载 `domMax` + `LayoutGroup`，打通流畅的共享元素与分栏过渡 |
| `src/modules/access/email-provider.ts` 发出的密码重置/邮箱验证链接指向 `/account/confirm#purpose=...&token=...`，且邮件主题正文仍硬编码 `SIFTLINE` | Web 路由未挂载 `/account/confirm`，开启真实 404 后重置与验证链接将失效；邮件品牌不统一 | RF1 补齐 `/account/confirm` 落地页与全套账户流程，同步主线 `email-provider.ts` 与仓外 `AUTH_EMAIL_FROM` 为 **Openfield** |
| `ReadingPage` 将 Hot 硬锁为 social 频道；`ExplorePage` 要求先输入长问题并调用旧 research；`R6DiscoveryMatrixView` 固定写“篇帖子” | 资讯读者的热门流错位；分析入口门槛高；旧同步矩阵与 V3 七模块割裂且单位写错 | 频道与排序解耦并纳入热点故事（Stories）；探索台以 30 社区脉冲与可选问题起手，全面消费 V3 七模块并按 `unit` 区分“句 / 条内容” |
| 后端已就绪的社区目录（1,601+）、作者档案、产品文档 `/v1/docs`、项目与批次、配额回执与管理对账在前端缺席或无清晰落点 | 后端能力闲置，或旧代码与新契约并存滋生僵尸路径 | 建立完整 URL 与功能归属，全量消费可行后端接口，按切片同步清退旧 DTO、旧图表构造器与无消费者代码 |

### 1.2 六大产品原则到界面机制的映射

| 产品原则 | 在 Openfield 前端的具体落点 |
|---|---|
| **1. 数据准确且全面** | 全量消费预计算快照、即时六维聚合与七大深度分析模块；明确分离“范围总体 / 文本样本 / 补采归因 / 平台原生评论数”；零值写 `0`、缺测写“暂无数据”、未知覆盖直写“全网覆盖率未知” |
| **2. 开放、操作逻辑简单** | 零登录可完整体验公开图册、指南、方法与授权公开阅读；Omnibox 一句话意图拆解为可编辑芯片；“看原文（沿用快照）”与“按此条件筛选（新范围）”语义绝不混淆 |
| **3. 灵活动态** | 告别固定死板单栏：支持可拖拽分栏（Scope / Canvas / Evidence）、Focus / 联动 Grid / 叙事 Report 三种视图切换、七模块自由勾选组合、异步完成即渲染（`partial` 渐进揭示）与四层物理动效 |
| **4. 现代化、容易读取** | 保留 Warm Editorial Paper 纸墨美学与柿色信号点缀；公开页大胆叙事排版，阅读页 32–40 汉字舒朗行宽，分析台紧凑表头与等宽数字；彻底消灭提示词泄露与工程黑话 |
| **5. 有深度的分析** | 七模块各配专属交互可视化（时序刷选与异动标注、多维交叉分面、NMF 主题演进流、分句立场正负堆叠、MMR 痛点卡片与期望/约束/替代方案、对象×属性矩阵与特征词哑铃图、UTF-16 高亮原文流） |
| **6. 自定义程度高** | 统一 `Scope` 编辑器覆盖全库/30 社区/单多社区/监测/项目/来源/批次/平台/作者/64 节点布尔表达式/90 天自定义窗口/时间依据/原生互动门槛/情绪意图；模块参数与抽样预算由 `GET /analytics/modules` 动态驱动 |

### 1.3 外部高质量研究与分析产品取舍

| 参考产品与核心机制 | 在 Openfield 的吸收方式 | 明确取舍 |
|---|---|---|
| [Our World in Data · Explorers](https://ourworldindata.org/explorers)：以“研究对象 + 可探索问题”组织公开目录 | 公开首页与指南用具体问题目录开篇，不卖抽象概念 | Openfield 每个结论再加可核验的社区原句与出处日期 |
| [Google Trends](https://support.google.com/trends/answer/4359550)：图表旁原位增减对比对象 | 探索台顶部 Scope 条与对比模块支持一键加对象、加社区 | 拒绝无分母相对指数；保留真实收录计数、分母与绝对窗口 |
| [Datawrapper](https://www.datawrapper.de/docs/how-to-write-good-alternative-descriptions-for-your-data-visualization)：标题直说发现 + 严谨图注 + 辅助描述 | 每幅主图自带数据驱动的动态摘要句、单位题注、同值可排序表格 | 表格行与图点共用稳定节点键，均可直接打开原文证据 |
| [Google Search Central · JS SEO](https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics)：区分抓取、渲染与索引 | 有限的公开编选页构建期输出完整 HTML 与 `<a href>`，私有工作台独立 SPA 交付 | 不为私有交互页引入重型 SSR 进程 |
| 开源 [Metabase · Drill-through](https://www.metabase.com/docs/latest/questions/visualizations/drill-through)：聚合值直钻明细 | 点日期/主题/痛点/矩阵格先看“查看这组原文”；无引用时动作明确叫“按此条件筛选” | 原文严格来自该节点服务端 `evidenceRef`；不偷换快照 |
| 开源 [Grafana · Panel Inspector](https://grafana.com/docs/grafana/latest/panels-visualizations/panel-inspector/)：图旁检视数据、统计与元信息 | 每张分析卡自带“数据与出处”检视器（同值表、总体/样本、计算时间、方法版本、导出） | 默认只展示窗口、单位与分母；技术元信息折叠按需展开且受权限约束 |
| 商业 [Tableau · Filter Actions](https://help.tableau.com/current/pro/desktop/en-us/actions_filter.htm)：区分悬停预览、选中联动与清除复原 | 悬停只做局部提示；点击只更新相邻证据栏或高亮联动；“在此范围继续分析”才新建草稿 | 一处选择不篡改全局时间窗、不触发付费采集、不抢夺阅读焦点 |
| 现代研究工作台 **Observable / Evidence.dev / Linear**：可组合透镜、渐进式文档化报告、高速命令面板 | 采用可拖拽分栏 + Focus/Grid/Report 视图 + `⌘K` 全局直达 + 异步模块逐个就绪即展示 | 暂不做任意像素自由拖拽画布与全屏关系星图；用配方保存、可恢复运行与排序对比表达同等洞察 |

---

## 2. 信息架构与完整路由蓝图

全站严格区分**公开编选静态页（可索引 HTML）**、**受控公开动态页**与**认证工作区 SPA（`noindex`）**，所有后端可行能力均有清晰归属，不留孤儿页面：

| 分区 | 目标 URL | 渲染与索引策略 | 定位与核心动作 |
|---|---|---|---|
| **公开入口** | `/` | 构建期静态 HTML + 轻量交互岛；`index` | **Openfield 问题图册首页**：回答“能看什么 / 能做什么”，含交互式编选案例、四问题探索条、30 社区覆盖概览；主链接“阅读示例研究”，次链接“直接进入阅读”；`/?item=…`、`/?mode=…` 兼容重定向至 `/read` |
| **公开指南** | `/guides/community-research`（可扩展 `/guides/:slug`） | 构建期静态 HTML；`index` | **案例式研究指南**：用完整真实例子演练“选社区 → 读变化 → 核原句”；支持“用我的范围试试”带入 `/explore` 可编辑草稿 |
| **方法透明** | `/methodology` | 构建期静态 HTML；`index` | **数据覆盖与计量说明**：用同一案例讲清收录量、平台评论数、有效文本、分层样本、补采归因、时间依据与缺测规则 |
| **公开话题** | `/topics`、`/topics/:slug` | 动态只读 SPA；未接入撤稿缓存联动前 `noindex`，接入白名单与撤稿失效后开放 `index` | 仅展示已上架且满足公开白名单的专题；详情按“问题 → 日趋势 → 公开条目 → 相邻问题”排布；空目录时自然引导至编选指南与探索台 |
| **产品文档** | `/docs`、`/docs/:slug` | 消费 `GET /v1/docs[/:slug][/file]` 动态渲染（含授权 PDF 预览/下载）；仅公开条款/说明按需开放索引 | 承载产品说明、服务条款、更新公告；与静态 SEO 指南互链 |
| **阅读器** | `/read`（兼容旧 `/?item=…`、`/?mode=…`） | 工作区 SPA；`noindex` | **边注阅读器**：顶部分流「资讯 / 讨论 / 热点故事（Stories）」，次级选「推荐 / 热门 / 关注 / 收藏」；原位持久译文、评论树边注、RSS/OPML 订阅抽屉、一键转入探索 |
| **分析工作台** | `/explore`、`/explore?monitorId=…` | 工作区 SPA；`noindex` | **对照制图台**：空态展示 30 社区基线脉冲墙与 3 个引导入口；粘顶范围条 + Omnibox 意图栏 + 七模块自由组合 + 实时即时计数 + 历史运行列表 |
| **运行报告** | `/explore/runs/:id` | 工作区 SPA；`noindex`，重载强验权 | **可恢复独立分析报告页**：承载已提交/运行中/部分成功/已完成的七模块组合结果、逐模块重试、原文钻取与 JSON/Markdown 流式导出 |
| **社区全景** | `/communities`、`/communities/:subreddit` | 工作区 SPA；`noindex` | 消费 `GET /v1/intelligence/communities[/:subreddit]`：1,601+ 授权存量社区搜索与虚拟滚动目录、采集状态标识、单社区 7/30/90 天预计算图表、一键“保存社区关注”或“带入探索台” |
| **作者档案** | `/authors/:platform/:handle`（同步支持探索/阅读内快速抽屉） | 工作区 SPA；`noindex` | 消费 `GET /v1/intelligence/authors[/:platform/:handle]`：查看跨平台追踪作者的收录时间线、活跃社区与代表内容，可一键作为作者条件加入 `Scope` |
| **持续监测** | `/monitors`、`/monitors/:id` | 工作区 SPA；`noindex` | 严格区分“保存社区关注（绑定存量，默认关闭采集）”与“启用定时采集 / 主动补采”；独立补采预估抽屉、费用与未决回执区 |
| **我的研究** | `/projects`、`/projects/:id` | 工作区 SPA；`noindex` | 聚合“已保存查询（`workspace/queries`）”、“研究项目（`projects`）”、“我的批次（`batches`）”与历史运行；支持项目概览、批次整理/移动、Fork 派生与受控发布 |
| **账户与确认** | `/account`、`/account/confirm` | 工作区 SPA；`noindex` | `/account` 管理个人资料、活跃会话撤销、改密、MFA、个人配额与当日采集用量（`/quotas/summary`）及采集任务历史；`/account/confirm` 承接邮件链接 `#purpose=reset\|verify&token=…` |
| **运营管理** | `/admin`（仅 Owner/Admin 路由守卫可见） | 工作区 SPA；`noindex` | 与大众阅读彻底分区：来源与预算管理、套餐/个人配额覆盖、用户与邀请码管理、付费异常回执人工对账（`reconcile` + `admin_mfa`）、产品文档发布与审计日志 |
| **兜底错误** | 任意未匹配路径 | 静态 `/404.html`，真实 HTTP `404` | Openfield 风格引导页，提供返回首页、进入阅读与进入探索的清晰链接 |

**导航分工红线**：
- **公开页顶栏**：品牌标识 `Openfield` + 三项主导航「示例研究 / 数据方法 / 进入阅读」+ 右侧按会话动态切换的账号按钮。
- **工作区导航**：左侧窄 Dock（桌面 64px / 移动底栏）仅保留 5 个一级目的地「阅读 / 探索 / 社区 / 监测 / 研究」，底部收口「`⌘K` 快捷面板 / 账户与配额 / （仅管理员）运营区」；上下文侧栏只展示当前页面对象的目录、筛选或历史，**不再出现独立浮动教学弹窗 `FloatingGuide`**。

---

## 3. 公开入口、混合交付架构（SSG + SPA）、SEO 与账户闭环

### 3.1 统一品牌范围（Openfield）

RF1 将全部用户可见品牌统一为 **Openfield**（中英文均保持该拼写）：
- 页面 `<title>` 规范：`页面主题 · Openfield`（首页：`Openfield · 从一个问题读到一条原文`）；
- 分享卡（OG/Twitter）站点名、账号弹窗（`登录 Openfield` / `创建 Openfield 账号`）、帮助页、动态文档页与导出报告标题统一使用 `Openfield`；
- **主线联动同步**：更新 `src/modules/access/email-provider.ts` 中注册/验证/重置三类邮件的主题与正文中的 `SIFTLINE` 为 `Openfield`，同步更新服务器仓外 `/etc/siftline-production/app.env` 的 `AUTH_EMAIL_FROM` 展示名；
- **技术标识保持原样**：部署目录与服务名 `siftline-production`、包名、localStorage 迁移键及导出完成协议标记 `<!-- siftline-evidence-export:complete -->` 沿用现状，避免无意义破坏性变更。

### 3.2 混合交付架构（Vite 多入口静态预渲染 + Caddyfile 精确分流）

沿用单机唯一部署（Caddy 静态服务 `/srv/web` + 同源 `/api/*` 反向代理至 API），**不引入额外常驻 Node SSR 进程**（保护宿主 3.8 GiB 内存预算）：

1. **Vite 多入口构建与构建期预渲染**：
   - `index.html`、`guides/community-research/index.html`、`methodology/index.html`、`404.html` 在 `vite build` 阶段由受版本管理的**公开编选稿（构建期编译，0 运行时 Markdown 解析器）**预渲染为完整语义 HTML，内含 H1、正文、带日期与出处的静态图/SVG 与普通 `<a href>` 链接；客户端挂载轻量交互岛增强日期切换与引线动画，禁用 JS 仍可完整读完案例。
   - 独立输出 `app.html` 作为全部工作区与动态路由的 SPA 入口，首屏只拉取当前路由 chunk；公开首页 **严禁** 下载 ECharts 重型模块或发起轮询。
   - 构建期自动生成 `/sitemap.xml`（仅收录规范公开 URL：`/`、`/guides/community-research`、`/methodology`）与 `/robots.txt`（屏蔽 `/read`、`/explore`、`/monitors`、`/projects`、`/account`、`/admin`、`/api/`）。
2. **Caddyfile 精确路由与真实 404（同步更新 `deploy/Caddyfile`）**：
   - `/assets/*`：`Cache-Control: public, max-age=31536000, immutable`；
   - 旧根深链兼容：当请求路径为 `/` 且查询串含 `item=` 或 `mode=` 时，返回 `302` 跳转至 `/read?{query}`，兼顾老书签与无 JS 访客；
   - 静态公开页（`/`、`/guides/*`、`/methodology`）：按 `try_files {path} {path}/index.html` 命中静态文件，`Cache-Control: no-cache`；未命中则落入真实 HTTP `404`；
   - 工作区 SPA 前缀（`/read*`、`/explore*`、`/communities*`、`/authors*`、`/monitors*`、`/projects*`、`/account*`、`/admin*`）：`rewrite * /app.html`，附加 `Cache-Control: no-cache` 与 `X-Robots-Tag: noindex, nofollow`；
   - `/topics*`、`/docs*`：落入 `/app.html`；话题页在后端未补齐实时公开白名单与撤稿缓存失效前附加 `X-Robots-Tag: noindex`，接入后再按白名单放开索引；
   - 其余任意未知路径：返回 **HTTP 404** 并输出静态 `/404.html`。
3. **结构化元数据与数据隔离**：
   - 每个公开页生成独立 `title`、`description`、`canonical`、OG/Twitter 卡片（构建期静态封面图）与 JSON-LD（首页 `WebSite`、指南 `Article`/`HowTo`、方法页 `WebPage`）。
   - 公开构建流水线 **零接触** 生产数据库、私有 ID、用户会话或后台截图；搜索条件、演示切换、个人运行、证据引用与登录回跳地址均不进入索引或分享卡。

### 3.3 邮箱注册、找回密码与邮箱验证完整闭环

复用并补齐 `AuthSessionProvider`、`AuthDialog`、`RegistrationForm`、`Turnstile`，新增 **`AccountConfirmPage`（`/account/confirm`）**。前端界面完全由 `GET /api/v1/auth/session` 实时响应驱动（不写死生产开关假设；发信与生产配置步骤见[生产运行手册](production-readiness.md)）：

| 会话能力组合（`GET /auth/session`） | 公开页与工作区账号入口呈现 |
|---|---|
| `turnstileSiteKey` 存在 且 `publicRegistration=true` | 主入口「登录 / 注册 Openfield」；注册表单将邀请码折叠为“有邀请码？（选填）” |
| `turnstileSiteKey` 存在 且 `publicRegistration=false` | 入口「登录 / 邀请码注册」；展开注册时显式要求邀请码 |
| `turnstileSiteKey` 缺失 | 仅展示「已有账号登录 / 继续阅读」；隐藏依赖发信的注册与重置入口 |

**完整操作闭环与安全边界**：
1. **发起注册**：邮箱 + Cloudflare Turnstile 验证 → `POST /auth/email/register/start { email, proof, invite? }`。收到 `202 { accepted: true, challengeId }` 即进入验证码步，统一展示中性文案“请求已受理，请检查收件箱与垃圾邮件”，**严禁**按邮箱是否已占用或邀请码是否有效区分提示。
2. **验证码与建号**：6 位数字验证码使用单个 `<input inputMode="numeric" autoComplete="one-time-code">`（支持整段粘贴、系统自动填充与前导零保留），密码框兼容密码管理器。提交 `POST /auth/email/register/finish { challengeId, code, password }`；前端清晰提示 15 分钟有效、最多 5 次尝试、重发冷却 120 秒（重发需重新完成 Turnstile 并替换内存 `challengeId`）。错误分层：`422` 就地提示核对验证码或重新验证；`429` 按等待提示限流；`start 503` 留在第一步供稍后重试。
3. **另行登录与原事续接**：建号成功后平滑切至预填邮箱的登录态 → `POST /auth/login`（按需无缝进入 MFA 挑战）→ 刷新会话并重验当前对象权限 → 自动回到触发登录前的站内条目或分析草稿，展示显式确认按钮（如“保存这篇”或“运行所选分析”），**绝不在登录后静默触发写操作或扣费**。
4. **重置密码与邮箱验证（`/account/confirm`）**：前端解析 `window.location.hash` 中的 `purpose`（`reset` / `verify`）与 `token`，解析后立即调用 `history.replaceState` 擦除 URL hash 防止泄露到历史记录或 Referer：`purpose=verify` 展示确认按钮调用 `POST /auth/email/verify/finish`；`purpose=reset` 展示新密码表单调用 `POST /auth/email/reset/finish`，完成后跳转预填登录。`challengeId`、验证码、密码、`proof`、`token` 仅存组件内存，卸载即清空。

---

## 4. 视觉系统、中/重型现代交互与灵活动态布局

### 4.1 三种表面与模式分级（按场景释放设计张力）

放弃“全站统一灰白后台风”，按表面使命分级设计（详规见 Web 工作树 `apps/web/DESIGN.md`）：

| 表面与模式 | 视觉气质与版面张力 | 核心交互亮点 |
|---|---|---|
| **公开问题图册**（Persuade + Experience） | **大胆、叙事、有呼吸感**：暖纸底 `#F2EFEA` 与正文纸 `#FDFCFA` 形成出版物层次；大字号中文衬线标题 + 宽留白 + 非对称 Bento/双页构图 | **滚动联动叙事时间带（Scrollytelling）**：随滚动/点击日期，SVG 贝塞尔牵引线平滑连接时间峰点与页边真原句；内嵌“四问题 live 预览条”让访客 5 秒理解产品全貌 |
| **边注阅读器**（Read） | **安静、克制、零打扰**：正文行宽锁定 32–40 汉字；移除正文区浮动遮挡；列表只呈标题、来源、时间、内容类型与热点标识 | 桌面可调双栏（列表 + 正文 + 页边注）；评论树与原位分段译文就地展开；选中正文任意词直接浮出轻量动作“以此词探索”或“查看此社区 30 天” |
| **对照制图台**（Operate） | **高密度、高自由、高度可控**：允许紧凑数据密度与多模块并列；所有数字对齐等宽数字，单位进列头，异常与选区用柿色 `#C85A32` 聚焦 | 可拖拽三栏工作台 + Focus/Grid/Report 视图切换 + ECharts 多图时间轴同步准星（`echarts.connect`）+ 图/表/证据三向联动 + 异步模块完成即揭示 |

### 4.2 色彩、字体排印与响应式四档断点

- **视觉资产延续与扩展**：保留 `tokens.css` 的 Warm Editorial Paper 主体系（`#F2EFEA` 暖纸底、`#F8F6F2` 画布、`#FDFCFA` 纸面、`#1C1917` 主墨、`#C85A32` 柿色主选区、`#2557D6` 钴蓝对照、`#0F766E` 正向青、`#6D4AFF` 主题紫、`#C26D1C` 警示琥珀）。RFrontend 为数据可视化增补：
  - **暖色阶顺序热力色带**（色盲友好，从浅暖沙 `#F5EDE6` 到深柿褐 `#9A3412`），严格区分 `null`（斜线底纹 + 虚框）、`0`（极浅中性底 + 数字 `0`）与 `>0`；
  - **未结束时间桶斜线填充**（Canvas pattern / SVG hatch），让用户一眼分辨“进行中的当天”与“已完成统计桶”。
- **中文衬线防退化策略**：公开页大标题不依赖易在 Windows 退化为锯齿宋体的裸 `serif`，而是构建期按公开页标题字集裁剪 **Source Han Serif SC / Noto Serif SC WOFF2 子集**（或自托管轻量显示子集），正文与分析台沿用 `"Inter Variable" + 系统中文无衬线` 并在数值列强制 `font-variant-numeric: tabular-nums`。
- **首版主题范围**：RFrontend V1 全力把 Warm Editorial Paper 浅色出版质感打磨到极致，不交付半成品暗色模式。
- **响应式四档断点**：
  - `< 640px`（手机）：单列推进，阅读一页一文，分析按“范围摘要 → 图/表切换 → Vaul 半屏/全屏证据抽屉（顶部常驻‘返回 12 月 7 日’）”流转；
  - `640–1024px`（平板）：隐藏固定侧栏改为抽屉，分析台采用“主图在上 + 底部证据预览条（点开展开全文）”；
  - `1024–1440px`（标准桌面）：64px 左侧 Dock + 主分析画布 + 按需滑出式右侧证据栏；
  - `>= 1440px`（宽屏工作台）：支持三栏并列可拖拽（Scope/模块栏 | 主画布 | 常驻证据与检视栏），Grid 视图允许两列模块并排对比。

### 4.3 灵活动态工作台布局（自由编排，拒绝机械死板）

在“死板竖排页面”与“脆性自由拖拽仪表盘”之间取最优解——**可编排多透镜工作台**：
1. **可调分栏持久化**：引入轻量可访问分栏原语（`react-resizable-panels`），阅读双栏与探索三栏支持鼠标/键盘拖拽调宽、一键折叠与双点击复位，布局偏好按断点存入 `localStorage`。
2. **三种自由切换的工作区视图**：
   - **聚焦视图（Focus）**：单一主模块大画幅展示 + 右侧完整原文证据流并排深挖；
   - **对比网格（Grid）**：2–4 个已勾选模块分屏并列，时序类图表（`trends`、`sentiment.trend`、`topics.timeSeries`）通过 `echarts.connect` 共享时间轴垂直准星；
   - **叙事报告（Report）**：按“范围与覆盖摘要 → 核心发现 → 分模块图表与代表引文”线性排版，所见即导出预览，一键下载 Markdown 或 JSON 证据包。
3. **一键研究配方（Research Lenses）与自由拼装**：顶部模块栏支持任意增删 7 个模块芯片，同时提供 4 套可二次修改的起手配方——「脉冲扫描（trends + facets）」、「痛点深挖（pain_points + sentiment + evidence）」、「对象对决（comparison + sentiment 立场 + evidence）」、「全景深研（全部七模块）」。

### 4.4 四层动效编排与 `LazyMotion(domMax)` 修复

后端已承担重计算，前端可以把适度算力投入到**表达因果关系与空间连续性**的现代动效（全部遵循 GPU 合成属性与 `prefers-reduced-motion` 全局降级）：

| 动效层级 | 引擎与时长参数 | 适用场景 | 严禁场景 |
|---|---|---|---|
| **L1 微触感** | 纯 CSS（`80–140ms`，`--sift-ease-out`） | 按钮按压回弹、筹码悬停高亮、焦点环、表格行激活 | 不在大量列表项上加复杂 JS listener |
| **L2 共享元素 FLIP** | Motion `domMax` + `LayoutGroup`（`SPRING_SNAPPY` `420/34`） | Dock 激活胶囊、Tab 下划线、Omnibox 意图芯片增删重排、图/表视图切换 | 跨不相关统计总体切换时不做数字滚动变形 |
| **L3 证据牵引与抽屉** | Motion + Vaul 吸附点（`[0.45, 0.92]`）+ SVG 路径（`200–280ms`） | 公开图册日期→引文 SVG 牵引线、分析台选中节点后右侧证据栏顺滑挤入、移动端手势抽屉 | 阅读正文、验证码输入与已展开原句在后台刷新时保持绝对静止 |
| **L4 异步流水线渐进揭示** | `AnimatePresence` 柔和淡入位移（`180ms`） | 七模块异步运行进度条逐模块就绪即渲染（如 `trends`/`facets` 1 秒先亮，`topics` 随后无跳动补位） | 禁止无意义的全局骨架屏反复闪烁 |

**架构修复**：工作区 SPA 根部 `MotionShell` 将 `<LazyMotion features={domAnimation} strict>` 升级为**异步加载 `domMax`**（`features={() => import("motion/react").then((m) => m.domMax)}`），彻底修复当前 `AppShell`、`MonitorsPage`、`FeedListPane` 中 3 处已存在的 `layoutId` 失效隐患；公开静态首页保持轻量，仅交互岛按需加载。

### 4.5 技术栈评估与精准增量

充分复用现有成熟栈（React 19、React Router 7、Vite 6、Tailwind 4、Motion 14、ECharts 6.1、TanStack Query 5 & Table 9、Base UI 1.9、Vaul 1.1、cmdk 1.1、Sonner 2、Lucide），仅按真实瓶颈评估引入三项小体量高回报依赖：
- `react-resizable-panels`（~5 KiB gzip）：工作台与阅读器无障碍可调分栏；
- `@tanstack/react-virtual`（~4 KiB gzip）：1,601+ 社区目录、高基数分面与长证据流 60fps 虚拟滚动；
- 构建期 Markdown 编译（仅 devDependency，0 运行时开销）+ 运行时动态 `/v1/docs` 安全渲染（严格白名单 sanitize，防 XSS）。

---

## 5. 开放探索体验：降低输入门槛、激发好奇心与七模块可视化

### 5.1 回答“能看什么 / 能做什么 / 想做什么 / 可以做什么”

1. **首页“四问题即时探索条”**：在公开首页直接以 4 个可点击问题切入，每次点击原位切换真实图形与可溯源原句：
   - **能看什么** → 展示覆盖的多平台讨论脉络与 30 个定向社区示例；
   - **哪里在变化** → 展示带异动标注的时序图与当日触发讨论；
   - **大家卡在哪** → 展示按频次去重后的痛点簇与第一手原话；
   - **谁更好用** → 展示两对象共现矩阵与正负立场分句。
2. **探索台零空白起手（30 社区脉冲墙）**：进入 `/explore` 尚未输入任何条件时，立即消费 `GET /v1/explore/overview`（<1s 预计算快照）呈现 30 社区近 7/30 天活跃度与增速脉冲卡片 + 三个引导式起手卡（“哪里讨论增多了？”、“大家遇到了哪些问题？”、“两个对象有何不同？”），点任意社区秒开常规图表，无需等待重任务。
3. **全站无缝上下文跃迁（任意节点三选一）**：
   - 在阅读页读到帖子/评论/故事 → 一键“查看此社区近 30 天”、“划词查相关讨论”、“查看该作者全部收录”；
   - 在分析台点击任意图点/主题/痛点/分面/矩阵格 → 弹出清晰分流动作：① **查看这组原文**（冻结快照 `evidenceRef`） ② **按此条件继续下钻**（生成细化 Scope 草稿） ③ **加入对象对比组**（一键填入 `comparison` 的 Group A/B）。

### 5.2 Omnibox 自然意图拆解、可视化布尔积木与提交前预检

让普通用户“随手一打就能用”，让专业用户“每个参数都能精准拧”：

1. **一句话起手 + 实时意图芯片条**：
   - 共享并抽离 `parseMonitorPrompt.ts` 的纯解析能力（不把监测的 provider 默认值污染到分析 Scope），按确定性顺序解析：**显式控件选择 → 当前阅读上下文 → 可辨识语法（`r/社区`、`A vs B`、`@作者`、`"精确短语"`、`AND/OR/NOT`、`7天/30天/90天`、意图提示词如“痛点/情绪/对比”）→ 待确认关键词**；
   - 输入框下方实时生成**可逐个点击修改/删除的意图芯片**与自然语言复述条（“在 `r/LocalLLaMA` · 近 30 天（按发布时间）· 匹配 `vLLM OR SGLang` · 准备运行 对比 + 痛点”），遇到 `@name` 歧义时先展示实际平台候选再锁定作者，遇到整句未识别文本时保留为关键词草稿并提供两个结构化解释供点选。
2. **展开式可视化布尔积木与完整高级范围**：
   - 基础层常驻：社区（支持搜索 1,601+ 授权社区或选 `baseline30` / 全授权库）、关键词、7/30/90 天；
   - 高级层一键展开：可视化布尔积木（对应 `QueryExpression` 最多 64 叶/8 层，支持 `title`/`body` 字段限定）、来源与批次（`sourceIds` / `batchIds`）、平台、作者、内容类型（帖/评/文章）、语言、外链域名、原生互动门槛（`minScore`/`minLikes`/`minNativeComments` + `metricMissing` 包含/排除开关）、情绪/意图筛选（自动绑定 `classificationVersion`）、自定义绝对 UTC 窗口（最长 90 天）及时间依据（`published` / `collected` / `published_at_or_first_seen`）。
   - **语义红线**：显式清空表示“空选”；“全部获准内容”是独立明确按钮；草稿编辑与当前结果并存，打字与点选只改草稿，绝不静默提交重任务。
3. **提交前即时计数与约束预检条（Pre-flight Bar）**：
   - 草稿变化且用户确认预览时，走 `POST /v1/analytics/query`（`execution: "instant"`）秒回精确总体（帖/评/文章分布）与预估执行层标识（`预计算秒读` / `即时聚合` / `后台异步分析`）；
   - **主动防踩坑提示（对应真实后端红线）**：
     - 当 `scope.filters` 含情绪/意图且即时查询返回 `409 feature_pending` 时，解释“需先补齐文本特征”，提供一键转异步提交；
     - 当 `comparison` 的 `sampleLimit × groups × attributes` 逼近 `2,000,000` 上限时实时标红并建议缩减样本或属性；
     - 当选择 `coverage: "all"` 且命中总体超 `10,000` 条（或估算超 16 MiB）时，前置提示并建议切换分层抽样（默认 5,000，可调 20..20,000）；
     - 当用户已有 5 个活动分析运行（并发上限）时，直接展示运行队列并允许取消闲置任务，避免盲目触发 `429`。

### 5.3 阅读体验与跨表面连续性

#### RF2 起点：生产现状（2026-12-08）

RF1 已发布。`/read` 和 `/explore` 仍使用旧工作区的请求逻辑。下表把 Web 源码行为与当日生产匿名接口抽查分开记录。Web 路径均相对独立工作树的 `apps/web/src/`；接口字段以主线 [Feed 契约](../../packages/contracts/src/feed.ts) 为准。

| 入口 | 现在实际发生什么 | 对应切片 |
|---|---|---|
| 今日阅读 | `features/reading/ReadingPage.tsx` 默认选「全部」，请求 `mode=foryou&channelScope=all&includeNews=true`。首批 20 条实测为 12 条 Web、8 条 Reddit。「文章」取 `info`，服务端按 Web 平台筛选；其中 `primary` 标记阅读策略，来源仍可包含视频频道。社媒候选可独立读取：近 30 天 `social` 首批 40 条含 31 条 Reddit、9 条 X。 | RF2.1：将 RSS 来源归属与社媒平台分开判定。 |
| 游戏来源集中 | 近 7 天 `info + primary` 一轮有 471 个候选。首批 40 条中，YouTube · IGN 15 条、Eurogamer 3 条、YouTube · GameSpot 1 条，合计 19 条。[排序实现](../../src/modules/feed/ranking.ts) 在最近三条均为同一平台时排斥该平台；纯 Web 池中所有剩余候选都会触发此条件，回退逻辑只优先避开上一条的来源。 | RF2.2：在单平台频道内继续打散出版方和主题。 |
| 热门 → 文章 | `ReadingPage.tsx` 把热门固定为 `channelScope=social`，调用 `/feed/stream?mode=hot`；再选「文章」只在返回的社媒卡中筛 `info`，因此显示空。另查 `/feed/hot?channelScope=info&limit=40`，生产返回 40 条、`totalCount=108`、`effectiveWindow=72h`。`FeedListPane.tsx` 还把今日推荐固定标为「近 72 小时」，实际推荐默认窗口为 7 天。 | RF2.1：热门接独立榜单，时间标签读实际响应。 |
| 连续阅读 | `api/queries.ts` 的 `feedStreamQueryOptions` 首次取 20 条，通常每次续取 16 条，把累计 ID 放进 `excludeIds`。累计到 120 个唯一 ID 就停。Web 的 `packages/contracts/src/feed.ts` 缺少 `meta.nextCursor` 等轮次字段；后端推荐接口每页最多 40 条，续同一轮用 `cursor`，末页返回 `nextCursor=null`。热门另用 `nextOffset`，请求 `offset` 最大为 300。 | RF2.3：按两种接口各自的结束信号和分页边界连续加载。 |
| 探索工作台 | `features/explore/ExplorePage.tsx` 经 `api/researchApi.ts` 走 `/research/discovery/preview` 和 `/research/tasks`；监测对比仍读取旧 `research/mention-matrix`。首页示例已读 `/explore/overview`，工作台自身尚未接入这套概览与 `/analytics/query` 即时分面。 | RF2.4：先对齐范围、单位、窗口与原文入口；异步七模块归 RF3。 |

**已有入口与剩余缺口（Web 源码核对）：**

- **来源与订阅。** `RssSubscriptionsDrawer.tsx` 已支持 RSS/Atom 预览、个人订阅管理及 OPML 逐源导入。「今日阅读」另有自己的候选查询。当前 Feed 的 `platform` 接受 `web / reddit / x / bluesky`，生产请求 `platform=rss` 返回 HTTP 400。RF2 保留订阅入口，在服务端按采集来源选 RSS 文章；`/feed/hot` 现有查询也需补齐该筛选，才能沿用同一文章池。
- **译文与稍后读。** `useContentTranslations.ts` 已按可见条目读取译文、按片段提交任务并轮询；`useFavorite.ts` 已读写 `/workspace/annotations/:id`，提交时带 `revision` 并保留笔记，遇到 409 会重读。RF2 接着验逐段原译切换与笔记冲突时保留编辑草稿。
- **从正文返回。** `/read?item=<id>` 已能直达正文。`ReadingPage.tsx` 把频道与选中项放在组件状态；现有深链只定位条目。`app/router.tsx` 尚未注册社区目录、社区详情或作者路由。RF2 需将频道、轮次和段落位置一并恢复，并接入目录与故事视图。
- **空列表与示例。** 真实列表为空、请求成功且读者主动选择示例时，`ReadingPage.tsx` 才显示 `DEMO_READING_ITEMS`。热门切到文章出现空列表，应修请求与筛选；接口错误继续展示错误态。

#### RF2 交付顺序（待实施）

**先交付两条能连续读的推荐流，再扩工作台。** 「今日阅读」直接露出「RSS 文章」和「社媒精选」两个入口，每个频道独立选择「推荐 / 热门」。订阅与稍后读保留为个人入口；热点故事随后接入。

| 切片 | 改动与验收 |
|---|---|
| RF2.1 频道与接口 | 按主线 `packages/contracts/src/feed.ts` 更新 Web DTO。RSS 候选须来自已授权 RSS/Atom 来源且属于主阅读内容；当前 `channelScope=info` 只限定 Web 平台，`readerPolicy=primary` 只限定阅读策略，服务端需核对来源归属。更新日志、链接目录、视频目录另列。社媒候选限 Reddit / X / Bluesky。推荐使用 `/feed/stream`；热门使用 `/feed/hot` 的 `items[].card`、`nextOffset`、`effectiveWindow`。切频道就换请求和缓存键；页面不再拿社媒响应筛文章。 |
| RF2.2 推荐质量 | RSS 按时效、正文可读性、来源质量和兴趣排序，同一故事合并，限制单一出版方及主题在首屏的份额。社媒按平台内互动基线、讨论质量、时效和兴趣排序，打散作者与社区。冷启动用多主题内容，明确关注游戏的读者可继续看游戏。候选不足时有序放宽单项约束；尤其要修正现有排序在连续三条同平台后触发整体降级的问题。 |
| RF2.3 连续供给 | 推荐每页 40 条，接近列表底部就用 `meta.nextCursor` 续同一轮；用服务端轮次结束信号替代 Web 的 120 条截断。热门依 `nextOffset` 翻页，遵守接口 offset 上限并标实际窗口。验收：候选充足时，在同一推荐频道连续越过第 120 条、无重复；轮次过期可显式换批；从正文返回时恢复位置。不给输出不足的频道混入另一类内容凑数。 |
| RF2.4 工作台与阅读往返 | 先把旧 research 预览换成 `/explore/overview` 与 `/analytics/query`。逐项核对窗口、数量、单位及返回原文；再交付故事、原位译文、收藏附注、社区与作者目录。异步七模块与完整报告仍属 RF3。 |

- **原位译文与互动**：正文默认原文优先，支持主动发起 `POST /content/translations` 持久翻译，逐段就绪原位替换（显示“已译 3/5 段”），保留每段/全文原句切换，译文绝不作为证据高亮坐标。收藏与笔记统一写 `/workspace/annotations/:id`，保留 `revision` 冲突草稿保护。
- **往返记忆**：使用同一轮次签名游标（`feed_user_round`）翻页，换批显式触发；从正文跳往 `/explore`、`/communities/:subreddit` 或 `/authors/:platform/:handle` 再返回时，完整还原原频道、轮次、条目、滚动段落与语言状态（轮次过期则清晰提示重开当前频道）。

### 5.4 七大分析模块专属可视化、交互与真实 DTO 绑定

所有图表与同值表格均以 `GET /v1/analytics/modules` 返回的参数 schema、方法版本与预算驱动，并严格绑定真实响应字段：

| 模块 | 专属交互可视化（ECharts 6 + React） | 绑定核心字段与下钻规则 |
|---|---|---|
| **`trends`** 时序趋势 | 面积折线图 + 虚线前窗对照（`previous_window`）+ 柿色异动点标注（`isAnomaly`）+ 未完成尾桶斜线填充 + **水平刷选（Brush）直建窄窗草稿** | 读 `data.current/previous/deltaRatio/baselineState`、`points[].count/isAnomaly`；`baselineState=unavailable` 写“无可比前窗”；点桶打开 `bucket:<iso>` 原文 |
| **`facets`** 多维分面 | 多维水平排序条墙（支持平台/社区/类型/语言/作者/域名 + 异步 `intent`）+ 显式 `otherCount` 残余项条 | 即时查询返回计数无 `evidenceRef`，点击执行“加入/排除 Scope 筛选”；异步运行带 `facet:<dim>:<val>` 引用，支持直接看原文 |
| **`topics`** 主题聚类 | 双视图切换：① **主题卡片榜**（占比条 + 代表短语芯片 + 簇规模）② **主题时间演进堆叠流图**（`timeSeries`） | 读 `topics[]`、`timeSeries[]`、`fitPopulation`、`assignedPopulation`、`unassignedCount` 与 NMF solver 收敛回执；点主题钻取 `topic:<index>` |
| **`sentiment`** 情绪与立场 | ① **分时正负中性堆叠/分歧柱图**（`trend`）② **目标立场对照卡片**（每个 `stanceTarget` 拆解 Support / Oppose / Mixed / Unclassified 四段占比条） | 读 `filteredPopulation`、`eligibleLanguageCount`、`stance[].counts` 与 `target_clause_lexicon` 分句证据；点击任意立场段直接高亮命中的子句（`stance:<target>`） |
| **`pain_points`** 痛点与需求 | ① **簇优先级矩阵/排序榜**（按去重频次 × 影响社区数）② **痛点档案卡**：首行置顶 MMR 代表原句，下挂可点击的 **期望 / 约束 / 替代方案** 标签（`null` 显示“未提及”） | 读 `clusters[]`、`rawMatchedCount`、`deduplicatedMatchedCount`、`duplicateCount`、`communities[]`（启用 `groupByCommunity` 时）；点击簇或子项直接定位 UTF-16 原句 |
| **`comparison`** 对象对比 | 三联视图：① **对象 × 属性共现热力矩阵**（固定行头、水平滚动、null 与 0 区分）② **特征区分词哑铃/镜像柱图**（`groups[].distinctiveTerms`）③ **组间重叠矩阵**（`overlaps[]`） | 严读 `cells[].unit`（`sentence` 显示“同句共现 N 次”，`document` 显示“N 条内容”），禁止硬编码“篇帖子”；总体组统计与样本共现分栏；点单元格钻 `cell:<g>:<aId>` |
| **`evidence`** 原文证据 | 高性能原文流（支持 `relevance`/`score`/`time` 排序与 `post`/`comment`/`article` 过滤）+ **UTF-16 精确高亮** + 可展开父上下文（标“窗外上下文”）与高分回复 + 原位译文 + 收藏附注 | 原样传递 `evidenceRef` JSON 至 `GET /analytics/evidence?ref=…`；读取时服务端重验权限与 `projectionSha256`，权限变更/过期/版本冲突立即收起旧引文 |

### 5.5 高价值信息首屏排序与五层溯源真源

探索页首屏按研究问题提炼一个最值得先读的锚点结论（变化最大已完成桶、去重最高频痛点原句、同窗同单位对象对比），并列标并列，未完成桶或低样本降级入明细；若无可核验显著结论，首位诚实呈现“这个范围已收录什么”。阅读页尊重 Feed 排序，绝不伪造跨平台综合热度分。

**可核验呈现基准实例**：沿用[状态页第 12 节](../status.md)真实授权运行（`r/ChatGPT` 90 天 + 已确认补采批次），私有结果页须清晰分栏排版为：**「近 90 天授权收录 861 条（4 条命中本次补采 · 857 条其余存量） → 有效入样 860 条（含 3 条补采） → 全网覆盖率：未知」**，绝不把四个口径混写成单一数字。公开首页另选有出版许可的公开编选案例。

| 读者追问 | 唯一数据真源 | 展示与边界红线 |
|---|---|---|
| “一共多少条？” | `scopeCoverage.totalScopedCount`、`storedPosts/Comments/Articles`、`resolvedScope`、`window`、`snapshotAt` | 题注写绝对日期（跨年带年份）与时间依据；帖子、收录评论、文章分列，平台报告评论数另列 |
| “涨幅怎么算？” | `trends` 的 `current/previous/deltaRatio/baselineState`、`points[].count/isAnomaly` | 图、表、tooltip 共用同一格式化器；比率只乘 100 一次（`0.125 → 12.5%`）；前窗为 0 且本期 >0 才标“本期首次出现” |
| “谁被算进结论？” | `modules[].coverage`（`eligibleTextCount/selectedCount/fitPopulation/assignedPopulation`）、`methodVersion`、`inputSnapshotId`、`scopeCoverage.supplement` | 精确总体与抽样文本分栏；只展示响应实际返回的分母，绝不客户端估算补齐 |
| “能复读哪句？” | 服务端原样 `evidenceRef` → `GET /analytics/evidence?ref=…` | 标明平台、社区、发布日期、正文与父上下文；获准外链才显示“到来源查看”；按服务端版本与 UTF-16 偏移高亮 |
| “能复核或带走吗？” | `/analytics/runs/:id/results?module=…` 与 `/analytics/runs/:id/export?format=json\|markdown` | “数据与出处”可展开输入、快照时间、方法、样本与原文；导出核验完整结束标记；私有链接打开时强重验权 |

---

## 6. 正式文案体系与运行态反馈

### 6.1 提示词泄露清理与正式出版词表

| 现有可见文本（Web 源码） | 正式替换文案 | 位置与原则 |
|---|---|---|
| “秒看四块结论与五大需求痛点” | “选一个社区，查看讨论变化与常见问题。” | `AppContextSidebar.tsx`；说明动作与结果，不作耗时夸口 |
| “登录后即可发起零 LLM 深度分析任务” | “登录后分析这个范围内的内容。” | `ExplorePage.tsx`；保留当前范围，移除实现自述 |
| “从真实讨论与评论上下文中零幻觉提取” | “按重复出现的问题分组。选择一组查看原句。” | `ExplorePainPointsView.tsx`；用可核验动作代替质量许诺 |
| “打开完整证据抽屉” | “查看这组原文” | 同页；命名对象而非 UI 控件名 |
| “无法连接后端内容流接口” | “暂时无法载入内容。重试” | `ReadingPage.tsx`；不暴露架构词，重试仅重读本页 |
| “SIFTLINE 首页 / 创建 SIFTLINE 账号” | “Openfield 首页 / 创建 Openfield 账号” | `AppShell.tsx`、`AuthDialog.tsx`、`CommandPalette.tsx`、`index.html` |

全站公开 HTML、导航、placeholder、图注、toast、无障碍 `aria-label`、分享卡与空/错态共享同一正式词表。发布门禁对渲染输出与源码静态检索 `零\s*LLM|零幻觉|秒看|秒查|R6|R7|SIFTLINE|TODO|U+FFFD`，逐条区分界面文案、合规技术标识与用户原文（严禁改写用户原文）。

### 6.2 全链路运行态与异常反馈规范

- **预计算新鲜度**：`stale` 保留获准可读旧值并标生成时间；`not_ready`/`backfill_pending` 提示“该范围统计正在准备”，同时提供“查看已收录内容”或改范围；权限收缩瞬间清图清引文。
- **异步分析生命周期**：提交一次获 `runId` 即跳转/绑定 `/explore/runs/:id`，离开再回可续看；`202` 轮询尊重 `Retry-After` 且标签页隐藏自动暂停；`partial` 立即开放已成功模块，用户勾选失败/取消模块重试（`POST /retry`），严保冻结输入与成功 `resultId`；`cancel` 保留已发布模块。
- **持久翻译**：显示“已译 3/5 段”，未就绪段稳显原文；`unknown`/`unavailable` 允许显式重提，不自动死循环重试。
- **限流、冲突与撤权**：`429` 明确告知等待时间；`409`（快照过期 / 游标范围变更 / 附注版本冲突）给出安全恢复动作（重读当前范围或保留笔记草稿）；撤权/登录失效立即清私有缓存并收起原文；GET、悬停和预取严格零副作用；导出须完整读取 `complete: true` 或 `<!-- siftline-evidence-export:complete -->` 才提示导出成功。
- **采集与付费未决**：补采前必走预览（展示来源、窗口、预留额度、费用与阻塞）并逐次显式确认；任务进入 `unknown`/`reading` 未决态时保留回执与预留状态，**仅提供查看状态与管理员对账入口，绝不自动重放付费请求**。

---

## 7. 后端能力全量消费清单、状态缓存不变量与僵尸代码清退

### 7.1 后端全量能力消费矩阵（零遗漏）

下表覆盖当前后端全部面向浏览器用户与授权管理者的可行接口族（省略 `/api/v1` 前缀；机器摄入、后台刷新、Worker 调度继续归属既有机器/运维消费者）：

| 切片与界面归属 | 后端真实接口族 | 用户可验收动作与契约要点 |
|---|---|---|
| **RF1 公开入口、文档、话题与账户** | `GET /docs`、`/docs/:slug[/file]`；`GET /open/topics[/:slug]`；`GET /auth/session`；`POST /auth/login\|logout\|register`；`POST /auth/email/{register,reset,verify}/{start,finish}` | 静态指南与动态文档/PDF 互通；公开话题只读浏览；邮箱注册/邀请/登录/MFA/找回密码/邮箱验证（含 `/account/confirm`）全闭环 |
| **RF2 阅读、故事、检索与订阅** | `GET /feed/stream\|hot`、`GET/PATCH/POST /feed/preferences[/reset]`、`POST /feed/events`；`GET /content`、`/content/facets`、`/content/:id[/thread]`；`GET /content/stories[/insights]`；`GET/POST/PATCH/DELETE /sources/subscriptions[/preview]` | 分频道与独立热门、签名游标翻页、热点故事与异步洞察、全文检索与分面、RSS/OPML 订阅预览与管理；可见曝光才上报事件 |
| **RF2 译文、附注、社区与作者** | `GET /content/:id/translation`、`POST /content/translations`、`GET /content/translation-tasks/:id`；`GET/PUT /workspace/annotations[/:id]`；`GET /intelligence/communities[/:subreddit]`；`GET /intelligence/authors[/:platform/:handle]` | 原位分段翻译与重提、收藏与笔记（带 revision 冲突保护）、1,601+ 授权社区搜索目录与 90 天常规图、跨平台作者档案直达 |
| **RF2–RF3 探索与七模块分析** | `GET /explore/overview`；`POST /analytics/query`；`GET /analytics/modules`；`POST/GET /analytics/runs`、`GET /analytics/runs/:id[/results\|export]`、`POST /analytics/runs/:id/{cancel,retry}`；`GET /analytics/evidence` | 30 社区预计算脉冲、即时精确计数与六维分面、目录驱动的七模块组合与参数配置、渐进结果展示、局部重试、UTF-16 证据下钻、JSON/Markdown 流式导出 |
| **RF4 研究资产、项目与批次** | `GET/POST/DELETE /workspace/queries`（RF4 主线扩展支持 `analyticsRecipe` 配方保存）；`GET/POST/PATCH/DELETE /projects[/:id]`、`GET /projects/:id/{overview,content,batches}`、`POST /projects/:id/{batches,hydrate,publish,fork}`、`PATCH/POST /projects/:id/batches/:batchId[/move]`；`GET/PATCH/DELETE /batches[/:id][/visibility]`；`GET /content/export` | 复用查询与分析配方、创建/派生/发布研究项目、批次整理与可见性控制；明确分离“检索内容 CSV/JSON 导出”与“分析证据包导出” |
| **RF4 监测、补采与配额回执** | `POST /intelligence/communities/:subreddit/monitor`；`GET/POST/PATCH/DELETE /intelligence/monitors[/:id]`、`POST .../preview\|estimate\|collect`、`GET .../overview\|posts`；`POST /research/collection-plans/{preview,collect}`；`GET /quotas/summary`、`GET /source-jobs[/recent\|:id]`、`GET /batches?jobId=…` | 零采集绑定存量关注、独立启用定时采集、单次补采预估与显式确认、实时查看个人配额与任务回执、将已确认成功批次通过顶层 `supplementBatchId` 并入同窗分析 |
| **RF4 账户安全与隔离运营区** | `GET/DELETE /auth/sessions[/:id]`、`POST /auth/logout-all`、`POST /auth/password/change`、`POST /auth/mfa/{step-up,recovery-codes}`；管理员专属：`/sources/*`、`/quotas/plans\|users/*`、`/access/{users,invites,keys,audit}`、`POST /source-jobs/:id/reconcile`、`POST/PATCH/DELETE /docs*`、`GET /intelligence/admin/*`、`GET/POST /feed/admin/*` | 普通用户在 `/account` 自助管理会话/改密/MFA/配额；Owner/Admin 在隔离 `/admin` 按 `admin`/`admin_mfa` 策略管理来源、配额、邀请、文档与异常付费回执对账 |

**契约补全纪律**：每条前端消费按 `method + path + 允许主体 → 页面动作 → 真实响应字段` 对照主线 OpenAPI；遇到有请求 schema 而缺响应 DTO 的路由，先在主线 `packages/contracts/src/` 补齐该消费者真实使用的响应契约与定向单测，再在 Web 侧 `type-only` 导入，绝不在前端手写猜测字段。

### 7.2 前端状态、URL 同步与缓存安全不变量

1. **URL 为导航与分享真源**：筛选后的阅读位置（`/read?channel=...&mode=...&item=...`）、探索态（`/explore?community=...&window=...` 或 `/explore/runs/:id`）、社区/作者/项目/监测详情全部可刷新恢复、可浏览历史前进后退；超长 `Scope` 草稿优先通过 `runId` / 已保存查询 ID / 压缩参数恢复，不污染公开分享链接。
2. **授权代次隔离（`authGeneration`）**：登录、退出、会话刷新、账号切换、收到 `401` 或角色降权时递增 `authGeneration`，立即 `cancelQueries` + `removeQueries` 清空所有私有 Query 缓存与内存证据抽屉，杜绝跨账号或撤权后残留。
3. **幂等键与并发闸门**：`POST /analytics/runs`、采集 `collect` 等写请求在表单提交意图内生成稳定 `Idempotency-Key`（仅当请求体变更或用户主动发起新提交时重新生成，网络抖动重试复用同键）；重型只读请求统一走 `HeavyQueryGate`（最大并发 `<= 2`）+ `AbortController`（切换 Scope/路由即取消在途旧请求）。
4. **轮询礼仪**：运行状态与翻译任务轮询严格遵守服务端 `Retry-After`（默认退避 1.5s → 3s → 5s），`document.visibilityState === "hidden"` 立即暂停，切回前台单次立即重同步。

### 7.3 死代码与僵尸功能清退台账

切换每一项能力时，**同一批次内删除被替代的旧消费代码**，并用「`tsc --noEmit` + `knip` + 浏览器网络录屏对照可达按钮」三重把关（Knip 单独无法发现“仍有路由引用但无用户入口”或“演示数据掩盖真实接口”的僵尸路径）：

| 退场对象（`apps/web` 基线） | 清退切片 | 替代路径与清退条件 |
|---|---|---|
| `src/ui/FloatingGuide.tsx` 及 `siftline-guide-dismissed:v2` | RF1 | 替换为公开指南页 + 就地帮助提示 |
| 所有 `SIFTLINE` 可见文案与提示词泄露字符串 | RF1 | 替换为 `Openfield` 与第 6 节正式词表 |
| `src/features/reading/demoFixtures.ts`、`monitors/demoMetrics.ts` | RF2 | 阅读示例现由用户显式打开（见第 5.3 节）；分别核对两个文件的消费者，再清退工作区样例。公开演示保留受控静态编选稿 |
| `src/features/monitors/R6DiscoveryMatrixView.tsx`、`R6EvidenceDrawer.tsx`、`r6DemoFixtures.ts` | RF3 | 全面迁入探索台 `comparison` / `pain_points` 模块与统一 `EvidenceInspector` |
| `src/api/researchApi.ts` 中旧同步 `/research/discovery`、`/research/mention-matrix` 调用及旧图表分支 | RF3–RF4 | 新七模块主路径验收通过、且既有未过期旧结果 TTL 届满后移除旧消费与对应构图器 |

---

## 8. 分阶段交付切片（RF1–RF4）、S11 F–I 交接清单与总验收门禁

### 8.1 RF1–RF4 实施切片与可执行门禁

| 切片 | 跨仓交付范围 | 可执行退出门禁 |
|---|---|---|
| **RF1 公开入口、混合交付、品牌与账户闭环** | `main`：同步 `email-provider.ts` 品牌文案、更新 `deploy/Caddyfile` 精确分流；`web`：Vite 多入口 + 静态预渲染（`/`、`/guides/community-research`、`/methodology`、`/404.html`、`sitemap.xml`、`robots.txt`）、`/app.html` 拆分、`MotionShell` 升级异步 `domMax`、全路径品牌统一与泄露词清零、`/docs` 与 `/topics` 接入、邮箱注册/登录/MFA + **`/account/confirm`** 完整闭环、清理 `FloatingGuide` | `curl` 禁用 JS 访问 `/`、指南、方法页均返回含正文与 `<a href>` 的 HTTP 200；未知路径返回真实 HTTP 404；旧 `/?item=`、`/?mode=` 跳转 `/read` 保留参数；隔离环境以测试码验证注册 → 另行登录 → 返回原草稿，以及 `/account/confirm` 验证与重置闭环；全站渲染检索泄露词为 0 |
| **RF2 阅读升级、社区/作者目录与即时范围** | 先按第 5.3 节交付 RSS / 社媒双流、独立热门及连续翻页。再接热点故事（Stories）视图、原位分段译文与收藏附注冲突保护、阅读往返锚点；话题下的直接采集社区目录（保留 `/communities` 深链）与 `/authors/:platform/:handle`；`/explore` 30 社区脉冲墙、Omnibox 意图芯片、可视化布尔积木、提交前即时计数（`POST /analytics/query`）与分面交叉筛选 | 候选充足时，两条推荐流均可连续读过 120 条，无重复、无串台；文章热门可读并标实际窗口。再用同一授权范围与绝对窗口走通“读帖 → 划词/切社区看 30 天变化 → 改条件即时预览 → 返回原段落”；从真实预计算图点与同值表行打开同一组原文；**S11-F** 口径核对全通过（跨年含年份、比率只乘 100 一次、`null` 与 `0` 分离） |
| **RF3 七模块深度分析、多视图工作台与证据** | `web`：可拖拽三栏工作台 + Focus/Grid/Report 三视图；`GET /analytics/modules` 驱动七模块参数；七大专属图表 + 同值表 + “数据与出处”检视器 + 统一 UTF-16 高亮证据栏；`/explore/runs/:id` 可恢复运行页、渐进 `partial` 渲染、局部重试、流式导出与结束标记校验；清退 `R6DiscoveryMatrixView` / `r6DemoFixtures` | **S11-G/H/I** 用冻结输入完成“提交 → `partial` 渐进展示 → 勾选重试 → 七模块全部图/表/原文核对 → JSON/Markdown 完整导出”；`comparison` 严格按 `unit` 显示“句 / 条内容”；键盘与 390px 手机端均可从节点看原文并返回同一节点；撤权后旧引用与缓存瞬时清空 |
| **RF4 研究资产、持续监测、账户与管理收口** | `main`：扩展 `workspace/queries` 支持 `analyticsRecipe` 配方保存；`web`：`/projects`（项目/批次/Fork/发布/保存查询与配方）、`/monitors`（存量关注 vs 定时采集 vs 补采预览确认与 `supplementBatchId` 归因）、`/account`（会话/改密/MFA/配额用量与任务回执）、隔离 `/admin`（来源/配额/邀请/文档/异常回执对账）；退役旧同步研究调用 | 分别验收保存查询/配方、恢复运行、存量关注、补采确认与 861/860/4/3 同口径归因排版；重载 `unknown` 收费回执时派发数保持不变；`npm run check`（typecheck / knip / unit / build / bundle diagnostics）与浏览器按钮-网络映射全绿 |

### 8.2 S11 交接清单（原包 F–I）

F/G 共用包含跨平台同名作者、缺作者、空 UTC 桶和多标签意图的参考输入。F/G 先固定语义，H 再优化，I 按稳定契约联调独立 Web 工作树。以下问题来源于 V3 对 `33f71d1` 的源码审查，实施时先在当前版本复核：

| 原包 | 服务端工作与保留证据 | Web 消费出口与验收 |
|---|---|---|
| **F 精确口径** | 核 `research/analytics-query.ts` 与 `analytics-input.ts` 的作者键、缺测、分母、时间边界、原生指标单位；相同授权与绝对时刻下，以隔离 PG16 参考聚合对照即时、异步、预计算各自支持字段，差异随契约版本发布 | 日期跨年含年份；区分帖子、收录评论、文章与平台评论数；同指标同单位，空桶/缺桶分开 |
| **G 七模块与证据** | 核 `research/analytics-engine.ts` 的 `evidence.ref` 是否实际限定、`intent` 是否产生与 SQL 一致的可下钻节点；未支持参数显式拒绝；按冻结样本核总体、拟合、入选、未分类、原文 hash/span 与导出；多标签可跨桶，零样本给覆盖 | 七模块分别标分母；只对有可读引用的节点开放“查看这组原文”；统计与文本模块独立显示新鲜度 |
| **H 有界计算与读取** | 用同一 5k 输入记录情绪与对比 CPU、单模块 SQL 行数/字节；按 ID 索引与集合交集消除重复扫描，预算含组间重叠；核 `analytics-runs.ts` 结果读重复投影；优化前后数值与证据顺序零差异，保留撤权/原文变更栅栏并交付前后对照 | 切模块仅拉对应 `results?module=…`，切换范围取消在途请求，复用 `HeavyQueryGate`；权限变化瞬清缓存 |
| **I 生命周期** | 核冻结输入和成功 `resultId` 稳定；核 `content/translation-runtime.ts` 派发/成功/异常写入的有效租约，过期恢复保留 `unknown`；费用原子预扣，未决任务不自动重放 | 按模块重试、运行恢复、翻译逐段呈现、同轮 Feed 游标、证据重验和导出结束标记校验 |

### 8.3 性能、无障碍与多端实测门禁

验收复用[已有生产记录](../status.md)与[开发手册](../development.md)；S10 生产尾延迟、覆盖与未决回执仍在原门禁。每个 RF 切片上线前须通过：
1. **静态与首屏性能**：公开首屏从初始 HTML 即可读，不加载 ECharts 与分析 chunk；在 Playwright 模拟普通手机视口（`390×844`）与标准桌面（`1440×900`）实测并记录 **LCP、INP、CLS 与首屏资源瀑布**，移动阅读不因图表挂载产生段位跳动（CLS 趋零）。
2. **无障碍与键盘闭环**：所有图表配同值可排序表格与摘要读屏文案；纯键盘可走通“Scope 编辑 → 模块切换 → 选中节点 → 查看原文 → Esc 关闭回焦”；`prefers-reduced-motion: reduce` 同时覆盖 CSS、Motion、SVG 与 ECharts。
3. **代码与边界洁净**：主线通过 `npm run check`（含 `lint:policy`），Web 工作树通过 `npm run check`（`typecheck` + `knip` + `vitest` + `vite build` + `check:budget`）；所有视觉切片附真实多视口（含中文长标题、缺测、空态、失权态）截屏自检。代码继续保留在 `main` 与独立 Web 工作树，沿用唯一部署。
