# 产品边界与文档索引

SIFTLINE 是以采集与持续监控为核心的公开数据分析产品：用户通过资讯/社交阅读、监测变化、分析与可视化消费可追溯资料。`research` 是内部能力命名，不要求用户先建项目或学习研究流程。重点是准确可用的结果与来源证据，不做通用新闻搬运、SEO 排位或无法核验的 AI 评分。

- AI 行业情报的目录、同步、发现、审核已[移出主线](plans/v2-reconstruction.md#ai-行业情报已移出)，仅保留仓外离线归档和不可改写的迁移历史。
- 读取只访问库内已有证据，不暗中触发付费。付费采集先估价、核对授权与预算。
- 分开发布时间、源端观测时间和采集时间；样本量或样本内份额不称为全网覆盖，缺测不当作零。
- 热榜和火花线基于真实观测，跨平台不直接混加原始互动；分析、提醒和 AI 摘要能回到授权范围内的原文或评论。

## 当前入口

先读[当前状态](status.md) → [主计划](plans/v2-reconstruction.md) → 当前任务所在领域。[R Fix](plans/r-fix.md) 与 R6 首阶段后端已部署：完整授权存量统计及最多 5,000 条分层文本投影分析；项目研究已验真实浏览器、115,045 条完整范围和实际 5,000 条文本/证据；监测入口真实语料、R7 客户端及并发/性能联验仍待完成。

| 文档 | 用途 |
|---|---|
| [当前状态与验证](status.md) | 仓库、隔离验证、运行镜像与持续部署分别记录 |
| [二开重构主计划](plans/v2-reconstruction.md) | 产品、结构与开发顺序 |
| [R Fix · 后端链路收口](plans/r-fix.md) | 已完成的正确性、生命周期、恢复与测试减重记录 |
| [R med · 供给解耦与数据贯通](plans/research-readiness-rmed.md) | 已交付的供给收敛、有限期 raw、L2 口径、RSS 与翻译，以及剩余覆盖/执行验收 |
| [R6 · 全范围统计与分层文本分析](plans/deep-analysis-r6.md) | 用户确认的首阶段需求、现有限制与待验证边界 |
| [R7 · Web 产品化](plans/web-productization-r7.md) | 独立 worktree、真实阅读/RSS/监测切片与分析依赖 |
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
| [分析扩展与前后端契约](plans/analysis-and-client-contract.md) | R6/R7 的范围、字段、执行和证据语义；拟议协议不等于现行接口 |
| [独立运行手册](plans/production-readiness.md) | 账号生命周期、故障、恢复、Apify/TwitterAPIs 生产接线与切流门禁 |

## 历史与设计的边界

[历史归档](archive/README.md)保留旧主计划诊断、旧 R4 状态/实验与旧供给规格，仅追溯时读取；不默认加载，不恢复为待办。R6 首阶段需求以[其计划](plans/deep-analysis-r6.md)为准；R7 设计基线已确认，但独立前端尚未发布。以[状态](status.md)、[现行契约](contracts.md)和实际代码区分实现、验收与发布。
