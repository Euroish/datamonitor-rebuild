# 后端架构

源码是系统行为的唯一真源。本文说明当前已部署后端的运行拓扑、模块所有权与核心事务链路。运行版本见[当前状态](status.md)，后续演进见[主开发路线](plans/v2-reconstruction.md)。

## 1. 运行拓扑与资源边界

系统基于 Fastify 5、TypeBox 与 PostgreSQL 16 构建。单个 Node 进程同时承载 HTTP 服务、采集 Worker、监测刷新、研究任务执行器与清理循环。

- **数据库连接池：** HTTP 池上限 8，后台池上限 4。连接池仅隔离连接数，不隔离 PG CPU 或磁盘 I/O。
- **共享 CPU 执行器：** 当前配置 1 槽运行、最多 2 个等待，用于隔离重文本计算与 HTTP 事件循环。
- **网络与采集出口：** Compose 将 App 与 Caddy 置于内网代理链路。Apify Relay 与受限网关独立运行；仅 App 接入 Relay 私网，原始 Apify 令牌不进入 App 镜像或环境变量。详见[生产运行手册](plans/production-readiness.md)。
- **资源预算：** 单机 4 GB 内存是设计预算，不是已验证的并发 SLA。

```text
客户端 → Caddy (/api/v1) → Fastify 5 → 已授权 SQL 读 / 显式任务写入 → PG16
                                                  ↑                     ↓
外置采集 → 限来源 ingest Key → commitContentBatch ← 采集 Worker ← source_collection_job
                                                  │              ↕
                                                  │        供应商 Run / Dataset
                                                  └→ 内容、发现、观测、批次、派生读模型
```

[应用装配](../apps/api/src/server.ts)统一管理 HTTP、双连接池、CPU 执行器与所有后台句柄的启动和优雅关停。PG `LISTEN/NOTIFY` 仅用于加速唤醒，数据库作业表状态才是唯一事实。

## 2. 模块与表所有权

系统按数据所有权划分模块。跨模块调用必须通过公开 `index.ts`。写入必须由所有者模块执行；普通业务表允许在权限受控的 SQL 中跨域读取，凭证与会话表禁止跨域读取。

| 模块 | 拥有的数据与对外职责 |
|---|---|
| `access` | 用户、密码、会话、Machine Key、邀请、MFA 与访问审计。对外提供主体解析与鉴权操作。 |
| `content` | canonical 内容、发现、观测、作者档案与搜索投影。提供唯一内容写入口 `commitContentBatch` 与可见内容读取。 |
| `collection` | 采集来源、供给注册表、采集任务与 Run、批次成员、预算配额、raw 归档与供给凭证。连接器仅做协议与归一化，不直接写库。 |
| `projects` | 内部项目、来源/批次成员与项目访问权限。不拥有分析算法，不扩展为通用项目管理平台。 |
| `research` | 唯一授权范围解析、L1 概览、L2 比较、L3 持久任务、探索、共现矩阵、需求线索、短期结果与证据索引。 |
| `intelligence` | 监测器配置、目标编译、用量、聚合刷新、自动水合选帖与开放话题目录。建源与调度委托 `collection` 执行。 |
| `feed` | Stories / Stream / Hot 专用读模型、栏目洞察与曝光事件。收藏现态统一读取 `workspace`。 |
| `workspace` | 个人保存查询、收藏与标注（收藏唯一现态真源）。 |
| `docs` | 产品文档正文、版本与附件元数据。 |
| `apps/api` / `platform` / `shared` | 入口装配、无业务平台原语（如 CPU 执行器）、无数据库依赖的纯算法与工具。 |

机械校验由[依赖规则](../.dependency-cruiser.cjs)与[表所有权脚本](../scripts/check-table-ownership.ts)在 `npm run lint:arch` 中强制执行。

## 3. 核心路径与事务边界

### 3.1 内容写入与去重

- 平台级 canonical 内容与采集发现（`content_discovery`）分离存储。多来源或多次查询命中同一帖时共享 canonical 记录，各自保留发现与观测归属。
- `commitContentBatch` 在单次事务内完成内容版本比较、发现/观测写入、检索投影更新、项目批次关联以及来源证据版本推进。
- 同版本冲突拒绝写入；旧数据不能覆盖新证据，也不能复活已删除内容。

### 3.2 付费采集与 raw 保真

- 入队阶段校验权限；派发阶段重验权限并原子预扣预算；租约锁定写回权。远端网络请求不包含在数据库事务内。
- 已知 Run ID 时仅续读原 Run；未决启动或 `unknown` 状态禁止自动重放或换源重购。
- Kaix 与 Red Crawler 共享 Apify Run 槽；确认远端终态后释放 Run 槽并转入 Dataset 回收准入，回收积压反压新启动。
- 内容准备、哈希与 raw 压缩在锁外共享 CPU Worker 执行；事务内重验租约与额度后，原子提交 raw、内容、批次成员与 checkpoint。
- raw 默认保留 30 天，到期即在读取与本地重映射入口硬拒，后台按有限批次清理载荷。

### 3.3 分析读取、短期结果与持久任务

- **同步分析（L1 / L2 / Discovery / Mention Matrix）：** 统一受请求总期限（25 秒 HTTP、22 秒分析预算、8 秒单条 SQL）约束。`discovery` 与 `mention-matrix` 在同一 repeatable-read 只读快照内分别执行全范围统计与 5,000 条分层取样，结果与证据索引保存 1 小时（每主体最多 32 份），分页与人工判断不再重算语料。
- **异步持久任务（L3 `intel_research_task`）：** 采用数据库短事务认领、租约与代次栅栏，支持进程重启后恢复纯本地计算。
- **授权与输入重验：** 所有派生结果发布与读取均重验当前主体权限、范围与实际输入指纹；任一依赖失效即拒绝整份结果。不安全的 L1/L2 缓存保持停用。
- **轻读隔离：** Feed 基础读与 Stories 正文不等待重洞察或翻译；监测刷新在提交后由独立异步循环合并补扫，失败不重放已提交内容。
