# 后端架构

[API](../apps/api/src/server.ts) 与 [Worker](../apps/worker/src/main.ts) 分开运行，PG16 持久化状态。Web 通过 Caddy 把同源 `/api/v1` 映射为服务端 `/v1`。[运行快照](status.md)记录部署，[契约](contracts.md)记录接口语义。

## 数据路径

1. **采集。** [计划](../src/modules/collection/plans.ts)解析目标、来源、窗口、需求与费用。调度创建作业，派发重验准入和预扣。连接器执行网络请求；[分页提交](../src/modules/collection/commit.ts)校验租约并记录内容、批次、检查点、计量和停止原因。付费 Run 与本地提交分开恢复。
2. **内容。** `commitContentBatch` 维护规范内容、发现关系、观测和版本。多个来源可以指向同一内容。权限筛选在发现关系上执行。分析去重和来源归属使用不同计数。
3. **阅读。** [召回](../src/modules/feed/queries.ts)按授权、阅读类型、时间分层选候选，再水合；[排序](../src/modules/feed/ranking.ts)与[轮次](../src/modules/feed/sql.ts)固定 picks。续页重验可见性。近期已读项排后，显式 excludeIds 排除。翻译缓存与任务独立于原文。
4. **计算。** [预计算](../src/modules/intelligence/precomputed.ts)服务常用范围。[即时查询](../src/modules/research/analytics-query.ts)处理小聚合，复杂路径提交持久任务。[分析运行](../src/modules/research/analytics-runs.ts)按输入快照、模块、参数与方法版本组织结果。模块可独立发布。老同步路由通过持久任务等待 Worker。
5. **核验。** 图表节点关联原文引用。读取时重验用户、来源、批次、内容版本与投影。翻译只辅助阅读，证据使用原文坐标。

## 资源与并发

API 连接池 6；Worker 数据池 4、控制池 1。控制池负责认领与续租。研究、预计算和监测重查询共用单并发许可。网络和 CPU 工作放在发布事务外，短事务核对租约、尝试次数与输入版本。

Piscina 的 fast 通道处理采集准备，long 通道处理分析。主题模型由 long 通道启动 Python/scikit-learn 子进程；Node 保留文档映射与证据坐标。MTran 由翻译任务与预热共享，预热最多占一个槽。实际配置查部署环境和[开发手册](development.md)。

## 模块与表所有权

| 模块 | 职责 |
|---|---|
| access | 身份、会话、Machine Key、MFA、授权与审计 |
| collection | 来源、采集任务、Run、批次、预算、费用与 raw |
| content | canonical、discovery、observation、授权内容查询、特征与翻译 |
| intelligence | monitor、社区、集合、预计算层与脏桶 |
| research | 分析运行、模块结果、抽样、原文证据和导出 |
| projects | 项目成员与项目范围 |
| feed | 阅读召回、排序和行为 |
| workspace | 收藏、笔记和保存查询的现态 |
| platform / shared | 执行原语 / 无数据库依赖的算法 |
| apps/api / apps/worker | HTTP 装配 / 后台装配 |

所有者执行本域写入。跨域调用公开 `index.ts`。`commitContentBatch` 保持唯一内容写入口。

存量表权限与跨域查询边界见[不变量](invariants.md)。下一步分区覆盖、发布版本和前端消费设计见[交付计划](plans/product.md)。
