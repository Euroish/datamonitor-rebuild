# 文档总索引

本目录按“现行事实 / 活跃计划 / 历史归档”三层组织。所有活跃文档遵循受控技术写作原则（ASD-STE100），严格区分**已部署**、**已实现未部署**与**待开发**状态。

## 阅读顺序

1. 先读[当前状态](status.md)，核对生产镜像、迁移号与各线实际进度。
2. 再读[主开发路线](plans/v2-reconstruction.md)，确认当前阶段优先级与模块边界。
3. 生产阅读缺陷先读 [R Bug 修复计划](plans/r-bug.md)。其他任务按范围选择 [R6 深层分析](plans/deep-analysis-r6.md)、[R7 Web 产品化](plans/web-productization-r7.md)、[R Reg 邮箱验证码注册](plans/email-registration-r-reg.md) 或 [R Trans 中文阅读层](plans/translation-r-trans.md)。
4. 涉及接口或数据库变更时，对照[API 契约](contracts.md)、[后端架构](architecture.md)与[核心不变量](invariants.md)。

## 现行事实文档（活体维护）

| 文档 | 职责 |
|---|---|
| [当前状态](status.md) | 生产容器、PG16 基线、已收口里程碑、未闭环缺口与回退边界 |
| [后端架构](architecture.md) | 单机拓扑、模块表所有权、采集/分析/派生事务与执行路径 |
| [API 契约](contracts.md) | 补充 OpenAPI / TypeBox 无法表达的权限、幂等、采样与证据语义 |
| [核心不变量](invariants.md) | 不可破坏的安全、数据、费用、迁移与依赖规则（INV-001 至 INV-009） |
| [开发手册](development.md) | 本地检查、隔离 PG16 集成回归、编译冒烟与运行入口 |

## 活跃计划与运维手册

| 文档 | 职责 |
|---|---|
| [主开发路线](plans/v2-reconstruction.md) | 总体阶段映射、停滞复盘、推进顺序与工程禁令 |
| [R Bug 修复计划](plans/r-bug.md) | 已部署阅读链路的根因、最小改动、同步/异步边界与并发验收。RB-01 已验收，阅读修复已部署待用户验收；注册配置与 X 收费对账待完成。 |
| [R6 计划](plans/deep-analysis-r6.md) | R6.0 SQL/轮询/多线程/僵尸代码治本，R6.1–R6.2 监测异步与单一综合分析 |
| [R7 Web 产品化计划](plans/web-productization-r7.md) | `feat/r7-web` 现状、视觉与技术规范、R7.1–R7.4 联调与上线切流 |
| [R Reg 邮箱验证码注册](plans/email-registration-r-reg.md) | 注册接口、异步发信、验证码事务与发布门禁。源码已验证，未部署。 |
| [R Trans 中文阅读层](plans/translation-r-trans.md) | 分析结果、帖子与评论翻译；同步缓存读取、有界异步调度、引用与权限规则。设计完成，待开发。 |
| [生产运行手册](plans/production-readiness.md) | 单套部署拓扑、备份恢复、Apify Relay / TwitterAPIs 出口与回退 |

## 历史归档（仅追溯读取）

已完成或被整合的早期计划统一保存在[历史归档](archive/README.md)：

- `archive/r1-r5/`：R1–R5 交接前快照（提交 `05b237e`）。
- `archive/r5-r6-prep/`：已部署收口的 `r-fix`、`research-readiness-rmed`、`r-open`、`backend-monitoring-and-compute-refactor`，以及已整合至 R6/R7 的旧设计文档。
