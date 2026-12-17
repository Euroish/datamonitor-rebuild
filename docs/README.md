# 文档索引

| 问题 | 唯一维护位置 |
|---|---|
| 什么决定产品方向和功能取舍？ | [产品总纲](../PRODUCT.md) · 四项核心竞争力、用户需求和体验标准 |
| 线上实际跑了什么、数据缺在哪里？ | [状态页](status.md)，保留最近一次带日期、范围和方法的快照 |
| 下一个端到端交付是什么？ | [产品改造计划](plans/product.md)，含案例、契约增量和验收 |
| 哪个模块负责写入和计算？ | [架构](architecture.md) |
| 接口今天返回什么？ | [语义](contracts.md) · [类型](../packages/contracts/src/) · 运行服务的 `/v1/openapi.json` |
| 哪些行为需要保护？ | [不变量](invariants.md) |
| 如何验证、发布、恢复？ | [开发手册](development.md) · [运行手册](plans/production-readiness.md) |
| 如何找旧方案与发布记录？ | [Git 归档入口](archive/README.md) |

Web 本地导航在 [apps/web/MAP.md](../apps/web/MAP.md)，视觉与交互规范在同目录 `DESIGN.md`。产品决策回写本分支。交付后把真实行为移入契约，实测移入状态，移除已完成计划。
