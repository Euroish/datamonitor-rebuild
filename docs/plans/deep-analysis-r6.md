# R6 · 深层分析架构与分阶段执行计划

**状态：R6 首阶段（全范围统计 + 5,000 条分层文本分析 + 需求字面线索）已随 `04a3234` 部署。本计划定义 R6.1–R6.4 深层语义分析架构，解决同步超时瓶颈与规则能力上限。**

已实现接口与请求参数见[API 契约](../contracts.md#4-信息流与长期监测)，生产实测数据见[当前状态](../status.md)。下文区分**已部署基线**与**待开发切片**，禁止将待开发契约视为线上接口。

## 1. 已部署基线（L1–L3 与 R6 首阶段 @ `04a3234`）

系统已在 `src/modules/research/` 交付 15 个端点并随 `04a3234` 上线：

| 能力 | 现行入口 | 已部署边界与实测表现 |
|---|---|---|
| **L1 概览 / L2 比较** | `POST /v1/projects/:id/research/l1`、`l2` | 仅限项目入口；L2 已分离全范围数值与有界文本样本；暂停不安全缓存。 |
| **L3 异步任务** | `/v1/projects/:id/research/tasks*`（7 个端点） | 仅限项目入口；支持 `sentiment`、`topic_modeling`（稀疏 NMF）；具备租约、代次栅栏、重启恢复与结果授权重验。 |
| **全范围统计 + 分层探索** | `POST /v1/projects/:id/research/discovery`、`POST /v1/intelligence/monitors/:id/research/discovery` | 同步返回完整授权范围 `statistics`（最多最新 366 个 UTC 桶）及 `platform-time-engagement-text-v2` 分层 5,000 条（16 MiB）词/短语发现；结果索引保存 1 小时。 |
| **对象—属性候选矩阵** | `POST /v1/projects/:id/research/mention-matrix`、`POST /v1/intelligence/monitors/:id/research/mention-matrix` | 同步返回同句 ≤400 UTF-16 单元共现候选、敏感性对照、可选 `identifyNeedExpressions` 中英文显式线索及 `review`（`co_mentions` / `need_expressions`）；人工判断暂不持久化。 |

**已实测基线：** 生产 115,045 条去重存量（100 来源项目）下，单次探索约 19.0 秒，矩阵优化后约 14.3 秒；分页 60 条证据的 SHA-256、UTF-16 偏移与撤权 `409` 已通过真实 Chromium 验收。

## 2. 停滞根因诊断：为什么深层分析推进困难

过去两天的推进停滞不是代码局部 bug，而是三项结构性瓶颈叠加：

1. **同步 HTTP 25 秒墙吞噬算力余量：** `discovery` 与 `mention-matrix` 在同一同步请求内执行全范围 SQL 扫描、分层取样与文本分析。115k 存量仅数据库准备与复验就消耗 13.4 秒，紧贴 8 秒单 SQL / 22 秒分析 / 25 秒 HTTP 上限。每次叠加新分析逻辑都会立刻触发超时，迫使 Agent 反复返工修 SQL。
2. **纯词法/正则匹配达到表达上限：** `need-expressions.ts` 依赖有限第一人称正则与预填 `objects × attributes` 共现。该方法要求用户预先知道所有竞品与属性，噪声高（同句转述、否定、无关共现多），无法自动发现未知痛点，也无法区分抱怨、功能诉求、切换意图与价格敏感。
3. **异步任务锁死在项目入口且缺乏真实监测语料：** L3 持久任务与 L1/L2 仅接受 `/v1/projects/:id`，而 R7 前端采用无项目监测主路径。同时生产库 `intel_monitor` 为 0 条，导致监测入口与异步深分析缺乏闭环验证通道。

## 3. 目标架构：四段式证据锚定分析漏斗

借鉴成熟社媒受众与痛点分析工程实践（GummySearch 痛点分组、SparkToro 受众交叉、Schema-First LLM Map-Reduce + 原文偏移锚定），R6 深层分析采用四段式漏斗，全部构建在现有 PostgreSQL 16、共享 CPU Worker 与 `intel_research_task` 之上：

```text
[Stage A · 范围统计与快照]  授权范围全量统计（SQL，目标 <3s）+ 短期快照复用
            │
            ▼
[Stage B · 高信号确定性漏斗] CPU Worker 从全量/分层候选中筛选 200–1,000 条高信号单元
                            扁平化 [Post + Parent + Reply] 评论上下文，绑定 SHA-256 与偏移
            │
            ▼
[Stage C · 预算受控 Map 抽取] 异步 intel_research_task（独立 LLM IO 信号量，不占 CPU/PG）
                            按严格 TypeBox Schema 抽取结构化痛点/竞品/需求信号
                            后端硬门禁：verbatimQuote 必须精确命中授权原文投影，未命中直接丢弃
            │
            ▼
[Stage D · Reduce 聚类与简报] 按 (entity, aspect, signalType) 归约，分平台加权，独立作者去重
                            产出痛点榜 / 竞品优劣矩阵 / 趋势归因 / 带逐句原文引用的研究简报
                            支持持久化人工复核（supports / contradicts / uncertain / irrelevant）
```

### 关键架构规则

- **快慢彻底解耦：** 同步接口只负责快速统计、已有结果的证据分页与轻量探索；超过瞬时预算或涉及外部模型的分析必须显式提交异步任务（`202` + `Idempotency-Key`）。
- **独立外部 IO 并发槽：** 外部 LLM 请求受专用 IO 信号量与单任务超时约束，禁止占用 CPU Worker 槽，禁止在持 PG 事务期间等待网络响应。
- **硬引用防幻觉门禁：** 模型输出的每条信号必须附 `contentId` 与 `verbatimQuote`。后端归一化空白后校验 `verbatimQuote` 真实存在于对应授权内容投影并反算出 UTF-16 偏移；校验失败的条目直接丢弃并记录 `droppedUngroundedCount`，绝不展示无证据结论。
- **权限、预算与外发隔离：** 私有内容外发至外部模型前须经显式外发授权；任务提交前返回估算 token 与费用上限，派发前原子预扣 LLM 预算并记录真实模型与账单回执。模型输出永不修改权限、预算或采集调度。

## 4. 分阶段切片交付计划（R6.1 → R6.4）

每个切片保持单一垂直闭环，交付后即可独立测试与上线。

### R6.1 · 监测器原生异步任务与同步提速（先解锁通道）

**目标：** 打通无项目异步分析入口，把大范围统计与采样延迟压回可控区间，建立真实监测验证基线。

1. **扩展异步任务范围（迁移 `085`）：** 在 `intel_research_task` 新增 `scope_kind`（`project | monitor`）与 `monitor_id`，新增路由：
   - `POST /v1/intelligence/monitors/:id/research/tasks`（`202` + `Idempotency-Key`）
   - `GET /v1/intelligence/monitors/:id/research/tasks`、`/:taskId`、`/:taskId/result`、`/:taskId/evidence`
   - `POST .../cancel`、`.../retry`、`DELETE .../:taskId`
   复用现有租约、代次栅栏、重启恢复与发布前授权/输入重验，先接通已有 `sentiment` 与 `topic_modeling`。
2. **范围统计与同步降延迟：**
   - 为 `content_discovery` / 授权范围高频过滤路径核查执行计划并补齐最小索引或避免重复扫表；将可复用的只读范围统计与分层采样解耦，允许前端先展示统计，再按需加载文本分析或转异步任务。
   - 在隔离 PG16 100k+ 夹具上记录优化前后 `EXPLAIN (ANALYZE, BUFFERS)` 与总耗时，不放宽 25 秒 HTTP 期限。
3. **补齐生产监测实测基线：**
   - 使用现有 193 个来源中的存量数据创建 1–2 个零新增付费的验证监测器（不触发新收费采集）。
   - 执行监测器 `discovery`、`mention-matrix`（含 `identifyNeedExpressions` 与 `review`）及异步 `tasks` 真实端到端验收。

**退出条件：** 隔离 PG16 覆盖监测器任务创建、撤权拒读、租约恢复与取消；生产真实监测器通过探索、需求线索、判断与异步任务验收；单次大范围统计显著降时且有 `EXPLAIN` 对照记录。

---

### R6.2 · 确定性高信号漏斗与评论树扁平化（本地提质，0 模型费用）

**目标：** 克服高赞偏置与纯同句正则局限，在本地低成本产出的 200–1,000 条高信号证据单元上形成高质量分析输入。

1. **评论树上下文扁平化：** 扩展研究投影器，为评论节点按授权可见性拼装有界上下文 `[Post Title + Parent Excerpt + Reply Text]`，明确标出缺失父节点（`contextMissing`），保留原帖与评论各自 `contentId` 与投影 SHA-256。
2. **多维高信号筛选器（`high-signal-funnel-v1`）：** 在全授权范围内计算确定性信号分，按五类信号均衡配额选取目标集（默认 300 条，上限 1,000 条）：
   - 痛点/报错/挫折表达（中英文扩展词典与问句结构）；
   - 替代方案/竞品比较/迁移表达（`vs`、`switch from`、`alternative to`、`替代`、`对比`）；
   - 评论深度与争议度（高回复比、非纯转发）；
   - 跨平台与时间窗覆盖（确保低互动早期信号与多社区观点不被热帖淹没）；
   - 近似重复折叠（去重跨帖复制粘贴与刷屏模板，保留唯一作者计数）。
3. **固定基线对照：** 使用同一批真实授权语料，对比旧 `need-expressions.ts` 仅同句共现与新漏斗的去重率、有效痛点密度与噪声比。

**退出条件：** 纯函数与隔离 PG16 回归覆盖父节点缺失、撤权隔离、去重折叠与配额均衡；形成 100 条人工标注黄金评测集（记录真实精确率与覆盖率）。

---

### R6.3 · 预算受控的结构化语义抽取（`taskType: "signal_extraction"`）

**目标：** 在异步任务中上线首个真正的深层语义理解能力，自动从非结构化讨论中提取可核验的需求、痛点与竞品属性。

1. **新增任务类型与预算台账（迁移 `086`）：** 扩展 `intel_research_task` 支持 `signal_extraction`；新增 LLM 调用费用预留与回执记录（模型 ID、输入/输出 token、估算与实际费用、外发授权标识）。
2. **Schema-First Map 抽取：** 对 R6.2 选出的高信号证据单元分批并发调用外部 LLM（受独立 IO 并发上限控制，如默认 3 路并发），严格校验以下 TypeBox 结构：
   - `signalType`: `pain_point | feature_request | switching_intent | comparison | praise | question`
   - `entity`: 提及的产品/对象/主题（可自动发现，无需预填）
   - `aspect`: 具体维度（如价格、性能、稳定性、文档、集成）
   - `sentiment`: `negative | neutral | positive | mixed`
   - `summary`: ≤120 字客观事实概述
   - `verbatimQuote`: 原文精确摘录
   - `contentId`: 来源内容 ID
3. **后端硬引用校验与归一化：** 校验每条结果的 `contentId` 属于本次任务输入集且 `verbatimQuote` 匹配授权投影，自动回填 `field`、`startOffset`、`endOffset` 与 `projectionSha256`；未通过校验的条目丢弃并记录 `droppedUngroundedCount`。
4. **隐私与失败恢复：** 严格校验外发许可；单批次失败按有界重试退避，任务级达到费用或失败上限时优雅终止并保留已核验部分状态，绝不静默丢弃费用回执。

**退出条件：** 离线 fixture 与黄金评测集验证引用接地率 `>= 95%`、撤权后整份结果不可读、并发预算不超发、单次 500 条抽取成本与耗时有实测报告。

---

### R6.4 · 痛点聚类、竞品对比与带引用研究简报（`taskType: "research_brief"`）

**目标：** 将 R6.3 抽取的原子信号归约为面向决策的可视化结果与可追溯简报，并持久化人工复核结论。

1. **确定性归约 + 语义聚类（Reduce）：**
   - 先按归一化 `(entity, aspect, signalType)` 分组，再对同维近义痛点进行受控轻量聚类合并。
   - 每个聚类必须输出：`uniqueAuthorCount`（独立作者数，未知作者单独标注）、`uniqueContentCount`、`platformBreakdown`（分平台计数与中位/总互动，不混加跨平台分数）、代表性原文证据列表与反例/异议提示。
2. **三类决策视图数据契约：**
   - **痛点与需求榜：** 按独立作者数 × 跨社区广度排序，展示原声高频表述。
   - **竞品优劣矩阵：** 自动生成的 `entity × aspect` 正负面分布与切换流向（`from -> to`），点击单元格直达原文。
   - **带引用研究简报：** 结构化结论段落，每条结论强制附至少 1 条经 R6.3 校验的 `evidenceRef`；证据不足或存在明显反例时明确标为 `insufficient_evidence` 或列出对立观点。
3. **持久化人工复核（迁移 `087`）：** 为结果证据新增持久化复核记录表（绑定主体、结果 ID、证据引用与 `supports | contradicts | uncertain | irrelevant`），替代当前无状态一次性提交；原结果撤权或删除时联动失效。

**退出条件：** R7 监测页完整跑通“触发深层分析 → 离开不锁屏 → 查看痛点榜/竞品矩阵/简报 → 点击结论打开证据抽屉 → 保存人工复核 → 刷新复现”。

## 5. 评测门禁、成本控制与工程禁令

### 5.1 质量与成本门禁

- **黄金集评测先于上线：** R6.2–R6.4 每次调整筛选规则或抽取 prompt，必须在固定授权语料黄金集上对比：引用接地率（硬门槛 `>= 95%`）、人工核对精确率、丢弃率与每千条估算成本。
- **口径诚实：** 所有结果统一携带 `resolvedScope`、`totalScopedCount`、`funnelSelectedCount`、`processedCount`、`droppedUngroundedCount`、`modelVersion`、`methodVersion` 与 `freshness`；样本内结论绝不宣称为全网总体。
- **费用与数据资格：** 公开商业展示、导出与外部模型外发前，分别核对来源许可与用户授权；禁止绕过预算预扣直接发模型请求。

### 5.2 明确不做的事

- 不在 25 秒同步接口里继续堆叠复杂语义分析或长链路正则。
- 不在 R6.1–R6.4 实测遇到存储/聚合瓶颈前引入独立向量库（`pgvector` / Qdrant）、DuckDB 或图数据库。
- 不建设无界多轮自治 Agent 编排；所有模型调用遵循确定性有界 Map-Reduce 管线。
- 不把同句共现、词频或模型置信度直接写成因果关系或产品优劣定论。
