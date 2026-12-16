# 文档总索引

**当前阶段：[RFrontend 产品与交互设计](plans/rfrontend.md)。** V3 负责后端与生产门禁；RFrontend 负责公开入口、阅读、分析工作台和原 S11 消费验收。

## 阅读顺序

1. [产品定义](../PRODUCT.md)：能力、术语与用户选择权。
2. [当前状态](status.md)：源码、生产快照和待实施能力。
3. [V3 总方案](plans/backend-consolidation-v3.md)：现有算法、返工来源、后端阶段依赖、SQL与异步契约。
4. 按任务读取架构、契约、不变量和开发手册。

## 活跃文档

| 文档 | 权威范围 |
|---|---|
| [产品定义](../PRODUCT.md) | 产品能力、模块与可配置范围 |
| [当前状态](status.md) | 当前实现、部署与实测时间 |
| [后端架构](architecture.md) | 所有权、数据链、SQL 与运行边界 |
| [数据与 API 契约](contracts.md) | 已实现语义与待实施的可组合接口 |
| [核心不变量](invariants.md) | 鉴权隔离、唯一写入口、原子预扣、未决费用与迁移 |
| [开发手册](development.md) | 定向验证、隔离 PG16 与编译冒烟 |
| [生产运行手册](plans/production-readiness.md) | 部署、备份、恢复、出口、注册和回退 |
| [V3 总方案](plans/backend-consolidation-v3.md) | 后端实施顺序与生产验收门禁 |
| [RFrontend](plans/rfrontend.md) | 前端目标与原 S11 F–I 验收 |

## 历史归档

六份 R6/R7 阶段计划位于 [archive/r6-r7](archive/README.md)。早期 11 份归档继续保留。

新方案完整继承主题、情绪、痛点、对比和证据能力。重复名称与实现按消费者迁移清理。历史阶段的状态和数字按原记录时间解释。

事实维护在对应权威文档。拟议能力标为目标或待实施。Web 工作树的 `apps/web/DESIGN.md` 与 `MAP.md` 分别维护视觉规则和实现地图。
