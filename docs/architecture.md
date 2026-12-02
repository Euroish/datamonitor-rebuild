# 后端架构 · 现行实现

源码是行为真源；本文解释现行数据流、事务和职责。当前事实与验证见[状态页](status.md)，后续变更以[主计划](plans/v2-reconstruction.md)为准；已完成的链路修复见 [R Fix](plans/r-fix.md)，领域语义见[采集/监测/算力边界](plans/backend-monitoring-and-compute-refactor.md)与[分析契约](plans/analysis-and-client-contract.md)。公开产品不要求用户手工建立研究项目，内部来源/批次权限仍保留。

## 1. 拓扑与资源

Fastify 5、TypeBox、PG16。一个 Node 进程接受 HTTP，同时装配采集 Worker、监测刷新、研究运行句柄和清理；HTTP / 后台 PG 池上限分别 8 / 4。两池隔离的是连接数量，**不是** SQL、磁盘或 CPU。CPU 执行器当前 1 槽/2 等待，是已具备的隔离能力，不是整条采集/入库链已经有界。Compose 将应用与 Caddy 放在内网代理链路，外部 Tunnel、Apify relay 和受限网关是独立组件，不是作业或权限真源。参见[生产采集出口](plans/production-readiness.md#4-采集出口迁移apify--twitterapis)：只有 App 接入 relay 的 client 私网，原始 Apify 令牌不进入 App。4 GB 是单机设计预算，不是已测 SLA。

```text
受授权客户端 → Fastify → 已授权 SQL 读 / 显式提交任务 → PG16
                                         ↑                 ↓
外置采集 → 限来源 ingest Key → commitContentBatch ← Worker ← source_collection_job
                                         │         ↕
                                         │       供应商 Run / Dataset
                                         └→ 可见性受控的内容、观测、项目批次、派生读模型
```

[应用装配](../apps/api/src/server.ts)掌控 HTTP、两池和 Worker 生命周期。项目关联通过具名事务回调与内容一起提交；非空块同事务保守推进来源证据/发现版本并通知。提交后应用钩子只唤醒监测 Worker，回算与自动水合由独立循环合并/补扫，不在采集回调内计算。PG `LISTEN/NOTIFY` 用于唤醒，作业状态才是事实。应用退出取消本地等待，不等同已提交的远端 Run 已取消。

## 2. 模块与事实所有权

| 模块 | 拥有的事实 / 对外职责 |
|---|---|
| `access` | 用户、密码、会话、Machine Key、邀请、MFA、访问审计；向外提供主体与权限操作，不暴露密钥表。 |
| `content` | 内容、发现、观测、作者与搜索投影；唯一写入口 `commitContentBatch`，并提供可见范围内的内容读取。 |
| `collection` | 来源、任务与 Run、批次及批次成员、预算和供给凭证；连接器返回结构化证据，不直接持久化。 |
| `projects` | 内部资料组织及来源/批次成员、访问权限；不拥有 L1 或算法，不扩成用户项目管理平台。 |
| `research` | 当前授权范围、L1 概览、L2 比较、L3 算法、任务/结果/证据；名称不是产品导航。纯算法直接依赖 shared，不经 intelligence 取工具函数。 |
| `intelligence` | 监测、目标、用量、聚合与自动选帖；委托 `collection` 建源与调度，不直接写其表。 |
| `feed` / `workspace` | Feed 拥有 Stories/Stream/Hot 专用读模型、洞察与曝光偏好；workspace 拥有个人查询和标注，Feed 收藏现态读取 workspace。 |
| `docs` | 产品文档的正文、版本与附件元数据。AI 行业情报已移出主线，不再装配专属模块。 |
| `apps/api` / `platform` | 组合业务入口和平台原语，不拥有业务表。 |

跨域经公开 `index.ts`；`access`、`content` 是叶子域。普通业务表可在权限受控的 SQL 中跨域读取；业务写由所有者执行，敏感凭证和会话表不供跨域读取。[依赖规则](../.dependency-cruiser.cjs)和[表所有权检查](../scripts/check-table-ownership.ts)是机械校验，不替代数据流评审。`contracts` 不依赖业务实现；连接器只处理上游协议、传输和正常化。外置采集始终走受限摄入，不接数据库；ZST 离线历史导入插件与旧资产导出已移出仓库。

## 3. 关键路径与事务

- **内容：** 平台级 canonical 内容与采集发现分开。一条内容可由不同任务、来源和批次命中；保留归属与观测而不复制内容。单次事务写入版本、观测和检索投影等必要状态。检索以 `pg_trgm` 和短词 bigram 为主，语言分类受数据库 locale 影响；投影不是内容真源。
- **付费采集：** 入队校验权限，派发重验并预扣预算；租约锁定写回身份。远端网络不包在业务写事务里。知道 Run ID 时续读，未决启动不自动重放。Kaix 与 Red Crawler 共用 Apify Run 槽；持久化远端终态后转 reading，Dataset 回收单独准入，积压反压新启动。内容与 raw 的准备、压缩在共享 CPU Worker 中完成，锁内重验租约和最终成员，raw、内容、成员及 checkpoint 仍同事务提交。已知 Run 的受控续读仍需要网络和凭证。raw 到期即拒读/重映射，应用定期有限批次清理；尚未接运行中 Dataset 入库。
- **读取：** `feed_lane` 和可见范围先选证据再排序；个人状态只作用于该用户。研究范围由授权来源/启用批次解析。L1 同步；L2/L3 与 Stories 重洞察使用共享 CPU 执行器。L3 持久任务使用数据库认领、租约和代次栅栏，重启可恢复本地计算；取样受标题/正文及 8 MiB 输入预算约束。Stories 基础读不等待重洞察。监测 overview 不写刷新，冷读仍可执行授权范围 SQL。
- **派生数据：** 缓存、聚合、洞察不能替代当前授权。采集和派生刷新分别判断，后者失败不重放已提交内容。监测结果发布时核验配置、来源输入与所有者状态。研究发布和读取重验当前授权与实际输入；无法证明依赖的旧结果拒读，L1/L2 暂停不安全缓存。探索/矩阵保存短期结果与证据索引，分页和人工判断不重新运行分析。
