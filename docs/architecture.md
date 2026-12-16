# 后端架构

**V3 建设专业数据分析底座。** 后端保留七类分析模块和完整自定义 Scope。预计算层、即时聚合和深度分析引擎共用数据口径。

当前源码已完成 S01–S09，包括持久预计算、固定 Feed 轮次与翻译 Worker。API 与 Worker 分开运行。生产版本、迁移与验收结果见[状态](status.md)。实施顺序见 [V3 总方案](plans/backend-consolidation-v3.md)。

## 1. 当前实现

```text
Web → Caddy → API → PG16 ← Worker
             ├─ HTTP/同步等待   ├─ collection 调度与执行
             ├─ 快照与轮次读   ├─ research/monitor/precompute
             └─ 翻译持久受理   └─ 翻译/预热/清理与 3 个 LISTEN
```

- `apps/api/src/server.ts` 创建 API pool=6。翻译与预热统一由 Worker 执行。
- `apps/worker/src/main.ts` 创建 data pool=4、control pool=1，启动持久研究、采集、monitor 与清理。
- Worker 的 Piscina 保留 CpuExecutor 外观；两个独立单线程 lane 处理 fast/long 计算。API 的旧同步分析通过持久 cpu_job 等待 Worker。
- 研究认领与续租使用 control pool。研究、预计算与旧 monitor rollup 共用重型 SQL 闸门，并发为 1。
- SQL 期限按 API 3s、data 20s、control 1s 设置。control 锁等待为 250ms。
- 研究保留 discovery、sentiment、topic_modeling；analysis 承载七模块运行，成功模块独立发布并复用。内部 cpu_job 承载旧同步计算。
- 同步 discovery/mention-matrix 使用 1 小时结果与证据表。
- 研究在锁外重验输入。短发布事务检查 token/attempt/有效租约，并原子保存结果。
- 预计算 producer 覆盖社区、baseline30 和 monitor。日桶保留 180 天，6h 桶保留 14 天。脏桶、回填进度和 7/30/90 天快照持久化；旧 monitor 响应继续兼容。
- 桶内词项保存 DF、有效文本分母与方法版本。旧/新日期和 ACL 变动使对应快照失效，发布重验 revision。重点 Scope 复用主题、情绪和痛点模块。
- Feed 按当前授权召回；先选窄 ID，再水合。feed_user_round 保存固定 picks，签名游标约束用户与范围。readerPolicy 独立控制阅读用途。
- content_translation_task/work/usage 保存受理、租约、字符与调用状态。API 只读缓存与受理；MTran 默认共享八个网络槽，可配置 1..8，预热最多一个。unknown 由显式重提恢复。
- Scope、基础选择器和即时 count/分面已接入。社区摘要与作者榜在 LIMIT 前应用社区条件。

## 2. 模块与表所有权

| 模块 | 职责 |
|---|---|
| access | 身份、会话、Machine Key、MFA、授权与审计 |
| collection | 来源、采集任务、Run、批次、预算、费用与 raw |
| content | canonical、discovery、observation、授权内容查询、特征与翻译 |
| intelligence | monitor、社区、集合、预计算层与脏桶 |
| research | 分析运行、模块结果、抽样、原文证据和导出 |
| projects | 项目成员与项目范围 |
| feed | 阅读召回、排序和行为 |
| workspace | 收藏、笔记和保存查询的现态 |
| platform / shared | 执行原语 / 无数据库依赖的算法 |
| apps/api / apps/worker | HTTP 装配 / 后台装配 |

所有者执行本域写入。跨域调用公开 `index.ts`。`commitContentBatch` 保持唯一内容写入口。

## 3. V3 目标数据链

```text
唯一内容写入口
  → canonical / discovery / observation / 现有来源 revision
  → 共享文本特征
  ├─ 脏桶 → 日聚合 → 固定窗结果 → 常规图表
  └─ 授权 Scope → 输入 manifest
                   ├─ trends / facets / topics / sentiment
                   ├─ pain_points / comparison / evidence
                   └─ 模块结果复用 → 所选模块报告与导出
```

### Scope 与 SQL

Scope 支持授权全库、社区、monitor、平台、来源、批次、作者、关键词、时间和内容过滤。

research 复用现有 monitor/project/adhoc 权限解析。content 保持叶子域，并提供基础内容选择能力。授权与项目范围沿用装配注入。

research 和 intelligence 共用基础谓词、选择器与纯算法。现有门禁允许业务表跨域 SELECT/JOIN。写入仍归表所有者。

SQL 先收窄 ID，再去重和聚合。执行器最后水合正文。社区 WHERE 在 TopN 之前生效。状态读取保持轻量。

### 预计算层

日桶保留 180 天。单次展示与分析窗口最多 90 天。额外历史桶支持前窗比较。

