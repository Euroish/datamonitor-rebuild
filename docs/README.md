# 产品边界与文档索引

SIFTLINE 是以采集与持续监控为核心的公开数据分析产品：用户通过资讯/社交阅读、监测变化、分析与可视化、AI 发布情报消费可追溯资料。`research` 是内部能力命名，不要求用户先建项目或学习研究流程。重点是准确可用的结果与来源证据，不做通用新闻搬运、SEO 排位或无法核验的 AI 评分。

- AI 行业情报的目录、同步、发现、审核已[开发冻结](plans/v2-reconstruction.md#ai-行业情报开发冻结)：保留现有实现和数据，不扩功能或专属 UI；现有运行开关不变。
- 读取只访问库内已有证据，不暗中触发付费。付费采集先估价、核对授权与预算。
- 分开发布时间、源端观测时间和采集时间；样本量或样本内份额不称为全网覆盖，缺测不当作零。
- 热榜和火花线基于真实观测，跨平台不直接混加原始互动；分析、提醒和 AI 摘要能回到授权范围内的原文或评论。

## 当前入口

先读[当前状态](status.md) → [主计划](plans/v2-reconstruction.md) → 当前任务的契约/领域设计。R1–R5 后端剩余项只读[收尾清单](plans/backend-followups-r1-r5.md)；R6/R7 保持并行，不用旧轮次待办阻塞已具备能力的接入。

| 文档 | 用途 |
|---|---|
| [当前状态与验证](status.md) | 已提交基线、R6/R7 并行工作区、当前运行环境与已做验证；接入前先读 |
| [二开重构主计划](plans/v2-reconstruction.md) | 交接后的总体决策与 R6/R7 推进边界；R1/R4、R5.A/B/C 已有实现，不整轮返工 |
| [R1–R5 后端收尾](plans/backend-followups-r1-r5.md) | 结果授权/持久长任务、冷准入/DTO、保真/容量及公开运行的唯一剩余清单；按风险/消费点补 |
| [R med · 供给解耦与数据贯通](plans/research-readiness-rmed.md) | 已交付的供给收敛、有限期 raw、L2 口径、RSS 与翻译，以及剩余覆盖/执行验收 |
| [R6 · 深度分析与证据决策](plans/deep-analysis-r6.md) | 共现候选矩阵、需求与竞品闭环、关系/变化、引用简报；实现与验收分列 |
| [R7 · Web 产品化](plans/web-productization-r7.md) | 独立 worktree、已具备原型、真实阅读/RSS/监测/分析切片与联验门禁；不等 R6 全部完成 |
| [R Open · 兴趣驱动的开放数据产品](plans/r-open.md) | 预设主题的匿名阅读、趋势到证据、主题内搜索与按需保存；复用采集，只补必要公开读边界 |
| [产品事实](../PRODUCT.md) | 公开数据分析定位、采集/监控核心、平衡审美基线、服务端优先、2–5 秒端到端期望与桌面暂缓 |
| [Web 产品与可视化设计](plans/client-product-design.md) | 锁定的四家融合视觉基线（排除过软与过硬极端）、三大核心屏、字段展示、证据焦点与动效规范 |
| [Web 技术设计](plans/web-desktop-architecture.md) | 前端基线栈、RSS/信息流与分析全字段矩阵、高并发同步/异步调用、可扩展图表架构与 AI 防腐硬门禁 |
| [前端参考研究](plans/frontend-reference-research.md) | 锁定的四家核心产品/可视化标杆、工程库与 AI 防腐工具链选型证据 |
| [开发手册](development.md) | 本地启动、快速检查、PG16 和 CI |
| [架构](architecture.md) | 模块和表所有权、拓扑与 IO 边界 |
| [核心不变量](invariants.md) | 必须保留的业务与安全行为 |
| [数据与 API 契约](contracts.md) | 语义、兼容性与路由发现 |
| [采集、监测与算力边界](plans/backend-monitoring-and-compute-refactor.md) | 当前供给/回收/刷新与资源语义；不再重复维护旧 A–F/C1/C2 施工顺序 |
| [分析扩展与前后端契约](plans/analysis-and-client-contract.md) | R6/R7 共用的范围、字段、执行、版本化结果与证据语义；长任务按需，工作集/Agent 后置；新增协议未实施 |
| [独立运行手册](plans/production-readiness.md) | 账号生命周期、故障、恢复、Apify/TwitterAPIs 生产接线与切流门禁 |

## 历史与设计的边界

[历史归档](archive/README.md)保留旧主计划诊断、旧 R4 状态/实验与旧供给规格，仅追溯时读取；不默认加载，不恢复为待办。R6/R7 和分析/产品规格是活跃设计，新增协议仍需落到源码/TypeBox；以[状态](status.md)、[现行契约](contracts.md)和实际代码区分已实现与拟议。
