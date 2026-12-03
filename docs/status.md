# 当前状态

**核对时间：2026-12-03 05:25 UTC。唯一持续部署：`siftline-production`。**

后端主线 `main` 与生产容器均位于提交 `04a3234`。R1–R5、R Fix、R med（M0–M3）、R Open 后端及 R6 首阶段（全范围统计 + 5,000 条分层文本分析 + 需求字面线索 + 人工判断证据对齐）均已部署。Web 前端在独立工作树 `feat/r7-web@3a645c6` 已完成主壳、阅读、开放话题、RSS 订阅、通用翻译与监测/R6 矩阵界面，尚未切入生产代理。

## 1. 生产运行基线

| 组件 | 实测状态 |
|---|---|
| **API 容器** | `siftline-production-app-1`，镜像 `siftline-production:04a3234`（OCI revision `04a32340002961e203159d69eb7114f42c2bd0db`），健康运行。Node `24.23.0`。 |
| **主库 PG16** | `siftline-production-db-1`（`postgres:16-alpine`），健康运行。`schema_migration` 共 `84` 条，最新为 `084_research_analysis_results.sql`。 |
| **主库存量** | `content` 117,813 条；`collection_source` 193 个；`intel_monitor` 0 个。 |
| **反向代理** | `siftline-production-proxy-1`，镜像 `siftline-production-proxy:36d3d5b`（Caddy `2.11.9`）。 |
| **采集出口** | `apify-relay-relay-1` 与 `apify-secure-gateway-gateway-1` 健康运行。`SOURCE_NETWORK_ENABLED` 开启；历史 14 条未决付费回执保持不变，未重放。 |
| **Agent 身份** | 仓外 `/etc/siftline-production/agent-machine.key`（6 项机器 scope、显式绑定 193 个来源，有效至 `2027-03-03 01:46:32 UTC`）；浏览器验收凭据位于 `/etc/siftline-production/agent/operator-credentials.json`。 |

## 2. 里程碑收口矩阵

| 里程碑 | 状态 | 核心交付与现状 |
|---|---|---|
| **R1–R5 基础重构** | **已部署（已归档）** | 模块分域、canonical/发现/观测模型、Apify 共享传输与分块回收、监测编译/预览/刷新补扫、Feed 读模型。 |
| **R Fix 后端收口** | **已部署（已归档）** | 迁移 `081`–`084`。收藏单真源、raw 30 天到期拒读、研究结果逐次授权/输入重验、证据索引化、任务租约恢复、锁外压缩与优雅关停。 |
| **R med 数据整备** | **已部署（已归档）** | 供给注册表解耦（M0）、采集主目标上限与 X 时间片（M1）、raw 保真与本地重映射（M2）、L2 全范围数值/样本分离（M3）、Viewer RSS 与 MTranServer 翻译。 |
| **R Open 开放话题** | **后端已部署 / 前端已建** | 迁移 `078` 与 `/v1/open/topics*` 已部署；`feat/r7-web` 已建 `/topics` 页面。默认未上架公开主题。 |
| **R6 首阶段（基础分析）** | **已部署（待监测与性能联验）** | `e539509`→`04a3234`：全范围 `statistics`、5,000 条分层取样（16 MiB）、需求表达字面线索（`identifyNeedExpressions`）与人工判断对齐。项目研究已验真实 115,045 条范围与 5,000 条样本。 |
| **R6 深层分析（R6.1–R6.4）** | **进行中（架构重构）** | 详见[R6 深层分析计划](plans/deep-analysis-r6.md)：解除 25 秒同步墙与项目强绑定，引入高信号筛选、结构化异步语义抽取与带引用简报。 |
| **R7 Web 产品化** | **独立分支开发中** | 工作树 `/opt/datamonitor-rebuild-web`（`feat/r7-web@3a645c6`）。已同步至 `main@7161345`，已接通阅读/翻译/RSS/话题/监测与 R6 矩阵（含 `resultId`）；待同步 `04a3234` 并切入生产 Caddy。 |

## 3. 已验证事实与明确缺口

### 已验证基线

- **真实项目研究验收（`fbfa9fb` / `9698c37`）：** 真实 Chromium 正常密码登录后，对 100 来源项目（去重存量 115,045 条）执行探索与矩阵，均分析 5,000 条（估算输入 4,380,294 字节），验证 60 条分页证据的 SHA-256 与 UTF-16 偏移、撤权 `409`、匿名 `401` 与 Machine Key `403`。
- **最新提交验证（`04a3234`）：** `npm run check` 通过 128 项单测、文档/迁移策略、依赖无环（178 模块）及表所有权检查（47 张写表、6 张读隔离敏感表）。
- **已观察延迟基线：** `9698c37` SQL 优化后，115,045 条范围矩阵 API 实测约 14.3 秒（优化前探索约 19.0 秒、矩阵约 14.7 秒），仍未达到 2–5 秒交互目标。

### 当前未闭环缺口

1. **生产监测器为空：** 生产库 `intel_monitor` 为 0 条，监测入口研究分析尚未用真实语料端到端验证。
2. **新功能生产接口未独立实测：** `2ff017f` / `04a3234` 新增的 `identifyNeedExpressions` 与 `population` 判断分支已随 `04a3234` 构建上线，但尚未执行生产端到端 API 与权限复验。
3. **同步延迟与并发无 SLA：** 115k 范围单次同步分析耗时 13–19 秒，逼近 25 秒 HTTP 期限；尚无生产多用户并发与混合负载容量证明。
4. **R7 未合入发布：** `feat/r7-web@3a645c6` 尚未同步 `2ff017f`/`04a3234`，尚未通过多视口 Playwright/axe-core 全量回归，尚未更新 `deploy/Caddyfile` 上线。
5. **R Open 首题未发布：** 需运营选定首个公开主题并核对来源公开许可后上架。

## 4. 回退与安全边界

- 生产回退优先切换至受限发布目录保留的旧镜像，不执行倒迁移，不自动重放未决付费回执。
- 私有语料与 `raw` 非公开数据；禁止使用生产备份做客户端演示或测试。
- 历史实验与早期轮次记录见[历史归档](archive/README.md)，不作为当前性能承诺或待办来源。
