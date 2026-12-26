# Openfield 前后端清理与重构审计

基线为 `main` 的 `b38e6278d5b46998f0b6b9f4f271324dc88ed8c6`。四个子审计分别检查了 Web、后端可达性、跨模块行为、文档与用户文本。下文的行号、引用计数和实验结果均对应这个提交。本文记录代码事实与建议顺序，产品优先级仍由 [交付计划](plans/product.md) 维护。

**优先把同一个业务决定收回到一个地方。** 当前最贵的变更是采集与监测。改一个过滤条件会穿过表单、契约、预览、入队、调度和连接器。已经能复现的后果是同一个监测请求，预估路径算 1 次，入队路径算 3 次。同时，Web 把部分服务端英文提示当作控制流程，改一句话就可能让对账入口消失。

**第一笔提交建议删掉五个仅剩定义和重导出的后端实现。** 单独提交，验证权限与 Worker 能力入口仍在。接着优先修正监测估算和话题翻页。预算口径与并发一致性需要独立验证，不能随清理顺手改变。原有 API、Worker、领域模块和共享契约的分工可以保留。

| 如果只看一部分 | 建议从这里开始 |
|---|---|
| 想马上动手 | [分批交付顺序](#分批交付顺序) · [后端删除清单](#后端删除清单) · [前端删除清单](#前端删除清单) |
| 想降低每次改功能的成本 | [采集与监测](#采集与监测) · [前端依赖与状态](#前端依赖与状态) |
| 担心误删或改坏线上行为 | [需要先验证的边界](#需要先验证的边界) · [保留与验收](#保留与验收) |
| 想对齐用户看到的事实 | [文档和用户文本](#文档和用户文本) |

## 分批交付顺序

每行是可单独回退的工作单元。若同一行涉及两端，按仓库分工拆成关联提交。先发布兼容字段，再迁移调用者，旧字段最后处理。表中验证为后续改动的验收条件。本次实际跑过的检查见文末。

| 顺序 | 交付内容 | 完成条件 | 出现什么情况就停在本步 |
|---|---|---|---|
| 01 | 移除下面列出的五个后端实现及对应导出 | 五个名字退出生产代码，路由注册、MFA、Worker 心跳与能力查询保持原状 | 发现动态入口或仓外消费者时单独保留该符号 |
| 02 | 修复监测估算和入队的需求计算 | 对同一来源、窗口和排序，预估、任务与实际预留一致。重放不重复预扣 | 预算、审批或幂等语义发生变化时拆出单独变更 |
| 03 | 修复公开话题续页与直链 | 20 + 1 条证据完整保留。第 25 个已发布话题可以直达 | 切换范围后仍显示旧页，或需要放宽后端游标验证 |
| 04 | 修复 HTTP 解析失败和会话切换的处理 | 损坏的成功响应不能进入数据层，换账号后迟到的正文被丢弃 | 合法空响应或 4xx 错误分类发生变化 |
| 05 | 让对账入口按结构化原因显示，合并来源 PATCH 的重复定义 | 改英文提示不改变操作。路由与测试消费同一份 14 字段定义 | 需要改公开错误码、收费确认或可写字段范围 |
| 06 | 单独核对渠道预算、研究任务并发、导出一致性 | 每项都有可复现的隔离用例或明确反证，再决定是否改实现 | 预算产品语义仍未确定时先保留限制与账本 |
| 07 | 分开清理旧阅读分支、RSS 恒假状态、未消费导出、旧算法 | 每次仅处理一类，保留有效路由、真实用户流程及替代测试 | 只凭静态搜索无法证明没有消费者 |
| 08 | 拆开 Web 三个目录的双向引用，合并报告状态与额度模型 | 三对双向目录依赖降到零，单个报告一个状态查询定义 | 新公共模块反向依赖页面，或跨账号复用缓存 |
| 09 | 按下一项真实需求分离采集规则、执行流程和后台生命周期 | 新增同类规则无需在多个入口重写判断 | 仅移动文件、扩大公共接口或增加一层无行为的转发 |
| 10 | 按命中证据清理 CSS 与后台预计算 | 指定视口、状态和历史证据可回放，有可比较的使用数据 | 未覆盖懒加载、历史引用或外部消费者 |

文档纠正跟随对应变更。已有充分证据的文字错误可以单独先改。步骤 02–06 的行为问题不必等待全仓清理结束。任何数据库结构变更单独评审，保留前向迁移与原版本兼容性。

## 变更成本基线

按 `git log -100 --no-merges --format='--%h' --name-only b38e627` 统计，末条为 `f4b14da`。按提交内文件去重，保留大提交。不同分支经常把同一功能分开提交，因此跨端变更用具体提交对照，不能仅看同一提交是否同时包含前后端。

| 观察对象 | 结果 | 对重构顺序的影响 |
|---|---|---|
| `src/modules/collection/` 下的 runner、dispatch、schedule、commit、plans、managed、jobs 七个 TS 文件 | 25 次提交至少触及一个，16 次同时改两个以上，8 次同时改三个以上。runner 12 次、dispatch 11 次、schedule 10 次 | 先处理重复的计算输入与策略判断。共同改动只用于定位 |
| `apps/web/src/features/explore/` | CollectionPage.tsx 10 次、DiscoveryWorkspace.tsx 9 次、collectionModel.ts 6 次 | 优先隔离报价、筛选与页面路由，不以行数为拆分依据 |
| 评论最低得分和直接回复阈值 | `58d0fc8` 改 14 个文件，`ad8a0bf` 再改 6 个 Web 文件，合计 20 个，含测试和文档 | 用下一次同类改动衡量是否少写了独立规则，保留必要的端到端测试 |
| 后端有向依赖与表归属 | 检查通过，239 个模块、1,352 条依赖，57 张写入表和 6 张敏感表 | 现有检查覆盖静态依赖和写所有权。跨路径计算口径与 Web 路由可达性要另查 |

下文区分三类证据。**已复现**指本地运行了对应函数或夹具，范围限于写明的实验。**静态确认**指可直接对照定义、路由、调用者或提交。**待验证**指有具体反例或风险窗口，仍需运行时证据。仓内无引用只支持缩小仓内接口，不能证明仓外无人调用。

## 后端删除清单

### 第一批可移除的五个实现

对 Git 跟踪的源代码、脚本和测试按完整符号名检索，下列五项各自只出现于定义和领域 `index.ts` 的重导出。根包为私有包。删除前复查当前分支，连同失去用途的局部 import 一起清理。以下路径相对 `src/modules/`。

| 实现 | 重导出 | 仍在工作且应保留的路径 |
|---|---|---|
| `access/email-routes.ts:17–20` 的 `accountPublicPosts` | `access/index.ts:7` | 邮件路由的声明式策略和账户注册流程，见 `access/email-routes.ts:23,60` |
| `access/mfa-routes.ts:11–17` 的 `isPrivilegedWrite` | `access/index.ts:10` | `mfaLoginPath` 仍用于第 22 行。管理员与近期 MFA 检查在仓库根的 `apps/api/src/app.ts:103–114,235–261` |
| `access/sql.ts:445` 的 `listStaffOwnerIds` | `access/index.ts:36` | 保留当前用户角色读取、会话刷新及任务执行前授权 |
| `content/queries.ts:149` 的 `isWebArticlePullSource` | `content/index.ts:44` | 同行的 `countSourceSamples`、`listScopedContentIds` 分别核对，保留内容查询和写入入口 |
| `collection/dispatch.ts:835` 的 `readCollectionWorkerHealth` | `collection/index.ts:60` | 第 760 行附近的心跳更新、`collection/worker-capabilities.ts:5–12` 的策略读取与 `startWorker` |

复查时限定源码目录，避免本报告成为命中项。

```sh
git grep -nwE 'accountPublicPosts|isPrivilegedWrite|listStaffOwnerIds|isWebArticlePullSource|readCollectionWorkerHealth' -- src apps packages scripts tests
```

删除后预期零命中。后端按 [开发手册](development.md) 跑 `npm run check`。这里没有理由删除任何 HTTP 路由、数据库表或历史迁移。

### 收窄模块公开接口

静态统计九个领域 `index.ts` 的具名重导出，包括别名和类型，不计直接定义的 `pruneAccessArtifacts`。对 Git 跟踪的 TS、TSX、JS、MJS、CJS 解析具名导入与重导出，按相对路径归一到目标门面，按原始导入名匹配。有生产消费者的优先计入生产列。另查命名空间导入和动态入口。结果为 **227 项中 136 项有生产导入、27 项仅测试导入、64 项没有发现门面消费者**。

| 领域 | 生产 | 仅测试 | 无门面导入 | 第一轮处理举例 |
|---|---:|---:|---:|---|
| collection | 51 | 11 | 18 | 收回 `collectionRoutes` 原名及未被跨域使用的 RSS 内部操作 |
| research | 8 | 3 | 18 | 收回 `listResearchTasks`、`retryResearchTask` 等内部任务操作 |
| content | 38 | 4 | 14 | 复核 `ContentEnricher`、`TranslationReference` 等类型与翻译辅助导出 |
| access | 19 | 0 | 6 | 完成首批删除后收回 `mfaLoginPath` 的门面导出 |
| feed | 3 | 3 | 3 | 复核 `diversifyFeedCards`、`TranslationPrewarmer` 和路由原名 |
| projects | 8 | 0 | 2 | 复核 `projectRoutes`、`projectSources` |
| intelligence | 7 | 6 | 1 | `intelligenceRoutes` 原名 |
| docs | 1 | 0 | 1 | `docsRoutes` 原名 |
| workspace | 1 | 0 | 1 | `workspaceRoutes` 原名 |

最小切口是九组路由只保留装配实际使用的 `register*Module` 别名，见 `apps/api/src/app.ts:270,304,324–332`。反例是 `src/modules/research/index.ts:30` 重导出的 `listResearchTasks`，领域内部的 `routes.ts:50,94` 仍直接调用。**64 项与首批五项有重叠，不能加总成待删实现数。** 仅测试使用的 27 项保留到逐条查清测试目的。

<details>
<summary>展开 64 项门面导出复查清单，按 src/modules 各域的 index.ts 分组</summary>

这份清单用于逐域检查公开面。每次只移除没有消费者的重导出。删除原文件里的实现必须另查直接引用和动态装配。

| 领域 | 基线未发现门面导入的名称 |
|---|---|
| access | `accountPublicPosts`、`isPrivilegedWrite`、`mfaLoginPath`、`accessRoutes`、`pruneExpiredBrowserSessions`、`listStaffOwnerIds` |
| collection | `DAILY_SOCIAL_ITEM_CEILING`、`updateGlobalSocialBudget`、`queryHintsRestriction`、`enqueueOnDemandCollection`、`LegacySourceCandidate`、`ProviderDailyUsageSummary`、`collectionRoutes`、`providerCapsPrimaryTargets`、`providerTimeWindowFilterMode`、`resolveProviderMeta`、`StoredRawChunkMeta`、`readCollectionWorkerHealth`、`listUserRssSubscriptions`、`normalizeRssFeedUrl`、`subscribeUserRss`、`unsubscribeUserRss`、`updateUserRssSubscription`、`userCustomRssLimit` |
| content | `AnalyticsScopeResolver`、`ContentEnricher`、`ContentEnrichmentUpgrade`、`EnrichedContentFields`、`contentRoutes`、`matchedAnchors`、`matchingNodes`、`ContentScope`、`ContentScopeResolver`、`isWebArticlePullSource`、`translateVisibleContentBatch`、`translateVisibleContentById`、`ScopedFilterInput`、`TranslationReference` |
| docs | `docsRoutes` |
| feed | `diversifyFeedCards`、`feedRoutes`、`TranslationPrewarmer` |
| intelligence | `intelligenceRoutes` |
| projects | `projectRoutes`、`projectSources` |
| research | `analyticsRunRoutes`、`researchRoutes`、`runResearchDiscovery`、`runMentionMatrix`、`buildScopedSql`、`resolveAnalyticsScopeAccess`、`getProjectResearchScopeTree`、`resolveResearchContext`、`ResolvedResearchContext`、`cancelResearchTask`、`createResearchTask`、`ResearchTaskRuntime`、`deleteResearchTask`、`getResearchTask`、`getResearchTaskEvidence`、`getResearchTaskResult`、`listResearchTasks`、`retryResearchTask` |
| workspace | `workspaceRoutes` |

</details>

另有九个只命中声明的名字，可分内部声明和共享类型两批处理。

| 范围 | 声明与位置 |
|---|---|
| 内部 | `src/modules/research/scope.ts:61` 的 `AuthorizedTargetMember`、`src/shared/text/need-expressions.ts:5` 的 `COMMERCIAL_NEED_METHOD` |
| 共享契约 | `packages/contracts/src/access.ts:98,109` 的 `AccountInviteDto`、`BrowserSessionDto`，以及 `packages/contracts/src/collection.ts:448,585–589` 的 `FeedLaneValue`、`REDDIT_ARCHIVE_SOURCE_TAG`、`CollectionSourceInput`、`CollectionSourceUpdate`、`CollectionSourceImport` |

共享类型先排查仓外使用。保留底层 schema 和仍在使用的 `CollectionSourcePreview`。额外启用 TypeScript 未用检查时，唯一诊断为 `tests/integration/project-analysis-postgres.test.ts:54` 的 `_xPlat`。第 62 行两个来源都用 Reddit，先看该用例是否意图跨平台，再决定删除多余查询还是补齐 X 样本。

### 有测试但没有生产调用的旧算法

`src/shared/text/analysis.ts:649–682` 的 `detectBucketAnomalies` 只由 `tests/unit/research-l2-l3.test.ts:81` 使用。它按均值与标准差计算。实际趋势查询走 `src/modules/research/analytics-query.ts:65`、`analytics-input.ts:65` 和 `trends-sql.ts:146–148`，按中位数和绝对偏差中位数判断。

用计数序列 `[1,1,1,10]` 调用旧函数，最后一点返回 `zScore=1.73, isAnomaly=false`。按现行生产公式，中位数为 1，MAD 为 0，偏差 9 大于默认阈值 3，故 `robustZ=null` 仍应标异常。后一个结果来自公式推导。先把现行判断提成可测的纯函数，覆盖该反例和不足四桶的情形，再移除旧实现和失效断言。保留当前灵敏度语义。

## 前端删除清单

以下 Web 路径相对 `apps/web/src/`。Knip 通过，以下分支仍能通过普通引用检查。

| 证据 | 具体处理 | 反证与验收 |
|---|---|---|
| `app/router.tsx:40–41` 把 `/stories` 直接重定向到 `/feed?mode=trending`。加载 ReadingLibrary 的路由不包含它。该文件 `features/reading/ReadingLibrary.tsx:35–46,51–60` 仍按同一路径渲染 Stories | 删除不可达的 Stories 分支、独占请求与 import。第 18–34 行的 `Pulse` 无仓内消费，单独去掉。再次扫描 `api/client.ts:284–322` 的 `pollAccepted` 和独占等待函数 | 保留 `features/publication/ProductHome.tsx:118` 的旧链接及其跳转、作者登录、社区页和后端 Stories API。若保留轮询器，须有真实调用者。保留其他请求使用的 202 分类 |
| `features/subscriptions/RssSubscriptionsDrawer.tsx:146–151,183–189,585–612,737` 的 `isDemoMode` 为常量 false，`previewState.isDemo` 各处只写 false | 移除恒假展示和字段。账号同步提示取决于登录和真实响应 | 第 474–518、1156–1157 行访客 OPML 分支确实会写本地状态并提示成功。先明确访客仅解析、登录再导入，或真实呈现本地预览。保留登录后顺序导入、冲突与限流处理 |
| `api/queryClient.ts:16–25` 先排除 401、403、404、409、429，随后又排除整个 4xx 区间 | 默认读取重试只保留一个 4xx 判断。第 28–30 行写入不自动重试 | `api/client.ts:37–55` 的错误 getter 仍被 RSS、监测和历史读取使用。不要删除分类本身 |
| `features/explore/report.css` 34 个类名中 30 个无字面引用，`styles/research.css` 46 个中 41 个无字面引用。对照 `features/explore/collection.css` 为 23 个中 0 个 | 只列候选。优先核对 `.rf-back`、`.rf-canvas`、`.rf-chart-actions`、`.community-desk`、`.community-rail` 的匹配与样式覆盖 | `features/explore/ReportComposer.tsx:16,86,257,313,332,335` 仍用 rf-field、rf-fields、rf-choice、rf-meta。`styles/global.css:3` 仍加载 research.css，保留全局 details 和跟踪相关规则 |

CSS 统计按去注释后的唯一类名，对照 Web 跟踪的 TS、TSX、HTML、MJS、JS 完整词元。动态拼接、全局选择器和运行时生成内容会干扰统计。删除前覆盖桌面、移动、懒加载报告、空状态与跟踪抽屉，逐组比较，再以构建后的 CSS 体积核对收益。当前没有浏览器覆盖数据。

## 采集与监测

### 监测估算和入队用了两组参数

**已复现计算差异。** `packages/contracts/src/intelligence.ts:160–166` 允许最长 720 小时。用仓库的 `collectionDemand` 计算一个 Kaix 社区来源，50 帖、无评论、每帖评论参数 15，按 `src/connectors/reddit/kaix-content.connector.ts:261` 取能力上界。30 天窗口取 UTC 2026-01-01 到 2026-01-31，7 天对照截至 01-08。下表依次为请求数、个人资源、系统资源。

| 参数来源 | 7 天 new | 30 天 new | 30 天 hot |
|---|---:|---:|---:|
| 当前估算参数，不含时间和目标元数据 | 1 / 50 / 51 | 1 / 50 / 51 | 1 / 50 / 51 |
| 入队参数，含绝对窗口和 `kaixTargetMeta` | 1 / 50 / 51 | **3 / 150 / 153** | 1 / 50 / 51 |

这是纯函数对照，没有发送请求、创建任务或观察真实扣费。预览和入队已经共用计算函数，差异来自调用者丢掉的输入。

1. `src/modules/intelligence/sql.ts:762–772,792–807` 在生成窗口前调用估算，`provisioning.ts:309–322` 仅传数量和评论选项。每个来源还重新过滤整组来源并再次计算。若 n 个来源都属同一渠道，单次估算会调用 n + n² 次需求函数。
2. `src/modules/collection/managed.ts:194–200` 把绝对窗口和目标元数据送入 `demand.ts:10–39`。`packages/contracts/src/collection-budget.ts:54–59,105–128,149–161` 按排序和窗口决定扫描轮数。30 天 new 会产生额外轮次，hot 固定排序。
3. `src/modules/intelligence/sql.ts:818–857` 按新建作业的实际资源记监测用量，响应里的 `estimatedMaxItems` 仍取原预估，且系统上限判断也依赖预估。仅修页面数字会保留根因。

建议在 collection 内为现有需求函数统一构造输入，接收已解析窗口、目标、渠道能力和评论选项，返回请求数与两种资源量。估算和触发分别在一次请求内固定时间，按来源算一次，再按渠道累计。保留各来源的授权、采购批次和自动调度检查。入队事务必须用锁内最新数据重新核对，重放沿用原作业。不要把动态时间写进 `sql.ts:801–805` 的幂等指纹。

扩展 `tests/integration/monitor-plans-postgres.test.ts:102–110`，核对上表三组输入，以及同一渠道两个不同排序的来源。断言估算、作业 `max_pages`、个人与监测预留符合相同输入，重放不二次预扣，拒绝时整体回滚。使用隔离 PG16 和本地提供方夹具。

### 渠道预算有三种解释

**静态确认各层口径不一致，实际影响待验证。** `docs/contracts.md:79` 写明 global/provider 资源上限退役。迁移 `src/storage/schema/092_collection_quota.sql:19–36` 将旧值置空，但保留可写字段。需要分别看渠道资源、全局社媒资源、个人额度和资金预算。

| 层次 | 当前可核对的行为 |
|---|---|
| 管理界面与保存 | `apps/web/src/features/publication/Operations.tsx:413–414,471–472,496–509` 承诺空值不限、0 暂停。`src/modules/collection/routes.ts:323–324,343–348` 仍保存日、月资源值 |
| 可用性与预览 | `src/modules/collection/config.ts:185–190`、`policy.ts:293–298` 仍检查渠道资源值。`quote.ts:18–32` 用剩余渠道资源与全局资源取较小值，`plans.ts:266–275` 据此阻断部分 Kaix 预览 |
| 调度与派发 | `src/modules/collection/schedule.ts:87`、`dispatch.ts:355–360` 调用的 `provider_ready_at` 仍接收 resources，但迁移 092 中的函数体只按启用、请求数和间隔判断。全局社媒资源另有 `dispatch.ts:350–354`、`automatic-hydration.ts:107–108` 的检查 |

先在临时库把渠道资源设置为 null、0、正数耗尽、正数有余。在请求数充足且其他限制固定时，分别记录普通手动、项目、监测定时和已经排队的作业能否预览、入队、派发。再单独改变全局上限。用无外部网络的提供方夹具确认停止位置。**现有证据不足以断言发生超付。**

这里需要一个明确的产品决定。若渠道资源上限确已退役，先处理仍有非空值的存量配置，更新界面提示与写入口，再去掉残留预览限制。若仍承诺“0 暂停”，就应在真正派发的原子预扣路径落实，并通过新迁移演进。决定前保留现有约束。两种方案都保留渠道开关、请求预算、并发、个人额度、费用预留及未决对账。

### 把规则留在领域，把文案留在页面

- **对账入口。** `src/modules/collection/plans.ts:166,259–264,341–342` 已产生 `charge_unresolved`、`nextAction=reconcile`，但仍用消息相等判断账户类原因。`apps/web/src/features/explore/CollectionPage.tsx:217–218,229` 靠英文子串显示链接，`collectionModel.ts:116–143` 再匹配多条英文。服务端在生成原因时直接带出阶段和动作。前端优先读结构化动作，缺失时看 `restrictions`，兼容期保留旧响应字段。用同码不同文案、不同码同文案各一例确认结果，保证未决状态只允许对账。
- **目标与查询限制。** `src/modules/collection/plans.ts:42–45,224–228,397–412` 和 `managed.ts:136–139,238–255` 重复渠道映射、目标构造和限制顺序。`config.ts:96–110` 捕获所有异常后返回 undefined，可能把无法校验解释为无限制。复用同一纯函数，区分支持、明确的输入错误和意外异常。保留 `src/connectors/x/twitterapis.ts:221–249` 的无效目标拒绝与后续长度限制。先用 `tests/unit/collection-capabilities.test.ts` 和 `rmed-readiness.test.ts` 验证预览和提交给出一致原因。
- **来源 PATCH。** 本地捕获 `src/modules/collection/routes.ts:41–59,376–382` 注册的请求体，与 `packages/contracts/src/collection.ts:464–475` 的 `SourceUpdate` 序列化后深比较，当前完全相同，均为 14 字段、必填 revision、禁止额外字段。`tests/unit/source-contracts-and-budget.test.ts:11,20–22` 只验证共享定义。让路由直接消费它，删除内联副本。保留锁、版本冲突、空白标签、字段级权限与来源适用性检查。定向核对缺 revision、额外 target、允许置空和全空白 label。
- **评论阈值。** `packages/contracts/src/collection.ts:159–160` 和 `intelligence.ts:33–34` 重复定义上界。Web 的 `features/explore/CollectionPage.tsx:184–185`、`features/monitors/MonitorWizardDrawer.tsx:144–145` 和 `Tracking.tsx:262–263` 各自构造参数。先共享不引入运行时 schema 的数值边界和输入归一化。保留零值、未填、关闭评论后清空、替换已有筛选四种语义。连接器仍负责平台过滤，调度仍需确认来源能力。

## 前端依赖与状态

### 公开话题续页和直链

**已复现后端拒绝，页面路径经静态核对。** `features/topics/OpenTopicsPage.tsx:98–124,694–702` 未选日期时续页只设置 cursor，`api/queries.ts:178–186` 不会补绝对窗口。直接调用 `src/modules/intelligence/open-topics.ts:281–289` 的 `readOpenTopic`，带 cursor 省略 from/to，在查库前即收到 `422 Pagination requires the returned absolute window`。现有 `tests/integration/open-topics-postgres.test.ts:206` 也要求拒绝这种请求。

还有两个独立缺陷。选了日期时，页面第 126–133、151–155 行只把有游标的页放进追加列表，切换后第一页会丢失。`api/queries.ts:142–150` 只拉 24 个话题，页面第 253 行却把不在这 24 项里的 slug 判成已下架。服务端列表有 `nextAfter`，详情有自己的 404。

将窗口和续页游标一起保存在分页查询中，沿用首个成功响应的 `topic.window.from/to`。从第一页开始按 ID 去重，范围键包含账号代次、slug、日期、社区与搜索词。直链以详情结果判定，目录缺项不代表下架。保留明确选择的示例模式。扩展 `api/queries.test.ts`，检查 20 + 1、跨页重复、切筛选、换账号、第 25 个 slug 和真实 404。

### HTTP 兜底制造了假成功

本地用 `api/client.ts:220–248,273–280` 的 `fetchImpl` 注入响应，结果如下。没有访问外部网络。

| 输入 | 实际返回 | 应保护的行为 |
|---|---|---|
| 200、JSON 正文仅为 `{` | `ok` 且 data 为 null | 预期有 JSON 的成功响应解析失败时显式报错 |
| 202、同样的坏正文 | `accepted` 且 data 为 null | 区分合法空体与损坏正文，保留有效 Retry-After |
| 409、同样的坏正文 | `ApiError 409 HTTP_409` | 继续以 HTTP 状态和请求 ID 报错，保留冲突分类 |
| 在异步读取正文时切换账号代次 | 旧响应仍返回 `ok` | 在交付结果前再检查代次，防止迟到响应进入当前界面 |

第 228 行在读正文之前检查代次，第 234–236 行把读取、取消与解析异常一起折成 null。先扩展 `api/client.test.ts:66–82` 的慢响应夹具，模拟响应头到达后再切换会话。对合法 204、无正文、主动取消和错误正文分别断言，保留原有取消信号、重请求并发限制和写入幂等。实验只证实客户端能返回旧结果，没有证明具体页面发生跨账号展示。

### 用两次小迁移打断三对目录互引

三个功能目录间有 11 条直接 import。按目录聚合后，reading、monitors、explore 两两双向。未据此断言存在文件级运行时循环。`.dependency-cruiser.cjs:52–71` 和根 `package.json` 中的 `lint:arch` 主要检查后端边界，Web 的 Knip 不负责这条依赖方向。

| 当前依赖 | 导入位置，均相对 `apps/web/src/features/` | 处理方式 |
|---|---|---|
| explore → reading，monitors → reading | `explore/discoveryScope.ts:2`、`monitors/MonitorEvidencePane.tsx:5`、`monitors/MonitorSupply.tsx:13` | 从 `reading/community.ts:1–35` 分离社区名、UTC 日窗口和供给标签，类型直接取共享契约。底层函数不导入页面 |
| explore → monitors | `explore/CollectionPage.tsx:17` | 将 `monitors/parseMonitorPrompt.ts:230` 的 `parseBackfillTarget` 与必要依赖移入采集目标解析。监测提示词解析留在原域 |
| reading → monitors，reading → explore，monitors → explore | `reading/CommunityView.tsx:5`、`CommunityUpdate.tsx:9–15`、`CommunityAnalyticsGrid.tsx:1`、`monitors/MonitorsPage.tsx:10`、`MonitorDetailCanvas.tsx:8` | 先保留有效页面组合。前两行处理完即可消除三对双向引用 |

之后按行为拆组件。先将 `explore/CollectionQuote.tsx:17–101` 的报价与确认逻辑从展示层移出，保留第 66–72 行重核来源、版本、金额和请求数。再按 `CollectionPage.tsx:243,641,879,1076` 的表单、来源、任务和批次边界拆分，路由参数仍由页面协调。避免把 1,373 行整体搬到一个大 Hook。复用现有 `community.test.ts`、`discoveryScope.test.ts`、`parseMonitorPrompt.test.ts` 和 `CollectionQuote.test.ts`。

### 同一份服务端状态只维护一个定义

| 对象 | 证据与改法 |
|---|---|
| 报告状态 | `features/explore/AnalysisStream.tsx:157–165` 和 `ReportRunWorkspace.tsx:43–62` 读取同一路径，均按 queued/running 每 2.2 秒轮询，却用 report-status 与 report 两个键。统一查询键和状态判断，取消、重试后更新同一缓存。保留 id、账号代次及各页自己的展示状态 |
| 个人额度 | `features/explore/collectionModel.ts:8–19` 与 `CollectionAnalyticsWidgets.tsx:14–25` 定义完全重复。`CollectionPage.tsx:626–637` **已经传入 mine=true**，`features/publication/Operations.tsx:11–20,61` 也读取同一接口。先复用 Allowance，再从 `src/modules/collection/policy.ts:278–292` 提取共享响应类型。预留请求和已执行请求是不同指标，不能合并成一个数字 |
| 幂等键 | `features/monitors/parseMonitorPrompt.ts:262–268` 与 `api/client.ts:167–173` 都生成键，向导和跟踪分别用两套。让新操作共用生成器，保留已有键、同一操作重试复用、自动任务确定性键。不要在请求重发时重新生成 |

## 需要先验证的边界

### 两个研究入口共用额度，锁的范围不同

**待验证。** `src/modules/research/routes.ts:82–100` 将独立研究任务绑定到用户。`tasks.ts:674–675,691–715,754–777,843–853` 创建和重试时锁定 `app_user` 行，按 `adhoc_owner_id` 统计 queued/running。`analytics-runs.ts:236–250,309–321` 对同一张任务表、同一个主体、同样的 5 个活跃任务上限，使用另一把 `analytics-admit:` 事务锁。`src/modules/access/sql.ts:61–75` 的会话刷新只是读取。

最小验证是在隔离 PG16 为一个 viewer 预置 4 个活跃任务，暂停 Worker 消费，用两个连接分别从两个入口并发提交独立请求，覆盖新建与重试。应只增加 1 个活跃任务，另一个受限。相同幂等键重放不能再次占位。用事务同步控制交错，不能靠偶发超时判定。若证实竞态，统一用户级准入锁、计数和加锁顺序。保留项目与监测各自的范围、管理员例外、独立 CPU 任务边界以及执行前授权。

### 导出结果和证据跨越两个快照

**待验证。** `src/modules/research/analytics-runs.ts:254–280` 在受限的可重复读事务内验证输入并读取结果，导出第 324–340 行随后重新取任务并另开事务取证据。第 78–89 行加载清单、重编译范围、校验数量，`analytics-input.ts:207–215` 从当前内容读取标题与正文。若两个读取之间同一 ID 的正文改变，数量校验无法单独证明结果和证据属于同一版本。

在 `tests/integration/analytics-runs-postgres.test.ts` 增加并发变更例，参考 `r6-full-matrix-postgres.test.ts:153–158`。固定 ID、改变正文，同时验证撤权。可接受结果为同一授权快照内的完整导出，或明确拒绝。不能混合新旧内容。若复现，把结果验证和证据准备放入同一次有界读取，退出事务后再发送流，避免慢客户端长期占库。保留导出权限、摘要、模块选择、到期与 complete 尾标检查。

### 权限判断的收口顺序

`src/modules/collection/routes.ts:363–367,432–441` 的创建、删除，以及 `import.ts:74–82` 的导入，声明允许带 `sources:write` 的机器主体进入，处理器又要求浏览器。策略解析见 `apps/api/src/route-policy.ts:17–26,53–68`。这是声明与处理器分工冲突，当前处理器仍会拒绝机器写入。

先在现有鉴权用例中固定无凭据、无效令牌、有效但无权限令牌、具备 scope 的机器主体、浏览器管理员五类结果。改成 `browserOnly` 会让 `apps/api/src/app.ts:238–240` 在解析令牌前就拒绝请求，可能改变 401/403。核实外部契约后再统一声明。保留 `routes.ts:68–88,376–382` 的 PATCH 字段级判断、来源绑定、MFA 以及事务内重新授权。这里不能直接删除处理器里的拒绝分支。

### 后台预计算与进程职责

**先查单社区快照的真实消费者。** `src/modules/intelligence/routes.ts:130–141,163–175` 在进入预计算目录前把访客交给公开投影。授权用户读取裸窗口的单社区快照时，`precomputed.ts:240–247` 会按来源范围或受众返回 restricted / not_ready。第 346–348、502–514 行的访客快照查询仍有直接测试 `tests/integration/community-directory-postgres.test.ts:128–144`，在当前 HTTP 入口未找到触达路径。

后台仍按 `precomputed.ts:31–37,135–137,172,195–206` 建立单社区任务，按 7、30、90 天计算。`src/modules/research/precomputed.ts:18–24` 每个窗口运行三个分析模块。若 30 个社区各完成一轮深度分析，合计 270 次模块计算。这个数是条件推算，不能折算为已浪费的 CPU 时间。

先通过目录和详情接口覆盖访客、普通登录、受限来源与监测范围，保留 `apps/web/src/features/reading/useCommunityDirectory.ts:50–64` 消费的两种响应。再分开统计单社区键的生成量、读取量、历史证据引用和后台耗时。只有确认没有消费者时，才单独停止新计算并保留旧引用的读取期。baseline30 总览、监测快照、ACL 失效和证据重验继续保留。

**API 只需要向任务运行时发出有限指令。** `apps/api/src/server.ts:49–52` 关闭内嵌后台任务，`app.ts:119,316–332` 仍构造完整运行时。`src/modules/research/tasks.ts:61–63,115–117` 中，未启动时 wake 直接返回，cancel 只查当前进程控制器。生产形态下真正的 Worker 在 `apps/worker/src/main.ts:42–47`。未发现 `researchPool` 的传入点。先去掉无调用方的选项，路由仅依赖所需指令。保留测试的内嵌模式、数据库通知与轮询、取消代次、租约恢复和优雅关停。没有证据表明当前启动了两套消费循环。

## 文档和用户文本

先纠正下面能用代码和已有用例确定的事实。预算与访客导入涉及产品取舍，单独记录决定后再改。计划中标明“待实施”的目标、状态页的带日期快照以及部署资源的历史命名，均不按过期实现清理。

| 位置 | 建议改成的事实或行动 | 对照依据 |
|---|---|---|
| `docs/contracts.md:145` | 监测概览前窗取决于观测状态，可为 unobserved、observed_partial、complete。有观测可返回前值。保留变化率的单位说明 | `src/modules/intelligence/analytics.ts:254–262,279–284,305–309`，`tests/integration/analytics-scope-postgres.test.ts:113–117` 明确断言前值为 1 |
| `docs/contracts.md:158,160` | 登录用户的成对 from/to 可带 monitorId。window 带 monitorId 或 excludeRootIds 时走实时社区报告。匿名范围和裸窗口单列 | `src/modules/intelligence/routes.ts:158–175`、`tests/integration/community-directory-postgres.test.ts:188,200–203` |
| `docs/contracts.md:173` 与社区更新提示 | 100 是快捷选项。社区更新页默认 10,000，手填按 10,000 截断。改称本页上限。特定渠道与目标的手动批次可达 50,000，最终仍按报价和权限确认。定时扫描单独说明 | `apps/web/src/features/reading/CommunityUpdate.tsx:30–36,84,102–115,132`、`packages/contracts/src/collection-budget.ts:44–47`、`apps/web/src/features/explore/LiveQuoteForm.tsx:25` |
| `docs/contracts.md:10–11`、`docs/development.md:32–42` | 补充可选语义合并、比较立场、模型目录、无模型降级和缓存条件。未配置模型时通过测试不能证明真实推理成功 | `src/modules/research/semantic-issues.ts:40–59`、`sentiment-stance.ts:124–127`、`analytics-runs.ts:118–120`、`scripts/build-api.mjs:8–10`、`tests/unit/analytics-modules.test.ts:53–67` |
| `apps/web/MAP.md:10`、`apps/web/src/app/router.tsx:31,40–41,58–65` | `/topics` 进入广场，`/topics/published` 跳到 `/read`，`/topics/:slug` 才是公开话题详情。旧故事入口重定向至趋势信息流 | `ReadingLibrary` 和 `OpenTopicsPage` 的实际挂载位置及首页旧链接 |
| `src/modules/collection/plans.ts:92–93` | 缺渠道凭据时提示联系管理员，去掉页面中找不到的 Settings → Provider Keys 指引。不要把 Machine Key 当作渠道凭据 | `apps/web/src/features/publication/Operations.tsx:94–101` 与 `src/modules/collection/credentials.ts:234–246` |
| `scripts/check-docs.ts:129–141` | 基线跟踪的 14 份 Markdown 中，PRODUCT.md、apps/web/DESIGN.md、apps/web/MAP.md 未纳入链接检查。可直接扩展现有入口 | 补扫这三份共 53 个仓内链接，文件路径有效。链接有效仍需按上述行为核对文案 |

## 保留与验收

### 不随清理删除的能力

- [不变量](invariants.md) 覆盖的默认拒绝、会话与机器主体隔离、对象与来源权限交集、单一内容写入、预算原子预扣、未决费用只对账、租约、表所有权和已应用迁移。预览与执行之间状态会变化，执行时重新检查有必要。
- 动态 CPU 入口、脚本与运维命令。核对 `src/platform/cpu-executor.ts:30,61`、`src/modules/collection/commit.ts:92`、`src/modules/research/tasks.ts:383,418`、`src/modules/feed/story-routes.ts:105`、`src/modules/access/mfa-cli.ts:23` 和 `src/modules/collection/credential-rotation.ts:48`。保留构建时复制的 Python 与迁移资产。
- 后端扫描的 207 个 TS 文件中，沿应用、脚本和动态入口及相对导入追踪到 205 个。其余为测试使用的 `packages/contracts/src/community.examples.ts` 与环境声明 `src/types/nlp.d.ts`。根包 17 个运行依赖均有引用。未找到整批移除后端文件或依赖的依据。
- 完整保留已有外部 API、幂等历史、收费 Run 恢复、证据坐标、旧链接跳转和用户明确选择的示例话题。修复一处错误的兜底时，不连带移除有业务意义的降级路径。

### 后续每批的最小验证

| 改动 | 首选验证 |
|---|---|
| 仅文字和链接 | `npm run lint:policy` |
| Web 请求、算法和状态 | 在 `apps/web` 运行对应 Vitest 文件，例如 `npm --prefix apps/web run test -- src/api/client.test.ts src/api/queries.test.ts`。删除分支后复查 Knip，再按手册完成 Web 检查 |
| 后端内部实现和门面 | `npm run check`，关注未解析导出、表归属和 OpenAPI 鉴权。权限改动追加真实拒绝路径 |
| 监测和预算 | 在已配置的临时 PG16 中运行 `npm run test:postgres -- tests/integration/monitor-plans-postgres.test.ts tests/integration/purchase-budget-postgres.test.ts`。按改动另选 `collection-entry-parity-postgres.test.ts`、`monitor-schedule-postgres.test.ts` |
| 研究准入和导出 | 隔离 PG16 选择 `analytics-runs-postgres.test.ts`、`r6-research-task-auth-postgres.test.ts` 与新增交错用例。取消和重启单独用 `rfix-research-cancellation-postgres.test.ts`、`rfix-research-recovery-postgres.test.ts` |
| 共享契约、生命周期与正式发布 | 依 [开发手册](development.md) 对同一候选执行联合检查、构建和必要冒烟。正式发布保留完整 PG16 回归、备份和回滚点 |

每批只复查本批改变的指标。第一批看五个名字是否退出生产代码，监测看同输入的估算差是否为零，Web 看三对双向引用是否消失。下一次增加类似评论阈值的功能时，记录要手写几次规则、修改几个业务入口，和上面的提交对照。减少必要的验证或压低文件总数都不能说明开发变容易。

### 本轮验证记录

| 已完成的检查 | 结果 |
|---|---|
| `npm run lint:policy` 指向本报告所在工作树 | 通过。检查 12 份 Markdown，链接、私有路径和迁移策略均通过 |
| `npm run lint:arch` | 通过。239 个模块、1,352 条依赖，表归属检查通过 |
| `npm --prefix apps/web run knip` | 通过。未据此排除运行时不可达分支和样式残留 |
| `node_modules/.bin/tsc --noEmit --noUnusedLocals --noUnusedParameters --pretty false` | 额外严格检查未通过。唯一诊断为 `tests/integration/project-analysis-postgres.test.ts:54:9` 的 TS6133。该命令比仓库默认类型检查多两个选项 |
| 本地函数与响应夹具 | 复算监测需求，捕获来源 PATCH 注册定义，复现缺窗口 422、损坏 JSON 假成功、正文读取期间会话变化，以及旧异常检测输出 |
| 仓库只读核对 | 提交历史、模块具名导入、动态入口、页面路由、CSS 类名、文档与测试断言交叉检查 |

本轮只新增审计报告。未修改业务实现、测试、配置或迁移，未连接生产、发起真实采集、运行数据库回归、浏览器走查或发布构建。文中提及的既有集成测试是可复查的断言和后续验证入口。
