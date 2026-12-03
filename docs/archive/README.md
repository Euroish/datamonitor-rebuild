# 历史归档

本目录保存已完成、已部署或已整合的历史计划文档。**归档文档仅用于追溯历史决策，不作为默认 Agent 上下文、现行状态或待办来源。**

当前工作入口：[当前状态](../status.md)、[主开发路线](../plans/v2-reconstruction.md)、[R6 深层分析计划](../plans/deep-analysis-r6.md)、[R7 Web 产品化计划](../plans/web-productization-r7.md)。

## 1. R5 收口与 R6/R7 准备期归档（`r5-r6-prep/`，2026-12-03 归档）

以下文档对应的后端工作已随提交 `04a3234` 与迁移 `084` 完成部署，或已整合进现行 R6/R7 计划：

- [R Fix 后端收口](r5-r6-prep/r-fix.md)：收藏现态、raw 30 天到期、研究授权/输入重验、证据索引、任务租约与优雅关停（已部署，`081`–`084`）。
- [R med 数据整备](r5-r6-prep/research-readiness-rmed.md)：供给注册表解耦 M0、采集上限与 X 时间片 M1、raw 保真重映射 M2、L2 分离 M3、Viewer RSS 与翻译（已部署）。
- [R Open 开放话题](r5-r6-prep/r-open.md)：开放话题后端（`078`）已部署，`feat/r7-web` 已实现页面；仅剩首题运营上架，归入主路线与 R7 计划。
- [采集、监测与算力现行边界](r5-r6-prep/backend-monitoring-and-compute-refactor.md)：核心边界已沉淀至[后端架构](../architecture.md)与[API 契约](../contracts.md)。
- [分析扩展与前后端契约](r5-r6-prep/analysis-and-client-contract.md)：已实现接口归入[API 契约](../contracts.md)，未实现 R6/R7 契约分别整合至 R6/R7 计划，废弃提案（本机工作集/桌面）已移除。
- [旧 Web 产品设计](r5-r6-prep/client-product-design.md)、[旧 Web 技术架构](r5-r6-prep/web-desktop-architecture.md)、[前端参考研究](r5-r6-prep/frontend-reference-research.md)：已按 `feat/r7-web@3a645c6` 实际基线整合为单一 [R7 Web 产品化计划](../plans/web-productization-r7.md)。

## 2. R1–R5 交接前快照（`r1-r5/`，提交 `05b237e`）

- [旧主计划](r1-r5/v2-reconstruction.md)：早期源码诊断与 R1–R7 初始取舍。
- [旧监测/采集/算力规格](r1-r5/backend-monitoring-and-compute-refactor.md)：旧 A–F / C1 / C2 切片设计与早期实验。
- [旧状态与 R4 实验](r1-r5/status.md)：早期 88/74 回归与 600 条种子混合负载诊断。
