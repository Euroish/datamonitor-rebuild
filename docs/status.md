# 当前状态

**核对时间：2026-12-03 08:07 UTC。唯一持续部署：`siftline-production`。**

R6.0 代码与生产镜像均为 `99cad6a`，迁移 `085` 已应用。R1–R5、R Fix、R med（M0–M3）、R Open 后端及 R6 首阶段均已部署。R6.1–R6.2 尚未实施。Web 前端在独立工作树 `feat/r7-web@3a645c6` 已实现主壳、阅读、开放话题、RSS 订阅、通用翻译与监测/R6 矩阵界面，尚未切入生产代理。

## 1. 生产运行与硬件基线

| 组件 | 实测状态 |
|---|---|
| **宿主机资源** | 4 vCPU、3.8 GiB RAM（可用约 2.1 GiB）、58 GB 磁盘（剩余 40 GB）。 |
| **API 容器** | `siftline-production-app-1`，镜像 `siftline-production:99cad6a`（OCI `99cad6a69e13e2ab6fb8bfb971b40558acf24427`），健康运行，内存占用约 179 MiB / 1.5 GiB。Node `24.23.0`。 |
| **主库 PG16** | `siftline-production-db-1`（`postgres:16-alpine`），健康运行，内存约 630 MiB / 1.32 GiB。`schema_migration` 共 `85` 条，最新 `085_research_runtime_foundation.sql`。 |
| **主库存量与体量** | `content` 117,839 条（409 MB）；`public_content_search_document` 136 MB；`content_observation` 145,922 条（78 MB）；`content_discovery` 118,224 条（26 MB）；`collection_source` 193 个；`intel_monitor` 0 个；`intel_research_cache` 0 条。 |
| **PG16 运行参数** | 已保留原数据卷重建容器。`shared_buffers=512MB`、`work_mem=16MB`、`random_page_cost=1.1`、`effective_cache_size=1536MB`、`jit=off`；autovacuum 为 20s / 0.05 / 0.02。已移除仓外 runtime 覆盖中的旧 DB command。 |
| **反向代理与出口** | `siftline-production-proxy:36d3d5b`（Caddy `2.11.9`）；`apify-relay-relay-1` 与 `apify-secure-gateway-gateway-1` 健康运行。`SOURCE_NETWORK_ENABLED` 开启；14 条 `unknown` 与 6 条已知 Run 的 `reading` 回执指纹未变；付费派发计数未变，未触发新增付费或重放。 |
| **Agent 身份** | 仓外 `/etc/siftline-production/agent-machine.key`（6 项机器 scope、显式绑定 193 个来源，有效至 `2027-03-03 01:46:32 UTC`）；浏览器验收凭据位于 `/etc/siftline-production/agent/operator-credentials.json`。 |

## 2. 里程碑收口矩阵

| 里程碑 | 状态 | 核心交付与现状 |
|---|---|---|
| **R1–R5 基础重构** | **已部署（已归档）** | 模块分域、canonical/发现/观测模型、Apify 共享传输与分块回收、监测刷新补扫、Feed 读模型。 |
| **R Fix 后端收口** | **已部署（已归档）** | 迁移 `081`–`084`。收藏单真源、raw 30 天到期拒读、研究结果重验、证据索引、任务租约恢复与优雅关停。 |
| **R med 数据整备** | **已部署（已归档）** | 供给注册表解耦（M0）、采集上限与 X 时间片（M1）、raw 保真重映射（M2）、L2 分离（M3）、Viewer RSS 与翻译。 |
| **R Open 开放话题** | **后端已部署 / 前端已建** | 迁移 `078` 与 `/v1/open/topics*` 已部署；`feat/r7-web` 已建 `/topics` 页面；默认未上架公开主题。 |
| **R6 首阶段（基础分析）** | **已部署** | `e539509`→`04a3234`：全范围 `statistics`、5,000 条分层取样、需求字面线索与判断对齐。115,045 条范围项目研究已验真实 Chromium。 |
| **R6.0 底座治本** | **已部署（`99cad6a`）** | 迁移 `085`、文本标志与窄列取样、常量空间范围指纹、部分索引与通知唤醒、独立 SQL 闸门、双常驻 Worker、采集职责拆分、旧 L1/L2 与缓存清理分支下线。 |
| **R6.1–R6.2 深层分析** | **P1/P2 待执行** | 后续需求/痛点发现与可选模型增强见[R6 计划](plans/deep-analysis-r6.md)，未包含在本次发布。 |
| **R7 Web 产品化** | **独立分支开发中** | `/opt/datamonitor-rebuild-web`（`feat/r7-web@3a645c6`），已同步 `main@7161345` 并接通 R6 矩阵 `resultId`；待同步 R6.0 与切流 Caddy，本次未修改该工作树。 |

## 3. R6.0 验收与剩余范围

1. **取样性能：** 隔离 PG16 同一 110,000 条长正文夹具，`loadResearchSample` 从 7.83 秒降至 4.53 秒。统计/分层仅投影元数据，执行计划临时读写块均为 0。按用户确认的 5 秒级口径验收，不将该耗时当作完整 HTTP 分析耗时。
2. **调度与资源：** 采集和研究认领查询均走部分索引。空闲 5 分钟，任务表顺序扫描与读取行数增量均为 0，仅有 10 次兜底索引扫描。SQL 闸门为并发 3、等待 3；CPU 池为交互/后台各一条常驻 Worker，空闲可借用，异常或累计 200 次后回收。
3. **并发与内存：** 阻塞一条 Worker 时，另一条完成 200 次采集块压缩，Feed 保持可读。进程 RSS 峰值约 327 MiB，空闲后约 115 MiB。生产矩阵执行期间，Feed 在 3.64 秒返回 `200`，早于矩阵完成。
4. **生产浏览器：** 正常登录 Chromium 后，在现有 115,045 条范围中分别取样 5,000 条；探索整链 11.23 秒、矩阵整链 7.28 秒，结果与证据分页均为 `200`。旧 L1 返回 `404`，OpenAPI 不再包含 L1/L2。
5. **工程与发布：** `npm run check`（122 项单测）、全量 PG16 回归（142 项）、build/compiled smoke（85 条迁移）均通过。升级前备份为 96,639,226 字节，SHA-256 校验及隔离恢复清单一致；迁移前后关键表行数、回执指纹和付费派发计数一致。
6. **后续范围：** `intel_monitor` 仍为 0 条；真实监测器验收属于 R6.1。R6.1/R6.2 未实施，Web 尚未切流，R Open 尚未选定首个公开主题。

## 4. 回退与安全边界

- 生产回退优先切回受限发布目录保留的旧镜像，不执行倒迁移，不自动重放未决付费回执。
- 私有语料与 `raw` 非公开数据；禁止使用生产备份做客户端演示或测试。
- 历史实验与早期记录见[历史归档](archive/README.md)，不作为当前性能承诺或待办来源。
