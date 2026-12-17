# 文档索引

| 问题 | 唯一维护位置 |
|---|---|
| 什么决定产品方向和功能取舍？ | [产品总纲](../PRODUCT.md) · 四项核心竞争力、用户需求和体验标准 |
| 线上实际跑了什么、数据缺在哪里？ | [状态页](status.md)，保留最近一次带日期、范围和方法的快照 |
| 下一步改什么？如何验收？ | [交付计划第 6 节](plans/product.md) · 页面、数据依赖和通过条件 |
| 如何改 Web？ | [设计规范](../apps/web/DESIGN.md) · [源码地图](../apps/web/MAP.md) |
| 哪个模块负责写入和计算？ | [架构](architecture.md) |
| 接口今天返回什么？ | [语义](contracts.md) · [类型](../packages/contracts/src/) · 运行服务的 `/v1/openapi.json` |
| 哪些行为需要保护？ | [不变量](invariants.md) |
| 如何验证、发布、恢复？ | [开发手册](development.md) · [运行手册](plans/production-readiness.md) |
| 如何找旧方案与发布记录？ | [Git 归档入口](archive/README.md) |

在交付计划中更新优先级。交付后，把接口行为写入契约。把生产实测写入状态页。保留未完成的验收项。
