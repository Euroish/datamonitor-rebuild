# 后端架构

源码是系统行为的唯一真源。本文说明当前已部署后端的运行拓扑、模块所有权、事务路径与已知架构瓶颈。运行实测见[当前状态](status.md)，治本改造计划见[主开发路线](plans/v2-reconstruction.md)与[R6 计划](plans/deep-analysis-r6.md)。

## 1. 运行拓扑与资源边界

系统基于 Fastify 5、TypeBox 与 PostgreSQL 16 构建，部署在 4 vCPU / 3.8 GiB 单机。单个 Node 进程承载 HTTP 服务、采集 Worker、监测刷新、研究任务运行时与清理循环。

- **数据库连接池：** HTTP 池上限 8，后台池上限 4。连接池仅隔离连接数，不隔离 PG CPU 或磁盘 I/O。
- **共享 CPU 执行器（待 R6.0 升级）：** 当前配置 1 槽运行、2 槽等待，且部分调用在槽内等待 SQL 加载并按次创建/销毁 `Worker` 线程。R6.0 将其重构为“SQL 并发闸门与 CPU 槽彻底分离 + 2-Worker 常驻轻线程池”。
- **网络与采集出口：** Compose 将 App 与 Caddy 置于内网代理链路。仅 App 接入 Apify Relay 私网，原始 Apify 令牌不进入 App 镜像或环境。详见[生产运行手册](plans/production-readiness.md)。
- **资源预算：** App 限额 1.5 GiB、DB 限额 1.35 GiB。生产 DB 容器须在 R6.0 同步生效 `docker-compose.yml` 的 `shared_buffers=512MB`、`work_mem=16MB`、`random_page_cost=1.1` 参数。

```text
客户端 → Caddy (/api/v1) → Fastify 5 → 已授权 SQL 读 / 显式任务写入 → PG16
                                                  ↑                     ↓
外置采集 → 限来源 ingest Key → commitContentBatch ← 采集 Worker ← source_collection_job
                                                  │              ↕
                                                  │        供应商 Run / Dataset
                                                  └→ 内容、发现、观测、批次、派生读模型
```

[应用装配](../apps/api/src/server.ts)统一管理 HTTP、双连接池、CPU 执行器与所有后台句柄的启动和优雅关停。数据库作业表状态才是唯一事实，PG `LISTEN/NOTIFY` 用于低开销唤醒。

## 2. 模块与表所有权

系统按数据所有权划分模块。跨模块调用必须通过公开 `index.ts`。写操作归唯一表所有者；普通业务表允许权限受控的跨域 SQL 读取，凭证与会话表禁止跨域读取。

| 模块 | 拥有的数据与对外职责 |
|---|---|
| `access` | 用户、密码、会话、Machine Key、邀请、MFA 与访问审计。 |
| `content` | canonical 内容、发现、观测、作者档案与搜索投影。唯一内容写入口 `commitContentBatch` 与可见内容读取。 |
| `collection` | 采集来源、供给注册表、采集任务与 Run、批次成员、预算、raw 归档与供给凭证。连接器仅做协议归一化，不直接写库。 |
| `projects` | 内部项目、来源/批次成员与访问权限。不拥有分析算法，不扩为通用项目管理平台。 |
| `research` | 唯一授权范围解析、快照统计、探索、共现矩阵、异步任务、结果与证据索引。R6.0 将清理死表 `intel_research_cache` 与零消费旧项目 L1/L2 冗余路径。 |
| `intelligence` | 监测器配置、目标编译、用量、聚合刷新、选帖水合与开放话题目录。建源与调度委托 `collection`。 |
| `feed` | Stories / Stream / Hot 专用读模型、栏目洞察与曝光事件。收藏现态统一读取 `workspace`。 |
| `workspace` | 个人保存查询、收藏与标注（收藏唯一现态真源）。 |
| `docs` | 产品文档正文、版本与附件元数据。 |
| `apps/api` / `platform` / `shared` | 进程装配、无业务平台原语（Worker 池/并发闸门）、无数据库依赖纯算法。 |

机械校验由[依赖规则](../.dependency-cruiser.cjs)与[表所有权脚本](../scripts/check-table-ownership.ts)在 `npm run lint:arch` 强制执行。

## 3. 核心路径与事务边界

### 3.1 内容写入与去重

- 平台级 canonical 内容与采集发现（`content_discovery`）分离存储。多来源或多次查询命中同一帖时共享 canonical 记录，各自保留发现与观测归属。
- `commitContentBatch` 在单次事务内完成版本比较、发现/观测写入、检索投影更新、批次关联与来源证据版本推进；R6.0 起同步写入 `has_text`/`eligible_text` 元数据列以消除查询期 TOAST 扫描。
- 同版本冲突拒绝写入；旧数据不能覆盖新证据或复活已删除内容。

### 3.2 付费采集与 raw 保真

- 入队验权，派发重验并原子预扣预算，租约锁定写回权。远端网络请求不包含在数据库事务内。
- 已知 Run ID 仅续读原 Run；未决启动或 `unknown` 禁止自动重放或换源重购。
- Kaix 与 Red Crawler 共享 Apify Run 槽；确认远端终态后释放 Run 槽并进入 Dataset 回收，回收积压反压新启动。
- 内容准备、哈希与 raw 压缩在锁外 CPU Worker 完成；事务内重验租约与额度后，原子提交 raw、内容、成员与 checkpoint。
- raw 默认保留 30 天，到期即在读取与本地重映射硬拒，后台分批清理载荷。

### 3.3 分析读取、短期结果与持久任务

- **同步分析：** 受请求总期限（25 秒 HTTP、22 秒分析预算、8 秒单条 SQL）约束。`discovery` 与 `mention-matrix` 在 repeatable-read 只读快照内执行全范围统计与 5,000 条分层取样，结果与证据索引保存 1 小时（每主体最多 32 份），分页与人工判断不再重算语料。
- **异步持久任务（`intel_research_task`）：** 采用短事务认领、租约与代次栅栏，重启可恢复本地计算；R6.0 补齐部分索引与 `LISTEN/NOTIFY`，R6.1 扩展支持监测器范围。
- **授权与输入重验：** 所有派生结果发布与读取均重验当前主体权限、范围与输入指纹；任一依赖失效即拒绝整份结果。
- **轻读隔离：** Feed 基础读与 Stories 正文不等待重洞察或翻译；监测刷新在提交后由独立异步循环合并补扫。
