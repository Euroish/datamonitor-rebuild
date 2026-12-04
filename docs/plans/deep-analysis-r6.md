# R6 · 系统底座治本与极简深层分析计划

**状态：R6 首阶段（全范围统计 + 5,000 分层分析 + 需求字面线索）已随 `04a3234` 上线。本计划采取“先治本减法、后极简增量”策略：用 R6.0 彻底根治 SQL、轮询、多线程与僵尸模块瓶颈（保障未来扩源与放开采集长期稳定），再用 R6.1–R6.2 两个极简切片交付深层分析，不引入重型平台或多余中间层。**

已实现端点与字段语义见[API 契约](../contracts.md#4-信息流与长期监测)，运行基线见[当前状态](../status.md)。

## 1. 已部署基线与实测问题（`04a3234`）

| 项目 | 实测事实（2026-12-03 核对） | 扩源 10× 后的风险 |
|---|---|---|
| **同步研究扫描** | `sample-snapshot.ts` 在 115,045 条存量上耗时 **13.4–19.0 秒**（SQL 8s / 总预算 22s / HTTP 25s）。 | 100 万行时必超 25s 崩溃。 |
| **作业与任务轮询** | `source_collection_job` 22h 顺序扫描 `20,026` 次（读 **1.6 亿行**）；`intel_research_task` 顺序扫描 **`99,067` 次**。 | 放开采集后作业表增长，轮询将打满 PG CPU。 |
| **CPU 多线程执行** | `cpu-executor.ts` 仅 1 槽且在槽内 `await` SQL 加载；每次作业新建并销毁 `new Worker()`。 | 单次研究查询锁死全服采集压缩与其他请求；线程冷启动抖动内存。 |
| **PG16 线上配置** | 生产容器实际以 `shared_buffers=256MB`、`work_mem=4MB`、`random_page_cost=4` 运行，未应用 `docker-compose.yml` 调优参数。 | 排序频繁落盘、查询计划误判 SSD 为机械盘而放弃索引。 |
| **模块与死代码膨胀** | `src/modules/research/` 共 **6,091 行**；`intel_research_cache`（0 行）已停用；项目专属 L1/L2/`interpret` 共 **2,303 行**在 `feat/r7-web` 为零消费。`collection/worker.ts` 单文件 **1,209 行**。 | 维护四套重叠路径，上下文污染严重，每次修改牵一发动全身。 |

## 2. R6.0 · 系统底座治本与僵尸清理（P0，彻底解决稳态瓶颈）

本阶段不做新算法，专注四项低复杂度、高杠杆的系统根治，让单机 4 vCPU / 4 GB 内存稳定承载多数据源持续采集与高并发读写。

### 2.1 SQL 与数据结构治本（消除 13.4 秒扫描与 1.6 亿行轮询）

1. **写入时预计算文本标志（迁移 `085`）：**
   - 在 `content` 新增 `has_text BOOLEAN NOT NULL DEFAULT false` 与 `eligible_text BOOLEAN NOT NULL DEFAULT false`，由唯一写入口 `commitContentBatch` 写入时一次性计算，迁移内一次性回填存量。
   - `sample-snapshot.ts` 彻底移除对全量 `title`/`body_text` 的 4 重运行时 Unicode 正则扫描。统计与分层排序全程只读窄元数据列，仅对最终选出的 `<= 5,000` 个 `id` 回表读截断正文。
2. **用 O(1) 内存无序指纹替代 `string_agg(... ORDER BY id)`：**
   - 删除 `scopeIdentity` 中对全范围 115k+ 行排序拼串再做 `sha256` 的反模式（原实现单次拼出 ~10 MB 字符串并触发 `work_mem` 落盘）。
   - 改为单遍无序聚合：`COUNT(*)` + 行级 64-bit `hashtextextended` 的 `BIT_XOR` 与 `SUM` 组合指纹（零排序、零大字符串内存、O(1) 空间），同时保留严格的范围变更检测语义。
3. **清理作业与任务表的全表扫描轮询（同属迁移 `085`）：**
   - 为 `source_collection_job` 补充活跃/在途/未决状态部分索引（覆盖 `status IN ('queued','running','retrying')` 及 `provider_state->>'phase' IN ('starting','unknown','running','reading')`），消除 `worker.ts` 每次认领的全表扫描。
   - 为 `intel_research_task` 补充部分索引 `(created_at, id) WHERE status IN ('queued','running')`；将 `tasks.ts` 的 `setInterval(wake, 1000)` 改为 PG `LISTEN/NOTIFY` 唤醒 + 30 秒低频兜底补扫。
   - 在现有 `rawCleanup` 周期任务中增加有界分批清理：定期归档/裁剪超过保留期（如 90 天）且已完结无未决回执的 `source_collection_job` 历史明细，防止放开采集后调度表无限膨胀。
4. **对齐生产 PG16 运行配置：**
   - 在维护窗口按 `docker-compose.yml` 重建 DB 容器配置，使 `shared_buffers=512MB`、`work_mem=16MB`、`random_page_cost=1.1`、`effective_cache_size=1536MB`、`jit=off` 及紧凑 `autovacuum` 真正生效（保留原数据卷）。

### 2.2 同步/异步与多线程 Worker 池治本（根除队头阻塞）

1. **彻底分离 I/O 加载与 CPU 计算：**
   - 修改 `cpu-executor.ts` 与所有调用点（`discovery.ts`、`mention-matrix.ts`、`tasks.ts`、`worker.ts`）：**禁止在 CPU Worker 槽内执行 `await` SQL 加载或网络 I/O**。
   - SQL 重查询走独立轻量并发闸门（如并发上限 3，超时与 `AbortSignal` 穿透至 PG）；只有纯内存输入就绪后才申请 CPU Worker 槽。
2. **用 2-Worker 常驻轻线程池替代每请求新建/销毁线程：**
   - 4 vCPU 单机上常驻 **2 个轻量 Worker**（不引入第三方重框架，直接用 `node:worker_threads` 复用消息通信），分为 **1 交互快道 + 1 后台采集/长任务道**（互不饿死，空闲时可共享）。
   - 单个 Worker 保留严格 V8 `resourceLimits`（`maxOldGenerationSizeMb`）、单任务超时硬杀与“执行满 N 次（如 200 次）或异常后自动回收重建”机制，兼顾零冷启动抖动与长期零内存泄漏。
3. **放开多数据源采集的稳态边界：**
   - 将 `src/modules/collection/worker.ts`（1,209 行）按职责拆清为 3 个扁平文件：`dispatch.ts`（认领与背压）、`runner.ts`（协议拉取与重试）、`commit.ts`（锁外准备与块事务提交）。
   - 保持既有硬不变量：单来源租约、回收积压反压新 start、已知 Run 续读、`unknown` 绝不自动重放。

### 2.3 僵尸与重复模块大减法（瘦身 `research` 一半代码）

| 清理对象 | 现状证据 | 最小减法动作 |
|---|---|---|
| **`intel_research_cache` 死代码** | 生产 0 行、R Fix 已永久停用，仅剩后台空删与 1 条假数据测试。 | 删除 `tasks.ts` 中的清理调用与无意义缓存测试；保留已应用迁移 `069` 不改历史，不再读写该表。 |
| **零消费项目专属 `L1/L2/interpret`** | `overview.ts`（752L）+ `comparison.ts`（322L）+ `comparison-analysis.ts`（854L）+ `interpret.ts`（375L）共 **2,303 行**；`feat/r7-web` 零调用。 | 抽离仍被探索/矩阵复用的极简纯工具后，先标记废弃并按切片下线项目专属 `POST .../research/l1`、`l2` 及 `interpret.ts`，将分析收敛到唯一 `sample-snapshot + analysis-result` 管线。 |
| **重复时间/投影拼装** | `scope.ts`、`overview.ts`、`tasks.ts`、`sample-snapshot.ts` 各自拼装作用域和文本截断。 | 收口为 `scope.ts`（范围解析）+ `sample-snapshot.ts`（轻量统计与有界采样）唯一入口。 |

**R6.0 退出条件（必须量化验真）：**
1. 隔离 PG16 100k+ 夹具对比：`loadResearchSample` 实测从秒级压降至 **< 1 秒**，且 `EXPLAIN (ANALYZE, BUFFERS)` 证明统计/分层阶段零 `body_text` TOAST 扫描与零磁盘临时排序。
2. `source_collection_job` 与 `intel_research_task` 认领查询走部分索引（零 Seq Scan）；空闲 5 分钟内任务表扫描增量接近 0。
3. 并发压测证明：1 个慢分析请求执行期间，采集块压缩与 Feed 轻读不被 CPU 槽阻塞，Worker 池内存平稳。
4. `npm run check`、`npm run test:postgres`、`npm run build && npm run smoke:compiled` 全绿。

---

## 3. R6.1 · 监测器原生异步任务与高信号样本（P1，零新引擎）

在 R6.0 稳态底座上，仅做最小增量打通监测器异步通道与高质量样本输入：

1. **扩展 `intel_research_task` 支持监测器（迁移 `086`）：**
   - 增加 `scope_kind`（`'project' | 'monitor'`）与 `monitor_id`（外键关联 `intel_monitor`），复用现有租约、代次栅栏、重启恢复、幂等键与发布前授权重验。
   - 新增监测器异步端点：`/v1/intelligence/monitors/:id/research/tasks`（创建 `202`、列表、状态、`/result`、`/evidence`、取消、重试、删除），直接复用现有 `sentiment`、`topic_modeling` 与后续 `deep_synthesis`。
2. **确定性高信号选择器 + 评论上下文扁平化（本地 CPU，0 模型费）：**
   - 复用 `sample-snapshot.ts` 与现有 CPU Worker，新增纯函数选择器：从分层候选中按痛点/报错/比较/提问信号 + 评论深度 + 跨社区均衡 + 近似重复折叠，产出 **200–600 条高信号证据单元**。
   - 对评论节点拼装有界 `[Post Title + Parent Excerpt + Reply]` 上下文并标记 `contextMissing`，保留精确 `contentId`、UTF-16 偏移与投影 SHA-256。
3. **补齐生产真实监测验证基线：**
   - 使用生产现有 193 个来源中的存量数据建立 1–2 个零新增付费的验证监测器（不触发新收费采集）。
   - 完成监测器 `discovery`、`mention-matrix`（含 `identifyNeedExpressions` 与 `review`）及异步 `tasks` 的生产端到端验收。

**R6.1 退出条件：** 隔离 PG16 覆盖监测器任务权限/撤权/恢复；生产真实监测器跑通同步与异步全链路；用 100 条真实授权样本验证高信号选择器相比旧正则的去重率与噪声下降。

---

## 4. R6.2 · 单一按需语义综合任务（P2，1 个 Task Type 闭环深分析）

不拆分多套 LLM 流水线，不建独立向量库，不提前建持久化复核表。用 **1 个异步任务类型 `deep_synthesis`** 一次闭环痛点、竞品与简报：

1. **独立外部 IO 信号量与预算硬门禁：**
   - 外部 LLM 请求走独立并发上限（如全局 3 路），绝不占 CPU Worker 槽，绝不在 PG 事务内等待网络。
   - 提交前返回估算 token 与费用上限；派发前校验私有内容外发授权并原子预扣预算；记录真实模型、token 与费用回执。
2. **单任务 Map-Reduce + 硬防幻觉校验：**
   - **Map（分批结构化抽取）：** 对 R6.1 产出的 200–600 条高信号证据单元分批调用模型，按严格 TypeBox Schema 输出 `{ signalType, entity, aspect, sentiment, summary, verbatimQuote, contentId }`。
   - **硬原文校验门禁：** 后端对每条输出执行空白归一化匹配，确认 `contentId` 在本次授权输入集且 `verbatimQuote` 真实存在于原文投影，并自动反算 UTF-16 偏移；未命中项直接丢弃并计入 `droppedUngroundedCount`。
   - **Reduce（确定性内存归约）：** 后端按 `(entity, aspect, signalType)` 与近义分组直接归约统计独立作者数、独立内容数、分平台计数与代表原文，并生成一段带逐条 `evidenceRef` 的简报，保存为同一份版本化结果（**痛点需求榜 + 竞品优劣矩阵 + 引用简报**）。
3. **按需演进复核持久化：** 仅当 R7 真实使用验证需要长期保存人工复核记录时，再追加独立轻量表，不提前过度设计。

**R6.2 退出条件：** 固定 100 条授权黄金集评测引用接地率 `>= 95%`；隔离 PG16 验证撤权拒读、预算并发不超发与失败可恢复；记录 500 条真实语料单次抽取耗时与实际费用。

---

## 5. 口径红线与低复杂度禁令

- **口径诚实：** 所有结果统一返回 `totalScopedCount`、`selectedCount`、`processedCount`、`droppedUngroundedCount`、`methodVersion`、`modelVersion` 与 `freshness`；样本结论不冒充全量，跨平台互动绝不混加。
- **数据资格：** 公开展示、导出与外部模型外发分别核对来源许可与用户授权；无可靠引用或存在明显反例时明确标注不足，不编造确定结论。
- **拒绝过度架构：** 不在 PG16 + 常驻 2-Worker 池触顶前引入 Redis、向量库、DuckDB、消息队列或无界自治 Agent。
