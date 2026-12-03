# 当前状态

**核对时间：2026-12-03 06:35 UTC。唯一持续部署：`siftline-production`。**

后端 `main` 与生产容器均运行在提交 `04a3234`（最新本地文档清理提交不改变运行镜像）。R1–R5、R Fix、R med（M0–M3）、R Open 后端及 R6 首阶段均已部署。Web 前端在独立工作树 `feat/r7-web@3a645c6` 已实现主壳、阅读、开放话题、RSS 订阅、通用翻译与监测/R6 矩阵界面，尚未切入生产代理。

## 1. 生产运行与硬件基线

| 组件 | 实测状态 |
|---|---|
| **宿主机资源** | 4 vCPU、3.8 GiB RAM（可用 ~1.9 GiB）、58 GB 磁盘（剩余 40 GB）。 |
| **API 容器** | `siftline-production-app-1`，镜像 `siftline-production:04a3234`（OCI `04a32340002961e203159d69eb7114f42c2bd0db`），健康运行，内存占用 ~110 MiB / 1.5 GiB。Node `24.23.0`。 |
| **主库 PG16** | `siftline-production-db-1`（`postgres:16-alpine`），健康运行，内存 ~278 MiB / 1.32 GiB。`schema_migration` 共 `84` 条，最新 `084_research_analysis_results.sql`。 |
| **主库存量与体量** | `content` 117,828 条（215 MB）；`public_content_search_document` 136 MB；`content_observation` 145,873 条（78 MB）；`content_discovery` 118,213 条（26 MB）；`collection_source` 193 个；`intel_monitor` 0 个；`intel_research_cache` 0 条。 |
| **PG16 配置漂移** | 线上容器实际参数为 `shared_buffers=256MB`、`work_mem=4MB`、`random_page_cost=4`、`jit=off`，尚未同步 `docker-compose.yml` 中的 512MB / SSD 参数。 |
| **反向代理与出口** | `siftline-production-proxy:36d3d5b`（Caddy `2.11.9`）；`apify-relay-relay-1` 与 `apify-secure-gateway-gateway-1` 健康运行。`SOURCE_NETWORK_ENABLED` 开启；历史 14 条未决付费回执未变、未重放。 |
| **Agent 身份** | 仓外 `/etc/siftline-production/agent-machine.key`（6 项机器 scope、显式绑定 193 个来源，有效至 `2027-03-03 01:46:32 UTC`）；浏览器验收凭据位于 `/etc/siftline-production/agent/operator-credentials.json`。 |

## 2. 里程碑收口矩阵

| 里程碑 | 状态 | 核心交付与现状 |
|---|---|---|
| **R1–R5 基础重构** | **已部署（已归档）** | 模块分域、canonical/发现/观测模型、Apify 共享传输与分块回收、监测刷新补扫、Feed 读模型。 |
| **R Fix 后端收口** | **已部署（已归档）** | 迁移 `081`–`084`。收藏单真源、raw 30 天到期拒读、研究结果重验、证据索引、任务租约恢复与优雅关停。 |
| **R med 数据整备** | **已部署（已归档）** | 供给注册表解耦（M0）、采集上限与 X 时间片（M1）、raw 保真重映射（M2）、L2 分离（M3）、Viewer RSS 与翻译。 |
| **R Open 开放话题** | **后端已部署 / 前端已建** | 迁移 `078` 与 `/v1/open/topics*` 已部署；`feat/r7-web` 已建 `/topics` 页面；默认未上架公开主题。 |
| **R6 首阶段（基础分析）** | **已部署** | `e539509`→`04a3234`：全范围 `statistics`、5,000 条分层取样、需求字面线索与判断对齐。115,045 条范围项目研究已验真实 Chromium。 |
| **R6.0 底座治本** | **P0 待执行** | 详见[R6 计划](plans/deep-analysis-r6.md)：消除 13.4s TOAST 正则与 `string_agg`、消除作业表 1.6 亿行顺序扫描、解耦 CPU 槽 I/O 阻塞并建 2-Worker 常驻池、清理僵尸代码。 |
| **R6.1–R6.2 深层分析** | **P1/P2 待执行** | 监测器原生异步任务、高信号筛选与单一 `deep_synthesis` 综合分析。 |
| **R7 Web 产品化** | **独立分支开发中** | `/opt/datamonitor-rebuild-web`（`feat/r7-web@3a645c6`），已同步 `main@7161345` 并接通 R6 矩阵 `resultId`；待同步 `04a3234` 与切流 Caddy。 |

## 3. 已暴露的系统瓶颈与未闭环缺口

1. **同步研究查询过慢且不可扩展：** 115k 存量下探索约 19.0 秒、矩阵约 14.3 秒；根因是 `sample-snapshot.ts` 运行时全表 TOAST 正则 + `string_agg(... ORDER BY id)` 排序哈希。
2. **后台轮询空耗 PG 资源：** 22 小时内 `source_collection_job` 顺序扫描 20,026 次（读 1.6 亿行），`intel_research_task` 顺序扫描 99,067 次（1 秒空轮询且缺部分索引）。
3. **CPU 执行器队头阻塞：** `cpu-executor.ts` 仅 1 槽且槽内等待 SQL I/O，每次调用新建/销毁 Worker 线程。
4. **僵尸代码拖累维护：** `research` 模块达 6,091 行，含死表 `intel_research_cache` 及零前端消费的 2,303 行旧项目 L1/L2/`interpret` 代码。
5. **生产验证缺口：** `intel_monitor` 为 0 条；`04a3234` 需求线索与监测入口尚无真实语料验收；`feat/r7-web` 尚未合入发布；R Open 尚未选定首个公开主题。

## 4. 回退与安全边界

- 生产回退优先切回受限发布目录保留的旧镜像，不执行倒迁移，不自动重放未决付费回执。
- 私有语料与 `raw` 非公开数据；禁止使用生产备份做客户端演示或测试。
- 历史实验与早期记录见[历史归档](archive/README.md)，不作为当前性能承诺或待办来源。
