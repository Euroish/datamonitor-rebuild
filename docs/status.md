# 当前状态 · R1–R5 交接

**代码基线：`main` / `05b237e`（`feat: refresh monitoring evidence and coordinate hydration`）。** 本页以源码、提交和本次实际运行核对，替代旧 R4 状态；不是生产放量或全部轮次完成证明。开发顺序看[主计划](plans/v2-reconstruction.md)，未完成项只在[后端收尾](plans/backend-followups-r1-r5.md)维护。

## 阶段结论

后端已具备阅读、监测计划、可恢复付费回收、精确监测窗口及已有分析/证据链，**可以进入 R6 深度分析与 R7 Web 的联合开发**。不再重做 R1/R4 或从 R5.A 开始排队。

- **仍有硬缺口：** research 长任务运行队列未持久化，完整结果授权生命周期未补齐，raw 长期保真及 R5.D 运行收口尚未完成。不能把“有任务表”宣传为重启可恢复，不能把“已知 Dataset 可续读”宣传为完整长期存档。
- **并行设计：** [R6](plans/deep-analysis-r6.md)、[R7](plans/web-productization-r7.md)及产品/分析契约由各自线程继续维护；新增 task type、范围准备、Web UI 等均未因有规格而实现。当前没有 `apps/web` 可发布产品。
- **研究整备：** [R med](plans/research-readiness-rmed.md) 的 M0–M4 与 R6/R7 并行，仍待实施：解除执行/凭证/容量等供应商硬编码，贯通字段/关系/观测→分析→DTO/证据，替换时同步减法。已离线复现 X `limit=30` 接受 40、长窗最新片偏斜、Kaix 两窗同 input 后过滤及 L2 样本窗口口径；本次只改研究与计划，不能视为问题已修复或覆盖/容量验收。
- **同步基线：** R5.C 已提交到 `05b237e`，不再等待合入；已同步产品/Web/分析文档中的后端事实，保留并行线程的设计、选型与新功能裁决。
- **冻结不变：** AI 行业情报仅维护安全、数据正确性和主链兼容，不新增功能/专属前端或改变运行开关。

## 已实现能力

| 轮次 / 提交 | 当前事实 | 直接证据 |
|---|---|---|
| R1 · `cf74d61`，后续持续收敛 | research 拥有范围/L1/L2/L3、任务/结果/证据；L2/L3 与 Feed 共用应用装配的 CPU 执行器；状态与结果分开读取。 | [research](../src/modules/research/)、[CPU executor](../src/platform/cpu-executor.ts)、[应用装配](../apps/api/src/app.ts) |
| R4 · `4e4afc4` | Feed/Stories 及监测专用读模型归消费者；Stories 重洞察在共享 Worker，基础阅读不等待；受限来源不复用公域结果。 | [feed](../src/modules/feed/)、[现行契约](contracts.md#4-信息流与长期监测) |
| R3 的监测/评论目标 → R5.A · `71c0495` | 同一计划编译用于预览/保存；新监测默认 new，显式板块×词（最多 20）、按来源调度/估算和共享源周期协调；预览不建源、不排队、不扣费。 | [provisioning](../src/modules/intelligence/provisioning.ts)、[monitor-plans 测试](../tests/integration/monitor-plans-postgres.test.ts) |
| R5.B · `5b9db06` | 共用有界 Apify 传输（16 MiB）；执行规格摘要/实际 build/终态回执；Kaix 每块最多 500 raw 行，offset 与内容/批次同事务推进；Run/回收拆槽与积压反压、锁外准备、部分失败回收及已知 Run 续读。 | [Apify client](../src/connectors/reddit/apify-client.ts)、[worker](../src/modules/collection/worker.ts)、[collection 测试](../tests/integration/collection-postgres.test.ts) |
| 分析增强 · `211a045` | L1/L2 补方法/证据与词项等结果，L3 请求样本上限 50,000、8 MiB 有界投影及截断说明；source_filter 显式旧 batch 绕开最近 200 展示上限，社区 query 进入 identity。 | [scope](../src/modules/research/scope.ts)、[tasks](../src/modules/research/tasks.ts)、[project-analysis 测试](../tests/integration/project-analysis-postgres.test.ts) |
| R5.C · `05b237e` | 非空块同事务保守推进来源 evidence/discovery 版本；独立刷新循环/丢通知补扫，原子 rollup 发布并核验实际输入；overview/posts 同一精确 from/to、freshness/指标分母及上期 unknown；人工/自动 hydration 共用授权/去重/预算，队龄调度保障回填机会。 | [refresh worker](../src/modules/intelligence/refresh-worker.ts)、[rollups](../src/modules/intelligence/rollups.ts)、[hydrate](../src/modules/collection/hydrate.ts)、[刷新测试](../tests/integration/monitor-refresh-postgres.test.ts)、[公平性测试](../tests/integration/collection-fairness-postgres.test.ts) |
| R2 / R5.D | **仅部分具备，不标整轮完成。** R2 运行记录/Worker/取消已有，持久认领/原子准入/完整授权仍缺；R5.D collection/monitor 停止等待已有，其余生命周期/常规启动职责与公开演练仍待补。 | [收尾清单](plans/backend-followups-r1-r5.md) |

迁移当前最大号 **074**、共 **74 个 SQL 文件**（历史号段不连续）；不改已应用路径/内容，不补编号空洞，新增迁移按实际最大号顺延。

## 本次实际验证

| 执行 | 实际结果与边界 |
|---|---|
| `npm run check`（本机 Node 22.23.3） | 通过：policy/ESLint/架构/类型/OpenAPI 与 **96 个单元测试**，0 失败/跳过；OpenAPI **152 路径 / 176 操作**，声明鉴权全覆盖；62 张写表/7 张敏感表校验通过。宿主版本低于手册 Node 24 要求，不据此声称 Node 24 全量快速检查已重跑。 |
| Node 24.22.3 容器 + 隔离 PostgreSQL 16.16 / ICU | 串行运行 `monitor-plans`、`collection`、`collection-fairness`、`monitor-refresh`、`project-analysis` 五个 `*-postgres.test.ts`：**51 项通过，0 失败/跳过**；覆盖预览/预算/Run 续读与分块/队龄、窗口与发布、刷新恢复/补采去重及现有分析。专用 loopback 临时实例与场景库已清理，不读应用数据库，不访问供应商。 |
| 文档归档后 | `npm run lint:policy` 通过，活动/归档链接、私有路径与迁移不变性校验通过；`git diff --check` 通过。源码与运行配置未改。 |

本次**没有**全量 PG 集成、编译冒烟、远端 CI、镜像代理/备份恢复、浏览器、付费采集或容量压测。96/51 是各自运行范围的结果，不是完成百分比。2–5 秒端到端目标仍需真实数据规模、并发与客户端联合验证。

## 上下文交接

默认只读本页 → [主计划](plans/v2-reconstruction.md) → 当前任务的契约/领域设计；做后端收尾再读[唯一待办](plans/backend-followups-r1-r5.md)。[架构](architecture.md)描述现行实现，[contracts](contracts.md)补已发布 API 语义，R6/R7 文档中的拟议路径不能直接当接口调用。

旧状态、R4 小样本实验、旧主计划诊断及 A–F/C1/C2 实施顺序已[归档](archive/README.md)；只在追溯时读取，不自动进入后续代理上下文，不恢复为当前待办。会话笔记、历史测试数字和旧部署/外部分支不是当前行为真源。