全部社区维护常规 7/30/90 天图表。30 社区与活跃 monitor 优先维护主题、情绪和痛点结果。后台使用持久脏桶和游标分批更新。

独立作者、p90 和 union 去重按完整 Scope 计算。词项返回 DF 与有效文本分母。后台处理固定窗的首尾部分桶。

### 深度分析引擎

用户可单选或组合七类分析模块。模块共用输入 manifest。模块分别保存参数、方法、状态、覆盖和证据。

算法路线为共享中英分词、稀疏TF-IDF/NMF、类级短语、词典情绪和现有需求/共现算法。

NMF已采用scikit-learn 1.7.2。Node保留词项、文档ID和证据坐标。Worker的long计算通道管理有界Python子进程。API与Worker共用包含固定Python依赖的运行镜像。Feed 的轻量洞察使用有界共现；深度主题继续复用该求解器。

英文情绪以VADER为适配候选。原同步接口、中文规则和未分类语义保持稳定。

默认按平台、社区和 UTC 日分层抽样。总体统计覆盖完整 Scope。全量文本沿用 10k/16MiB 边界。

痛点模块在需求意图内按加权词项相似度聚类，去重后应用minClusterSize，并用MMR选择代表原句。期望、约束和替代方案使用明确原句的TextReference。对象立场仅评分目标所在分句，并将同一内容内的冲突合为mixed。

模块结果与证据扩展现有 analysis_result/evidence。内容归属沿用现有 task_item。共享纯算法进入 shared/text。

预计算使用自身的 owner/public 领域入口。交互研究继续验证浏览器执行会话。

### 版本与证据

scopeKey 标识查询意图。预设窗以 7d/30d/90d 保持稳定。绝对边界和 snapshotAt 进入 inputSnapshotId。

dataRevision 复用来源 evidence_revision。aclRevision 取当前授权指纹。methodVersion 使用算法版本常量。模块缓存键包含输入、模块、参数与方法。

每个图表节点返回 evidenceRef。证据保留内容 ID、发布时间、投影 hash 和 UTF-16 偏移。读取时重新验证授权与原文版本。

## 4. V3 目标进程

```text
Caddy → API：鉴权、参数、即时小查询、预计算读取、任务提交
         pool 6
            │
           PG16
            │
Worker：control pool 1 + data pool 4 + 现有 3 条 LISTEN
  ├─ collection IO 默认 3，生产 6
  ├─ translation IO：MTran 默认 8，预热≤1
  ├─ fast CPU 1：采集准备
  ├─ long CPU 1：分析模块与特征
  └─ Rollup / 清理：低优先级分批
```

重 SQL 并发为1。其余 data 连接处理采集提交与短事务。control连接处理认领、续租与取消。

Node CPU线程采用Piscina薄适配器，保留CpuExecutor.run/stop。fast与long各一个线程，保留资源和受理上界。

Python子进程由Worker的long计算通道启动，与Node长任务共用计算许可。超时、取消和关停覆盖子进程。

认领事务保持短小。CPU 和网络调用在事务外执行。重验移出任务行锁。发布复用现有 lease_token 和 retry_count。

先修原链路，再拆完整 API/Worker 切片。构建、架构检查、Compose 和关停同步接入 Worker。

旧同步响应保留 200 与原错误语义。新异步协议使用新入口。S06 已移除 API 重计算线程；旧同步路由等待统一 Worker。S09 已将翻译与预热迁入 Worker。

## 5. 资源与费用

迁移期容器预算为 API 384MiB、Worker 768MiB、MTran 512MiB、PG 1350MiB、代理128MiB、出口192MiB。合计3334MiB。

MTran 保留 512MiB，Worker 继续使用 768MiB。

PG 保持 shared_buffers=512MB。目标全局 work_mem=4MB。单重查询局部最多 16MB。

Free/Pro/Owner 采集日额度分别为 5,000/10,000/null。所有采集入口共用原子预扣。Owner 继续受并发、速率、有界计划和费用确认约束。

翻译采用持久 task/work 与共享片段缓存。MTran 提供自托管翻译。现有 TextTranslator 接口承接适配器。

任务记录字符量和调用结果。MTran 地址、令牌与并发限额由仓外配置管理。

## 6. 验收重点

1. 锁竞争结束后，心跳与发布保持正确。
2. 同 Scope 的各接口返回相同计数。
3. 七模块均可独立运行。
4. 90 天样本与时间曲线保持覆盖。
5. 任意分析节点可钻取原文证据。
6. 预计算首屏 p95≤2s，Feed/内容 p95≤3s，混合请求 p95≤8s。
7. 混合负载维持零 5xx 与有界 RSS。

具体文件、迁移、回退和阶段门禁见 [V3 总方案](plans/backend-consolidation-v3.md)。前端消费路径见 [RFrontend](plans/rfrontend.md)。
