# 历史归档

**本目录只供追溯。当前事实读 [状态](../status.md)，后续工作只按 [后端整合 V3](../plans/backend-consolidation-v3.md) 推进。** 历史文档中的状态、技术取舍与门禁按原记录日期解释。

## 1. R6/R7 阶段计划（2026-12-06 归档）

本轮从活跃区迁入以下六份计划。每份增加归档标识，修复相对链接，正文保留历史记录。有效规则的继承位置见表。

| 历史文件 | 归档原因 | 有效内容继承位置 |
|---|---|---|
| [v2-reconstruction.md](r6-r7/v2-reconstruction.md) | 全局里程碑和优先级过期，多条并行路线冲突 | V3 的事实基线、后端优先阶段和模块边界 |
| [deep-analysis-r6.md](r6-r7/deep-analysis-r6.md) | 已发布与未部署混写；阶段计划已由 V3 接管 | 契约的采样、证据与导出；V3 保留独立主题、情绪、痛点和对比模块 |
| [web-productization-r7.md](r6-r7/web-productization-r7.md) | 分支号和切流状态过期；实施顺序改为后端优先 | 保留工程与可访问性要求；用户在后端验收后主导前端设计 |
| [email-registration-r-reg.md](r6-r7/email-registration-r-reg.md) | 实现已部署，剩余为配置与真实收码验收 | 契约的注册事务与预算；生产手册的启用顺序 |
| [translation-r-trans.md](r6-r7/translation-r-trans.md) | 已运行却仍写未部署；仅内存/仅MTran限制与新要求冲突 | 契约的片段/权限/缓存规则；V3 的持久任务与新翻译器 |
| [r-bug.md](r6-r7/r-bug.md) | 修复已提交；旧阶段计划无法覆盖本轮系统整合 | 状态页的实际提交/产物；V3 的遗留缺陷；生产手册的注册及X费用门禁 |

归档记录保留原阶段的预算、性能和测试结果。新事实统一维护在活跃文档，旧验收数字留作历史证据。

## 2. R5 收口与 R6/R7 准备期（`r5-r6-prep/`）

- [R Fix](r5-r6-prep/r-fix.md)：收藏、raw到期、研究权限/输入、证据及租约修复。
- [R med](r5-r6-prep/research-readiness-rmed.md)：供给注册表、采集上限、raw重映射、分析材料、RSS与翻译。
- [R Open](r5-r6-prep/r-open.md)：人工主题公开投影和撤权规则；该产品主流程在V3退役。
- [采集/监测/算力](r5-r6-prep/backend-monitoring-and-compute-refactor.md)、[分析/客户端契约](r5-r6-prep/analysis-and-client-contract.md)：阶段边界和早期设计。
- [旧产品设计](r5-r6-prep/client-product-design.md)、[旧客户端架构](r5-r6-prep/web-desktop-architecture.md)、[参考研究](r5-r6-prep/frontend-reference-research.md)：视觉和交互决策的历史来源。

## 3. R1–R5 交接快照（`r1-r5/`，提交 `05b237e`）

- [旧主计划](r1-r5/v2-reconstruction.md)。
- [旧采集/监测/算力规格](r1-r5/backend-monitoring-and-compute-refactor.md)。
- [旧状态与R4实验](r1-r5/status.md)。

本轮也检查以上11份既有历史文件的链接与归档身份，仅修复迁移产生的导航和失效锚点，保留原始技术与数值记录。
