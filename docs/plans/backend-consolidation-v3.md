# SIFTLINE V3：专业后端数据分析底座总方案

**状态：生产为 main@33f71d1，主库已应用 97 条迁移。S10 两轮拟真测试及续租、矩阵、采集与翻译定向收口已完成。验收继续阻塞于预计算全局失效/主体键、X unknown 与心跳尾延迟；实测见当前状态页第 6 节。S10 转入范围失效、主体、调度、租约与缓存修复；S11 接续分析一致性与消费者交付。** S04–S06 实施基线为 main@e08571b，交付提交见 Git 历史。立项源码为 e3b6f5f；生产事实沿用2026-12-06 11:48–11:53 UTC只读快照。

**结论：以现有统计算法交付完整七模块。按源码依赖拆成可验收工作包。** 本轮收敛技术范围，并把已知迁移、消费者和构建阻力写入对应任务。

先完成后端实施与生产验收。用户随后决定前端产品与交互。当前源码已完成 S01–S09。S10 修复数据失效、调度、租约与缓存，并验收生产回填、资源与翻译。S11 完成分析契约和消费链路。翻译使用自托管 MTran。

## 1. 方向、术语与退出条件

**采用成熟开源计算组件、PG16 和现有领域任务。保留七类分析与完整自定义能力。** 本版移除 LLM、Embedding、向量库与模型编排任务。

本轮核对各链路的可替换边界。直接复用已适配组件。主题求解器以 scikit-learn 为替换首选。候选先完成有界适配切片，再进入默认运行链。

### 1.1 交付范围

1. 用户可单独调用或组合 trends、facets、topics、sentiment、pain_points、comparison、evidence。
2. Scope 支持授权全库、30 社区集合、任意社区、monitor、平台、关键词、作者与过滤组合。
3. 时间支持 7/30/90 天和最多 90 天的自定义窗口。
4. 预计算层服务常规图表。即时聚合服务已支持的小查询。异步任务服务深度分析。
5. 采集日额度统一为 Free 5,000、Pro 10,000、Owner null。
6. 后端先验收。用户随后决定前端语言、导航和交互。

### 1.2 统一术语

| 术语 | 唯一定义 |
|---|---|
| 存量范围（Scope） | 统一数据筛选契约。全库指当前主体获准访问的存量。 |
| 预计算层（Precomputed OLAP） | 后台按时间桶与有限预设范围聚合的结果层。常规图表直接读取该层。 |
| 深度分析引擎（Deep Analytics Engine） | 基于统一 Scope、分层抽样和统计模型的异步分析层。 |
| 分析模块（Analysis Module） | 可单独调用或组合调用的专业分析能力单元。 |
| 原文证据（Evidence） | 可回溯至帖子或评论 ID、发布时间及原始正文的可核验记录。 |
| 分析运行 | 固定输入、模块和参数的一次持久执行。 |
| 报告 | 用户所选模块结果的组合与导出形式。 |

### 1.3 本轮锁定的返工来源

| 已发现的缺口 | 源码或计划证据 | 本版处理 |
|---|---|---|
| 预计算先于模块实现 | 上版 Phase 3 依赖 Phase 4 的主题、情绪和痛点 | 先完成共享输入与模块，再接预计算消费者 |
| 新表替换已有能力 | 069/083/084/087 已提供任务、租约、结果与压缩证据 | 扩展现有表；取消新 module_result/module_item 和通用变更表 |
| 版本字段缺少来源 | 来源已有 evidence_revision；任务已有 input_fingerprint/dependencies_json | 复用现有字段；明确新字段的计算来源 |
| 下沉服务造成依赖环 | research/scope 已导入 intelligence；content 为严格叶子域 | 共享纯算法和基础选择器；保留领域鉴权与装配注入 |
| Worker 只在源码存在 | tsconfig.build 及 lint:arch 当前仅覆盖 apps/api | 同批交付编译、架构检查、镜像启动与关停 |
| 参数被静默截断 | contracts 允许主题 12/词表 1500；algorithms 截为 10/1200 | 以已发布契约的 12/1500 为上界，同步算法与实际参数回执 |
| 旧消费者收到新协议 | Web 按三种 taskType 与旧同步结果解析 | 新协议走新入口；旧入口保留原响应和错误语义 |
| 迁移期内存漏算 | MTran 当前仍占 512MiB 容器预算 | 迁移期 Worker 768MiB；MTran 退出后再放宽至 1280MiB |
| 跨栈缺陷被算作后端闭环 | F02/F07、热门点击与正文译文均涉及 Web | 分别记录后端就绪和端到端完成 |
| 配额迁移猜测旧意图 | 旧预算值本身缺少设置来源 | 先导出迁移清单；可追溯默认改 null，主动预算保留 |

### 1.4 实施约束

每个工作包先写明输入、输出、消费者和退出条件。实现从已复现问题开始。校验集中在外部输入、授权、资源上界和发布权。

执行器使用固定模块列表与顺序。每种模块保留一种主算法。模型目录只公布已实现参数。

清理工作跟随替换切片完成。旧执行分支在消费者迁移后删除。已有证据与费用事实按原规则保留。

## 2. 外部研究与主推选型

沿用上一轮 2026-12-06 的产品与开源研究。本轮重点核对实现成本、现有代码和依赖顺序。

### 2.1 专业产品的能力划分

| 参考 | 已核对的能力 | 本仓库采用的做法 |
|---|---|---|
| [Brandwatch Topics API](https://developers.brandwatch.com/docs/data-topics) | query/queryGroup 与时间过滤共用；短语、词项、情绪、趋势和 timeSeries 可选择返回 | Scope 与模块参数分离；只执行用户选择的模块；词项直接关联原文 |
| [Meltwater Explore](https://community.meltwater.com/meltwater-product-answers-428/meltwater-explore-10974) | Saved Search 供看板复用；Ad hoc Search 支持临时探索；Boolean 与语言、来源、情绪过滤组合 | 预设 Scope 和自定义 Scope 共用解析器；保存查询只保存参数 |
| [Sprout Social Listening](https://support.sproutsocial.com/hc/en-us/articles/360037756831-Customizing-Listening-Topic-Insights) | 来源、主题、关键词、情绪和内容类型过滤作用于多个分析视图 | 同一 Scope 驱动趋势、主题、情绪和证据；各模块保持独立输出 |
| [GummySearch 历史发布记录](https://gummysearch.com/releases/) | 社区发现、主题、痛点、解决方案请求和历史讨论构成独立研究能力 | 保留社区 Hub 和独立 pain_points 模块；结果返回影响社区与证据链 |
| [SparkToro](https://sparktoro.com/) | 用户定义受众，再查看网站、主题、关键词、社交账号和 Reddit 订阅等维度 | 用户定义 Scope，再按多个维度探索；每个维度标明数据来源和分母 |

GummySearch 于 2025-11-30 停止新增商业业务。其 [公告](https://gummysearch.com/closing-time/)在 2026-11 预告了新的市场研究产品。本方案参考旧版能力划分。

Sprout 官方页面直抓返回 403。上轮使用官方域名的检索摘录核对过滤项。其余上述页面已读取正文。产品参考支持“预设看板与自由分析并存”的定位。

### 2.2 唯一主推算法组合

| 能力 | 采用的算法 | 当前落点与改进 |
|---|---|---|
| 趋势与分面 | SQL 精确计数、真实前窗、稳健 MAD 异动检测 | intelligence queries/analytics；补覆盖和缺测 |
| 关键短语 | 现有中英分词、词形归一、停用词、文档频次与背景降权 | shared/text/analysis；统一 span 和 DF 分母 |
| 主题 | 稀疏 TF-IDF + 成熟 NMF；类级短语命名 | 首选 scikit-learn 替换求解器；保留 Node 输入、标签和证据 |
| 情绪 | 现有双语词典、否定、转折与分句 | shared/text/sentiment；返回未分类量 |
| 对象立场 | 对象所在分句的支持/反对规则 | 复用对象匹配与情绪；冲突为 mixed，证据不足为 unclassified |
| 痛点与需求 | 现有五类需求规则、词项相似度、去重与 MMR 代表句 | findings-analysis、need-expressions；返回结构化原句 |
| 对比与共现 | 现有对象/属性匹配、句内共现、分组精确计数 | mention-matrix、comparison-analysis |
| 证据 | 内容 ID、字段投影 SHA-256、UTF-16 半开偏移 | materialize-evidence 与现有压缩索引 |

[BERTopic c-TF-IDF 源码](https://github.com/MaartenGr/BERTopic/blob/master/bertopic/vectorizers/_ctfidf.py)提供类级词项表示参考。本项目只采用其统计思想。

[YAKE](https://github.com/INESCTEC/yake)和 [RAKE](https://github.com/csurfer/rake-nltk)用于对照候选短语质量。实施复用现有分词和短语代码。

主题数保持已发布的 2–12。词表保持 50–1500。移除上版 30 主题、12000 词表及多算法切换承诺。

痛点标题和摘要由簇标签、计数和代表句模板生成。期望、约束和替代方案只从明确原句提取。缺失字段返回 null。

### 2.3 明确退出的工作

LLM、Embedding、pgvector、HDBSCAN、模型路由、prompt 管理、向量索引及语义增强路线全部移出实施清单。研究链接仅作历史对照。

当前 4 vCPU / 3.8GiB 主机沿用 PG16 和 Node。百万行先优化索引、窄列扫描、分层样本和后台批次。容量升级仍使用同一算法与契约。

### 2.4 PG16 与翻译依据

- [PG16 SELECT](https://www.postgresql.org/docs/16/sql-select.html)：任务认领使用短事务和 SKIP LOCKED。
- [PG16 REFRESH MATERIALIZED VIEW](https://www.postgresql.org/docs/16/sql-refreshmaterializedview.html)：整份替换成本支持采用普通聚合表与持久脏桶。
- [PG16 资源参数](https://www.postgresql.org/docs/16/runtime-config-resource.html)：按算子控制 work_mem，重 SQL 单并发。
- [PG16 客户端参数](https://www.postgresql.org/docs/16/runtime-config-client.html)：按执行阶段设置查询期限。
- [Google Cloud Translation NMT](https://docs.cloud.google.com/translate/docs/advanced/nmt-model)：专用 NMT 支持 Basic v2 接口。
- [翻译请求规范](https://docs.cloud.google.com/translate/docs/translate-text)：通过现有 TextTranslator 接口接入 model=nmt。

曾通过 Context7 评估 Google 接口；按自托管成本目标，翻译使用 MTran。现有 MTran 的错译、生成长度错误和内存队列问题继续列为必修。

### 2.5 全链路开源替换决策

决策按源码、官方文档、依赖、数据契约和运行边界制定。以净工作量与质量收益选型。允许薄包装、字段映射和少量源码调整。适配后保留原业务契约，并删除被替代的自研职责。

| 链路 | 成熟工程 | 本期决定 | 工作量变化 |
|---|---|---|---|
| API/schema/OpenAPI | 已有 Fastify/TypeBox/Ajv | 直接沿用 | 继续由契约生成校验与文档 |
| PG查询/流式导出 | 已有 pg/pg-query-stream | 直接沿用 | 复用连接、事务、背压与游标 |
| RSS/XML | 已有 rss-parser | 直接沿用 | 只维护来源字段映射与阅读政策 |
| HTML/清洗 | 已有 Cheerio/sanitize-html | 直接沿用 | 合并重复清洗策略 |
| 语言/词干 | 已有 franc-min/Intl.Segmenter/wink | 直接沿用 | 共用分词与偏移，减少独立实现 |
| 主题数值计算 | scikit-learn + SciPy | 替换首选；在S04完成适配切片 | 删除自研矩阵更新、初始化与迭代调参 |
| 英文情绪 | VADER | 有界候选；保留现有同步评分接口 | 可替换AFINN英文规则，复用标点、否定与程度处理 |
| 中文情绪/对象立场 | 现有词典与对象分句 | 保留 | 继续修已复现文本；维持未分类标签 |
| 关键短语 | 现有TF-IDF/DF；YAKE作对照 | 保留共享短语管线 | 省去多套提词引擎和坐标适配 |
| 痛点/需求 | 现有规则、聚类、MMR | 保留领域装配 | 主题可复用成熟求解器；需求字段保持原句依据 |
| 共现/异常/趋势 | PG集合计数、已有统计与稳健检测 | 保留 | 共现定义、窗口和分母由领域确定 |
| API/Worker任务 | 当前持久任务与lease | 保留 | 只修锁、续租、超时和装配 |
| Node CPU线程池 | Piscina | 薄适配替换首选，纳入S02 | 删除手写spawn、消息调度、线程恢复与关停核心 |
| 新持久翻译 | 现有 TextTranslator + MTran | 持久任务与有界并发 | 复用自托管模型与片段缓存 |
| Feed分发 | 现有候选、分层、多样性与轮次 | 保留 | 只修召回资格、窗口、曝光和游标 |
| 采集provider | 现有连接器和Run/费用协议 | 保留 | 复用SDK/HTTP接口，保留付款和写入语义 |
| 文章正文 | Mozilla Readability | 按全文采集需求接入 | 用成熟正文抽取替代站点正文启发式 |
| 权限/配额/审计 | 现有领域模型 | 保留 | 统一调用路径和原子预扣 |
| 部署/迁移/验证 | 当前镜像、SQL迁移链、隔离PG16 | 沿用并补完整产物 | 接入新入口与计算依赖 |

### 2.6 首选替换的最小适配

**NMF：替换数值核心，保留数据边界。**

[scikit-learn NMF](https://scikit-learn.org/stable/modules/generated/sklearn.decomposition.NMF.html)提供稀疏输入、初始化、收敛判定与迭代回执。S04优先复用这些实现。

- Node继续产生规范化词项、词表、稀疏计数与文档ID。
- Python只接收有界矩阵和参数，返回主题权重与归属。
- Node继续生成主题名、响应投影与原文证据。
- 共享词表支持中文、英文和技术标识。原文span始终使用Node坐标。
- Python按任务启动，归入现有long CPU槽。超时和取消终止子进程。
- 显式限制BLAS/OpenMP线程为1。内存包含父进程、子进程和序列化副本。
- 固定随机种子，记录n_iter、收敛状态和methodVersion。
- 研究任务和Feed story-insights共同使用当前求解器。两者迁移或退役完成后再删除旧实现。

S04已接入Python/SciPy依赖与编译产物。运行镜像改为Debian slim，API与Worker共用该镜像。固定依赖见deploy/analytics-requirements.txt。

替换门禁为代表语料、空词表边界、默认5k输入和取消。比较主题混杂、代表原文、耗时与RSS。门禁通过后使用唯一默认实现。

**英文情绪：保留原接口和标签语义。**

[VADER原版](https://github.com/cjhutto/vaderSentiment)采用MIT许可证。[JS移植版](https://github.com/nimaeskandary/vaderSentiment-js)采用Apache-2.0。npm元数据为1.1.3，修改时间2022-06-28。

Node版最接近当前同步scoreBilingualSentiment接口。先核对官方例句和现有技术词样例。保留中文评分。

VADER的compound与当前score分别标明方法版本。零情绪线索继续标记unclassified。对象立场继续按对象所在分句判断。

**正文抽取：在真实HTML入口接入。**

[Mozilla Readability](https://github.com/mozilla/readability)采用Apache-2.0。Node需要DOM实现。继续使用既有HTTP入口、SSRF限制、响应上界和sanitize-html。

当前RSS链路主要读取feed内文本。Readability消费已取得的文章HTML。全文抓取作为明确采集动作受理。

sources.ts的article函数按400字符推定full。改为按来源字段与抽取结果记录summary/full。长摘要保持summary。

### 2.7 保留现有链路的选型依据

[pg-boss](https://github.com/timgit/pg-boss)支持独立队列表、事务投递、优先级与重试。现有系统的主要工作是费用、授权、证据和发布。迁移队列还需适配历史任务与未决Run。本期复用现有任务表。

[Piscina](https://github.com/piscinajs/piscina)已通过Node24临时适配探针。采用两个单线程池，分别服务fast与long。保留CpuExecutor.run/stop外观与受理上界。

薄适配器负责lane选择、source/compiled路径、超时和preadmitted容量。Piscina负责排队、线程生命周期、AbortSignal、resourceLimits与关闭。按既定独立lane目标移除借槽分支。

现有runCpuJob命名导出可直接调用。错误经包装器返回message/statusCode。探针确认Piscina传输的Error会丢失自定义statusCode。

Python子进程由Worker的long计算通道启动，与Node long任务共用一个计算许可。取消和关停直接管理子进程。Piscina负责Node线程。

DuckDB/Polars适合独立批处理。本期范围查询直接使用PG16。继续维护唯一授权数据真源。

Superset/Metabase/Orange适合通用BI或人工分析参考。本产品保留来源/批次授权、原文span、收费确认和模块API。继续采用组件级替换。

### 2.8 本轮研究结果与任务删减

- 取消自研NMF数值优化、额外初始化方法与收敛求解器开发。
- 取消新RSS解析器、通用任务框架和通用推荐系统迁移。
- 分词与清洗继续合并现有成熟库调用。
- S04增加一个成熟求解器适配切片，S06复用其输出。
- S08处理Feed NMF消费者和正文完整性标识。
- S09 复用 MTran，交付持久任务与有界并发。
- 原有S01–S11依赖保持有效。

本轮读取官方文档、源码说明与npm元数据，并在/tmp运行两组独立探针。

- Python venv首次遇到ensurepip缺失。使用已安装uv建立临时环境后完成实测。
- scikit-learn1.7.2/SciPy1.15.3处理5000×1500合成稀疏矩阵，nnz=100000。探针计算段约0.17s，进程峰值RSS约127MiB，NMF迭代6次。
- 空词表返回ValueError。Node适配器按现有协议返回insufficient_data。
- 原版VADER通过肯定、否定、标点强调与无线索例句。
- Piscina在Node24通过命名导出、运行中取消、取消后继续执行和优雅关闭。
- 合成矩阵用于检查接口和资源路径。真实语料质量与Worker镜像门禁在S04完成。

临时结果为/tmp/siftline-oss-nmf-result.json与/tmp/siftline-piscina-result.json。业务代码与生产保持原样。

## 3. 立项历史基线（2026-12-06）

本节保留立项时的源码、缺陷与生产数据快照。现行源码状态以[当前状态](../status.md)为准。后续各工作包列出实施要求与退出条件。

| 对象 | 已核实事实 |
|---|---|
| 分支 | 后端 main@e3b6f5f；Web feat/r7-web@b9e8e7c |
| 工作区 | 本轮开始已有上一轮文档 diff；Web 工作区干净 |
| 生产 | 唯一部署 siftline-production；API rbug-live2；89 条迁移；Web 已切流 |
| 内容 | 11:48:54 共 212,526：Reddit 帖 23,183、评论 173,330；X 帖 9,846；Web 文章 6,167 |
| 来源 | 总 278、活跃 206；Agent Key 显式授权 193 来源 |
| 社区 | 存量 1,601；直接 community target 80，其中 62 与存量相交 |
| 定向集合 | 核心 monitor 绑定 29 个启用社区；AskHistorians 保留收费未决与自动采集阻断 |
| 分析 | 成功任务 12、失败 6、取消 2；task_item 29,757 |
| 空表 | research_cache、open_topic、open_topic_source、当时 analysis_result 均 0；analysis_result 仍有消费者 |
| Rollup | 核心监测 31 个日桶、58 个 6h 桶；日热词复制同一数组；6h 热词全空 |
| 同窗对账 | UTC 11-06 起 available 帖 1,139、评论 9,580；平台累计评论 621,759 |
| 90 天存量 | 可用内容共 133,130 条，按前轮 SQL 时间依据统计 |
| 配额 | Free 5k/20 请求/单批 2k/采集 30 天；Pro 10k/100/5k/180 天 |
| 多重上限 | monitor 默认 1k、schema 最大 20k；全站现场 500k/日，代码缺省 20k |
| 运行 | 单进程；API pool 8、后台 pool 4、3 个 LISTEN；2 个常驻 CPU 线程可借槽 |
| 资源 | 4 vCPU、约 3.8 GiB；DB 约 1,001 MB；PG shared_buffers 512MB、work_mem 16MB |
| 翻译 | 541 条 mtranserver/fragment；成品持久，任务驻内存 |
| 产物 | Feed、研究 routes/tasks/evidence-export 与本地 dist 哈希相同；R6.2 导出代码已进生产产物 |

两份报告的早先总数为 212,523。brief 的 212,619 与早先分项合计相差 96。后续正常采集增加了 3 篇 Web 文章。

### 3.1 源码对应关系

下列模块路径位于 `src/modules/`。行号以 e3b6f5f 为基线。

| 现状 | 源码位置 | V3 动作 |
|---|---|---|
| API 启动全部循环 | `apps/api/src/server.ts`；`app.ts` onReady | 拆 API 与单 Worker |
| 全局 SQL 10s、lock 3s | `src/storage/db.ts:createPool` | 分类期限与独立控制连接 |
| 发布持任务行锁重验 | `research/tasks.ts:481–539` | 锁外重验、现有 lease_token 栅栏与短发布 |
| 两种采样协议 | `sample-snapshot.ts:loadResearchSample`；`tasks.ts:385–431` | 七模块共用分层样本与输入 manifest |
| discovery 已有分层 | `sample-snapshot.ts` 平台×时间三分位×互动三分位 | 加社区与真实日桶，保留既有改进 |
| sentiment/topic 偏高互动 | `tasks.ts` 的 ranked CTE | 用统一分层策略替换高互动截断 |
| 参数不一致 | contracts/research 接受 12/1500；algorithms 限为 10/1200 | 统一契约上界和实际参数 |
| 已有 NMF/情绪 | `research/algorithms.ts`；`shared/text/analysis.ts:runSparseNmfUpdates` | 直接保留并模块化 |
| 已有痛点/对比 | `findings-analysis.ts`、`need-expressions.ts`、`mention-matrix.ts` | 独立 pain_points/comparison，共用输入 |
| 复制词项、整监测删桶 | `intelligence/rollups.ts:refreshMonitorRollups` | 按脏桶覆盖，保存历史日桶 |
| previous 固定 null | `intelligence/analytics.ts` | 生成真实前窗与覆盖状态 |
| 社区 TopN 后过滤 | `getCommunityDeepDive`、`queryCommunityMatrix`、`queryAuthorDirectory` | WHERE 下推后再 LIMIT |
| 两套 tokenizer | `intelligence/metrics.ts`、`shared/text/analysis.ts` | 保留唯一分词与短语协议 |
| Feed publicOnly/lane 排除 | `feed/sql.ts`、`feed/queries.ts`、`content/search.ts` | 扩授权召回，保留公开字段隔离 |
| 翻译整体状态遮挡片段 | `content/translations.ts`、`platform/translation-queue.ts` | 持久任务与逐片段状态 |

## 4. 统一数据模型与后端清晰度

### 4.1 所有权与依赖

| 所有者 | 职责 |
|---|---|
| access | 身份、会话、授权与 MFA |
| collection | 来源、任务、批次、原子预扣、费用与 raw |
| content | canonical、发现、观测、基础内容选择、特征与翻译 |
| intelligence | monitor、社区、预计算层与脏桶 |
| research | 分析运行、模块结果、抽样、证据与导出 |
| feed / workspace | 阅读召回与行为 / 收藏和个人查询 |
| shared / apps | 无数据库依赖的算法 / API 与 Worker 装配 |

跨域导入使用公开 index.ts。表所有者执行写入。现有门禁允许业务表跨域 SELECT/JOIN。敏感表继续受读隔离约束。

research 保留 project/monitor/adhoc 的权限解析。content 保持叶子域。装配层继续注入 visibility 与项目范围。

研究与预计算共用的纯算法进入 shared/text。公共基础选择器只接受已解析范围。预计算按自身领域权限装配输入。intelligence 保持单向依赖边界。

### 4.2 最小数据链与存储复用

```text
commitContentBatch → canonical / discovery / observation
  → 现有来源 revision + 同事务脏桶
  → 共享文本特征 / 基础选择器
  ├─ 分析运行 → 所选模块 → 现有结果与证据表
  └─ 同一算法 → 社区/monitor 预计算 → 只读图表
```

| 对象 | 处置 | 直接消费者 |
|---|---|---|
| content/discovery/observation/batch | 沿用 | 检索、Scope、统计与证据 |
| collection_source.evidence_revision | 沿用 | 数据变化检查、预计算失效与修复 |
| intel_research_task | 沿用 scope/config/summary/dependencies/progress/retry/lease | 调度、模块状态、输入快照 |
| intel_research_task_item | 沿用情绪、主题与 findings_json | 内容归属与证据筛选 |
| intel_research_analysis_result | 扩展 kind、任务引用与 adhoc 范围 | 已完成模块结果与缓存 |
| intel_research_analysis_evidence | 沿用压缩索引 | 短语、主题、痛点与矩阵证据 |
| content_text_feature | 新增具体特征缓存 | 情绪/意图过滤、提词与预计算 |
| intel_rollup_bucket | 扩展时间依据、分母与版本 | 趋势与分面 |
| intel_rollup_dirty | 新增持久待刷新键 | 增量刷新与回填 |
| intel_insight_snapshot | 新增固定窗结果 | 首屏、社区与 monitor |
| content_translation_task/work | 新增请求与去重片段 | 持久翻译与逐片段进度 |

任务项已有三类归属字段。对比和短语使用现有证据索引。取消另建 module_result/module_item。已完成模块通过现有结果行的 ID 引用。

来源提交路径已有 revision、NOTIFY 和装配回调。为脏桶补具体事务回调。脏桶写入与内容提交共用事务。回调保存受影响的旧/新桶键。

Worker 用现有来源 revision 做补偿检查。通知负责唤醒。持久状态负责恢复。取消通用内容事件表与事件总线。

084 的旧 kind、project/monitor 互斥和 32 slot 规则要一起迁移。新任务结果复用任务受理上界。旧同步结果继续使用原 slot 与 TTL。新结果按任务到期时间管理。

### 4.3 输入与版本的实际来源

| 字段 | 来源与语义 |
|---|---|
| scopeKey | 主体与规范化查询意图。预设窗使用 7d/30d/90d 标识 |
| resolvedWindow | 本次执行解析后的 UTC 绝对边界 |
| inputSnapshotId | 现有任务 ID 与输入指纹；绑定输入和 resolvedWindow |
| dataRevision | 有效来源 evidence_revision 与现有项目/monitor revision 的指纹 |
| aclRevision | 当前授权来源/批次及主体权限的指纹；沿用现有鉴权查询 |
| methodVersion | 分词、规则、NMF 与输出协议的版本常量 |
| moduleKey | 输入指纹、模块、参数与 methodVersion |

snapshotAt 只进入输入身份。预设范围的 scopeKey 保持稳定。

一次读快照生成统计、样本 ID、投影指纹和上下文。采样模式只固化入样清单。总量与覆盖随快照保存。

新增内容使结果 stale。已冻结计数保留原 asOf。撤权或原文投影变化使相关结果拒读。原生指标变化保留历史 observedAt。

同主体、同输入的成功模块可复用。模块更换参数只重算该模块。首次交付使用已完成结果缓存与现有 Idempotency-Key。

## 5. Scope 与完整自定义能力

### 5.1 参数与组合规则

```ts
// V3 目标契约。
type QueryExpression =
  | { op: 'term' | 'phrase'; value: string; fields?: ('title' | 'body')[] }
  | { op: 'and' | 'or'; args: QueryExpression[] }
  | { op: 'not'; arg: QueryExpression };

type Scope = {
  universe: 'authorized' | 'baseline30';
  monitorIds?: string[];
  projectId?: string;
  sourceIds?: string[];
  batchIds?: string[];
  communities?: string[];
  platforms?: ('reddit' | 'x' | 'bluesky' | 'web')[];
  query?: QueryExpression;
  authors?: { platform: string; id?: string; handle?: string }[];
  window: { preset: '7d' | '30d' | '90d' } |
          { from: string; to: string };
  timeBasis: 'published' | 'collected' | 'published_at_or_first_seen';
  filters?: {
    kinds?: ('post' | 'comment' | 'article')[];
    languages?: string[];
    domains?: string[];
    minScore?: number;
    minLikes?: number;
    minNativeComments?: number;
    metricMissing?: 'exclude' | 'include';
    sentiment?: string[];
    intents?: string[];
    classificationVersion?: string;
  };
};
```

同维度多个值取并集。不同维度取交集。多个 monitor 先取其授权 membership 并集。服务端随后应用社区、平台和内容过滤。

省略数组沿用该参数的默认范围。显式空数组表示空选。source/batch 条件在同一获准 discovery 上生效。全库始终取当前授权交集。

关键词支持词、短语、AND/OR/NOT 和括号。服务端复用现有查询词法与数据库搜索能力，补齐 Boolean AST。服务端使用参数化 SQL。初始上界为 64 个叶节点和 8 层深度。

### 5.2 时间与派生过滤

- 服务端一次解析预设窗。响应返回完整年份、UTC 半开区间和 snapshotAt。
- 自定义窗口跨度最多 90 天。用户可查询已保留的历史时段。
- collected 使用该授权 Scope 内的首次发现时间。
- published_at_or_first_seen 使用发布时间，缺失时使用该 Scope 的首次发现时间。
- 预计算层在后台处理首尾部分桶。读接口直接返回固定窗结果。
- 原生 score、likes 和 comments 分别过滤。响应返回指标适用平台与缺测数量。
- 情绪和意图过滤绑定 classificationVersion。缺失特征时返回 feature_pending 与覆盖。用户可显式提交异步分析补齐。
- 使用情绪筛选后再运行情绪模块时，结果标明过滤后总体和过滤前总体。

## 6. SQL 路径与预计算层

### 6.1 三条查询路径

| 路径 | 数据 | 行为 |
|---|---|---|
| 预设图表 | 固定窗结果与日桶 | GET 只读；目标 p95≤2s |
| 即时分面 | 已支持的索引范围与已有特征 | SQL≤3s；返回精确计数 |
| 深度分析 | 一次输入快照与有界语料 | 持久任务；重 SQL 单并发 |

execution=instant 使用即时预算。execution=async 直接入队。execution=auto 按已公布查询形状选择执行层。复杂派生筛选直接异步执行。

SQL 超时返回明确错误。执行器保留所选层与失败阶段。用户可用同参数显式提交异步分析。

### 6.2 SQL 实施规则

1. 复用 compileContentFilter、授权 visibility 与现有 membership。
2. 先筛来源、批次、社区和时间，再收窄 ID。
3. 用 EXISTS 或去重 ID 消除多路 discovery。
4. 社区 WHERE 在 TopN 前生效。
5. 聚合只读必要列。正文在 ID 确定后批量水合。
6. 统计、样本和上下文共用一次输入准备。
7. 状态 GET 读取状态、到期与范围授权。
8. resultAvailable 表示已有获准的未到期结果。结果与证据读取再核原文版本。
9. 版本未变时复用校验结果。版本变化时只核冻结 ID 与引用。
10. 索引改动先检查已有前缀，再在隔离 PG16 保存对应 EXPLAIN。

业务查询继续位于自己的领域。共享范围与谓词。百万行继续使用现有普通表和索引。

### 6.3 预计算范围、增量与权限

预计算只覆盖 30 社区、单社区、活跃 monitor 和相应 union。公开与用户授权范围分别生成结果。自定义组合走即时聚合或异步分析。

日桶保留 180 天。单次窗口最多 90 天。额外 90 天支持完整前窗。6h 桶保留最近 14 天。

- 每个日桶使用本桶语料和有效文本分母。
- 迟到、编辑与删除标记旧/新桶。
- Worker 只覆盖目标桶。
- 固定 7/30/90 天结果由后台处理首尾部分桶。
- 授权变化使旧结果立即失效，并触发相应范围重建。
- Worker 持久保存待刷新键和回填位置。
- 回填每批 500–1000 条，先 30 社区，再活跃 monitor，再全部社区。

后台预计算使用现有 owner/public 领域授权。读取时检查当前权限。交互研究继续验证浏览器执行会话。预计算采用独立的具体领域入口。

全部社区生成目录和常规趋势/分面。30 社区生成主题、情绪和痛点。预计算复用 Phase 3 已验收的算法、样本和证据协议。

轻聚合新鲜度目标为 5 分钟。30 社区的分析结果目标为 15 分钟。长尾社区目标为 24 小时。响应返回实际 generatedAt、覆盖和缺桶。

### 6.4 数据精确性与容量

独立作者按完整 Scope 去重。p90 从完整值计算。union 先去重 canonical。每个词项返回 documentCount/eligibleDocumentCount。

低样本返回 insufficient_data 和实际计数。TopN 返回 otherCount、missingCount 与游标。未知语言和作者单列。

| 对象 | 初始设计预算 |
|---|---|
| 30 社区与 union 日桶/快照 | ≤64MiB |
| 全部 1601 社区轻桶 | 含索引目标≤384MiB |
| 近期文本特征 | 目标≤512MiB |
| 30 天研究结果与证据 | 目标≤1GiB |
| 常规首屏 | ≤512KiB |

隔离实例按实际行宽确认容量。达到空间预算时暂停新重任务，继续提供已存结果与轻查询。

## 7. 深度分析引擎与七类模块

### 7.1 最小执行协议

一次运行选择一个或多个模块。每种模块在一次运行中出现一次。不同参数的重复实验使用新运行，并可复用同一输入。

执行顺序为输入→所需特征→所选模块→结果汇总。顺序固定。已完成模块独立发布。错误直接记到对应模块。

运行状态支持 partial。模块状态保存于现有任务 summary_json。运行使用现有 lease_token 和 retry_count。失败模块可单独重试。成功模块保留原输入和结果。

新运行扩展数据库 task_type/status 约束。认领、清理、重试和列表 DTO 同批更新。

### 7.2 七模块

| 模块 | 自定义参数 | 输出与实现 |
|---|---|---|
| trends | 粒度、指标、前窗、异动敏感度 | 精确量、deltaRatio、真实基线与异动 |
| facets | 维度、指标、TopN、游标 | 社区/平台/作者/域名/kind/语言/意图分面 |
| topics | 2–12 主题、50–1500 词表、1–3 词短语 | 成熟稀疏NMF、主题占比、稳定编号与时间曲线 |
| sentiment | 时间粒度、语言、stanceTargets | 双语情绪、对象立场、分时分布与原句 |
| pain_points | 意图、最小簇量、社区分组 | 需求规则、痛点簇、频次、社区和代表句 |
| comparison | 对象/社区分组、别名、属性、共现单位 | 横向指标、share、差异词与共现矩阵 |
| evidence | 节点或 Scope、原帖/评论、排序、游标 | 原文、父上下文、已收录高分评论与 span |

sentiment 在对象所在分句判断立场。冲突标签为 mixed。缺少线索时为 unclassified。结果保存触发规则与原句。

pain_points 统一旧重复名称。机会摘要使用可核验计数和代表句模板。

### 7.3 采样、总体与全量边界

默认沿用 5000 样本和 16MiB 输入预算。含上下文合计 24MiB。用户可设置 20–20000 样本。

采样改为真实 UTC 日与社区分层。层内使用稳定 hash。默认预算先覆盖非空日期，再在平台/社区间轮转。保留已有互动分层信号。

字节预算也按层轮转消耗。执行器返回 seed、每层总体/入样数、遗漏层和截断状态。

总体量和趋势来自完整 Scope 的精确统计。文本模块返回真实样本占比。主题编号在同一次运行中固定。

coverage=all 沿用现有 10000 条、16MiB 与单文档 256KiB 边界。超过上界时返回明确的资源错误和 sampled 选项。

大范围默认交付完整统计与代表性语料分析。取消百万条文本全量主题分配、长任务检查点引擎及 15 分钟运行模式。

### 7.4 原文证据

图表、词项、主题、情绪、痛点与矩阵单元格均返回 evidenceRef。预计算与异步结果使用同一证据结构。

预计算固定保存内容归属、输入指纹和节点引用。它复用现有结果/证据索引。读接口依当前主体重验范围。

引用使用 snapshotId/runId、resultId、moduleId 与 nodeId。证据接口依据结果关系解析引用。沿用现有压缩索引和任务项。

- 原文返回 contentId、kind、平台、社区、发布时间与字段。
- span 使用 projectionSha256 与 UTF-16 半开偏移。
- 读取重新验证当前权限与原文投影。
- 父上下文可超出时间窗，并标记 contextOnly。
- 已收录评论按原生得分排序。缺失评论返回覆盖状态。
- 额外采集继续使用独立 preview/confirm。
- 导出保留 complete、背压、断连取消和授权重验。
- raw 到期继续拒读。

## 8. 可靠异步与单机资源

### 8.1 目标与迁移顺序

```text
Caddy → API：鉴权 / 预计算读取 / 小查询 / 提交任务
          pool 6
             │
            PG16
             │
单 Worker：control 1 + data 2 + 现有 LISTEN
  ├─ collection IO 3
  ├─ translation IO 2，预热≤1
  ├─ fast CPU 1：采集准备
  ├─ long CPU 1：分析与特征
  └─ Rollup / 清理：分批低优先级
```

保留现有三条 LISTEN。常规连接目标为 12。先隔离控制连接，再按实际负载收紧 data 并发。

Phase 1 移走采集、研究、monitor 和清理。旧同步分析暂留原 CPU 入口。Phase 3 将其接入同一 Worker，再删除 API 重计算线程。

翻译与预热一起在 Phase 5 迁移。API 在持久翻译完成前继续维持现有内存运行时。

access 发信沿用原有两槽和关停契约。

### 8.2 发布与恢复

先在隔离 PG16 复现行锁阻塞心跳。将重验移出任务行锁。最终事务保留 token/attempt 检查、必要写入与发布。

默认复用现有 UNNEST 写入、lease_token、retry_count 和 progress_stage。新增机器可读 failure_code。锁内耗时目标≤1s。

若实测证据写入触顶，再复用现有结果 ID 分批准备。发布只切结果引用。lease_token 继续作为旧执行器的栅栏。

输入新增仅影响新鲜度。冻结输入的撤权或投影变化返回明确错误。超时、取消、租约丢失与发布失败各有终态。

关停先停止认领。执行器再等待或取消在途工作。费用未决与已知 Run 保留原状态。最后关闭 CPU 与数据库连接。

### 8.3 完整构建与部署切片

新增 apps/worker 时，同批更新：

- tsconfig.build.json 与类型检查范围。
- package.json 的启动命令和 lint:arch 输入。
- .dependency-cruiser.cjs 的装配入口规则。
- scripts/build-api.mjs 所用编译范围与迁移产物检查。
- Compose 的同镜像双入口、环境、健康与 stop_grace_period。
- compiled smoke 的 API/Worker 入口、启动和关停。

迁移命令在部署阶段执行一次。API 与 Worker 各自启动运行。旧进程交出租约后，新 Worker 才开始派发。

### 8.4 初始预算

| 对象 | 当前预算 |
|---|---|
| API | 384MiB |
| Worker | 768MiB |
| MTran | 512MiB |
| PG | 1350MiB |
| 代理/出口 | 128+192MiB |
| 服务合计 | 3334MiB |

宿主约 3911MiB。设计余量约 577MiB。实际资源验证包含 MTran 仍运行的迁移场景。

PG shared_buffers 保持 512MB。目标全局 work_mem=4MB。重查询局部最多 16MB。重 SQL 最终并发为 1。

轻 SQL 3s；control SQL 1s/lock250ms；后台重 SQL 20s。同步清理函数内硬编码的 8s/10s 期限。5k 分析沿用 CPU120s 的当前上界。

日志保存 task/module/stage、attempt、pool wait、SQL/CPU/发布耗时、队列年龄和 RSS。沿用现有日志系统。

## 9. 配额、费用与 90 天规则

### 9.1 唯一配额语义

| 层 | V3 规则 |
|---|---|
| 账户日资源 | Free=5,000；Pro=10,000；Owner=null；UTC 日 |
| 入口 | 手动、定时、回填、水合共用同一账户账本 |
| 请求数 | 保留计量；瞬时速率和并发负责节流 |
| 单批 | Free/Pro 目标 5k/10k；Owner 使用有限计划及实际 provider 子批次 |
| monitor | 默认 null 继承；仅保留用户明确设置的预算 |
| 系统 | 移除 1k/20k/500k 隐含业务帽；保留 enabled、真实供给上界和显式费用预算 |
| 采集回看 | Free 提升至 90 天；Pro 保持 180 天；Owner 按明确计划和 provider 能力 |
| 存量分析 | 所有套餐单次窗口跨度≤90 天；模块选择独立于采集套餐 |

Owner 按 role 判定。其他主体按套餐及显式覆盖执行。Machine Key 继续继承主体身份和来源 scope。

### 9.2 原子预扣与来源复用

- preview 和正式受理共用 estimate/admit 函数。
- user 级短锁保护跨 provider 的日资源总账。
- 同一物理 source job 保存唯一 billing principal。
- 同账户多个 monitor 复用该 job，只扣一次。
- provider 费用对应实际请求和 Run。
- 多来源发现同 canonical 时，数据统计去重，真实费用保留。
- 共享来源的调度主体明确同意承担费用。
- 预算记录 estimated、held、consumed 和已确认未使用量。
- unknown 保留 hold。已知 Run 继续读取原 Run。
- 大计划复用现有父子任务和 checkpoint，按确认上界执行。

### 9.3 实施落点

| 文件或表 | 改动 |
|---|---|
| `collection/policy.ts`、`plans.ts` | 统一身份、套餐、覆盖、estimate 与原子受理 |
| `automatic-hydration.ts`、`intelligence/sql.ts` | 手动/定时/水合共用预算；去默认 monitor 帽 |
| `collection/config.ts`、`managed.ts`、`routes.ts` | 分开真实能力、费用、速率与业务额度 |
| `packages/contracts/src/collection*.ts`、`intelligence.ts` | nullable 额度、预算来源、blocker、单次计划上界 |
| `plan_collection_policy`、`intel_monitor` | 请求帽 null、batch5k/10k、Free90天、monitor 可 null |
| `source_global_budget`、`source_provider_budget`与预算 SQL 函数 | 退役资源业务帽，保留 usage、开关、速率和费用 |

新 monitor 默认 null。可追溯的系统默认迁为 null。主动预算继续保留。缺少设置来源的存量值按 legacyOverride 显式列入迁移清单。

受理复用现有 job.requested_by_user_id，明确一次物理任务的预算主体。共享来源按到期 monitor 选择一个获准主体。其他 monitor 复用结果。无人承担的定时来源暂停派发，并返回 needs_owner。

user 级锁先于 provider usage 行锁。preview、手动、定时和水合共用同一受理函数。原子预扣、费用事实与 unknown 处理保持原有纪律。

raw 保留 30 天。研究结果和翻译缓存各有 30 天 TTL。canonical 存量按其数据保留规则供历史查询。

## 10. Feed、社区、监测与翻译

### 10.1 Feed 与热门

保留 `/feed/stream`。参数独立表达 channelScope、mode、window、scope 和 cursor。

- info 与 social 分开。服务端返回权威频道。
- readerPolicy 分为 primary/updates/catalog/links/media。
- 六个软件 Release 来源归 updates。alpha/beta/rc/nightly 按项目与日期折叠。
- 误标 release 的博客和新闻回 primary。论文目录归 catalog。
- 42 个来源的完整纠偏清单沿用 pi-1 报告 B.3。
- 登录召回读取获准的 monitor_only 内容。评论、基线与详情使用同一权限。
- 匿名继续使用可追溯的公开字段白名单。
- 召回先选窄 ID，再水合正文和译文。
- 候选初始 320–480，分近72h、3–7d、7–30d、30–90d层。
- 同轮使用固定 seed/asOf/rankVersion 和签名 cursor。
- 换批更新 seed，并对有限近期曝光降权。
- social hot 返回热门讨论。info hot 返回热读资讯。
- 扩窗返回 effectiveWindow。曝光在真实可见后批报。

### 10.2 社区与监测

30 社区集合为 baseline30：

`askhistorians, books, buyitforlife, cooking, diy, economics, education, environment, fitness, frugal, futurology, gaming, gardening, health, homeimprovement, jobs, movies, music, nutrition, parenting, personalfinance, relationships, science, smallbusiness, soccer, space, sports, technology, travel, worldnews`。

集合独立于某个私有 monitor ID。29 个启用来源继续复用。AskHistorians 显示 blocked 和可见历史。未决收费保持原状态。

全部社区目录包含仅评论、历史和长尾社区。详情先应用社区 WHERE，再生成摘要与作者榜。存量绑定使用 `mode=bind_existing`，默认 enabled=false。分析过滤独立于采集来源与调度。

探索、单社区与 monitor 使用相同 Scope 时，返回同一指标口径。人工 open_topic 的公开边界先迁移，再替换目录和删除旧表。

### 10.3 统一文本质量

共享流程为清洗→带偏移分句/分词→停用词→背景 DF→多词短语→方法评分→原文证据。

保留 Intl.Segmenter、中英词形归一、否定和术语。每个日桶使用本桶语料。词项返回 documentCount/eligibleDocumentCount。主题返回 topic share 和未分配数量。

### 10.4 持久自托管翻译

翻译采用自托管 MTran。现有 TextTranslator 接口承接有界 HTTP 请求，Worker 与适配器共用并发限额。

content_translation_task 保存请求者、原文版本、片段引用和总状态。content_translation_work 保存去重片段、租约、结果与错误。成品仍写现有 fragment 缓存。

- 提交事务落库后返回 202。
- GET 仅读取任务和缓存。
- 沿用片段 hash、sourceVersion、projectionSha256 与坐标。
- 按段落和句界切分，并使用字符/字节上界。
- URL 与代码原样保留。普通名词和数字保持自然语句。
- 默认八个 HTTP 槽服务交互，可配置 1..8。预热最多占一槽。
- provider 适配器只执行一次调用。
- ready 片段立即返回。整体支持 partial、readyCount 和 totalCount。
- 缓存返回真实 provider、方法与 translatedAt。
- 任务读取与发布重验权限和原文版本。
- 持久记录字符量、调用结果与用量信息。
- 失败片段保留错误。费用不明的超时由显式重试处理。

沿用现有提交字节上界。取消 token 分段器、prompt、JSON 生成修复、多模型路由和模型专用费用账本。

先验收已有 12–20 条授权文本。覆盖折扣、否定、技术名词、URL、代码、版本和长句。MTran 保持常驻服务。

MTran 地址、令牌、超时、字符预算和并发限额由部署配置管理。

## 11. 完整、正交、可组合 API 契约

本节全部为 V3 目标。路径前缀为 `/v1`。现有已实现语义见 [契约](../contracts.md)。

### 11.1 公共结果结构

```ts
type ScopeCoverage =
  | { state: 'ready'; totalScopedCount: number; storedPosts: number;
      storedComments: number; storedArticles: number;
      unavailableCount: number; missingBuckets: number }
  | { state: 'restricted' | 'not_ready'; counts: null; reasonCode: string };

type ModuleCoverage = {
  eligibleTextCount: number; selectedCount: number;
  fitPopulation: number | null; assignedPopulation: number | null;
  unclassifiedCount: number | null;
  omittedStrata: object[]; truncatedByByteBudget: boolean;
};

type AnalysisEnvelope = {
  schemaVersion: 'analytics-v3'; scopeKey: string;
  resolvedScope: Scope; inputSnapshotId: string | null;
  snapshotAt: string | null; aclRevision: string; dataRevision: string;
  window: { from: string; to: string; timezone: 'UTC'; timeBasis: string };
  execution: { layer: 'precomputed' | 'instant' | 'async';
    parameters: object; coverage: 'sampled' | 'all' };
  scopeCoverage: ScopeCoverage;
  freshness: { state: 'fresh' | 'stale' | 'not_ready'; generatedAt: string | null };
};

type ModuleResult = {
  moduleId: string; resultId: string; inputSnapshotId: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  parameters: object; methodVersion: string; cacheHit: boolean;
  coverage: ModuleCoverage; data: object | null; evidenceRefs: object[];
  error: { code: string; stage: string; retryable: boolean } | null;
};
```

不可见统计使用 restricted 分支。未计算指标返回 null。精确零值返回 0。各模块返回自己的有效分母。公开响应返回获准标识或 scopeRef。内部 source/batch 清单保持受限。

### 11.2 接口目录

| 资源 | 请求与结果 |
|---|---|
| `GET /analytics/modules` | 七模块的 schema、参数、预算、方法和可用状态 |
| `GET /explore/overview?window=7d|30d|90d` | baseline30 卡片、union 图表、预计算模块与证据引用 |
| `GET /intelligence/communities` | 全部授权社区目录、搜索、游标、存量与采集状态 |
| `GET /intelligence/communities/:subreddit` | 单社区同窗预计算结果、模块引用与首批证据 |
| `POST /intelligence/communities/:subreddit/monitor` | 幂等存量绑定；返回 monitorId、scopeKey 和采集状态 |
| `GET /intelligence/monitors/:id/overview` | 同一预计算结构，支持 window/from/to |
| `GET /intelligence/monitors/:id/posts` | 同 Scope 内容与游标 |
| `POST /analytics/query` | `{scope,dimensions,metrics,order,limit,execution:'auto'|'instant'|'async'}`；200 精确聚合或 202/runId |
| `POST /analytics/runs` | `{scope,modules:[{id,parameters}],sampling,coverage,inputSnapshotId?}`；Idempotency-Key；202/runId |
| `GET /analytics/runs` | 按主体、scopeKey、模块和状态列运行 |
| `GET /analytics/runs/:id` | 运行阶段、各模块状态、接受参数、失败与进度 |
| `GET /analytics/runs/:id/results?module=…` | 一个或多个模块结果；分别返回 resultId、method、coverage |
| `POST /analytics/runs/:id/cancel` | 取消尚未完成模块；保留已发布结果 |
| `POST /analytics/runs/:id/retry` | 选择失败模块；保留同输入或显式创建新输入 |
| `GET /analytics/evidence?ref=…&after=…&sort=…` | 预计算或模块节点原文；支持相关度/原生得分/时间排序 |
| `GET /analytics/runs/:id/export?format=json|markdown` | 导出用户所选模块与证据；保留完整结束标记 |
| `GET /content`、`/content/facets` | 沿用检索；采用同一 Scope 解析器和指标字典 |
| `POST /content/translations` | 持久翻译受理，返回 taskId 和片段状态 |
| `GET /content/translation-tasks/:id` | 持久任务进度、局部译文、MTran provider、字符用量和错误 |
| `/research/collection-plans/preview`、`/collect` | 沿用显式采购；预览资源、费用、物理上界与阻塞条件 |

GET 预计算读取保持只读。单模块调用使用一个元素的 modules 数组。组合调用使用多个元素。即时查询和异步分析共用 Scope。

### 11.3 模块参数

```ts
type ModuleRequest =
  | { id: 'trends'; parameters: { bucket?: '6h' | '1d'; metrics?: string[];
      baseline?: 'previous_window' | 'none'; anomalySensitivity?: number } }
  | { id: 'facets'; parameters: { dimensions: string[]; metrics?: string[];
      limit?: number; after?: string } }
  | { id: 'topics'; parameters: { numTopics?: number; maxVocab?: number;
      phraseLength?: number; method?: 'sparse_nmf' } }
  | { id: 'sentiment'; parameters: { bucket?: '6h' | '1d'; languages?: string[];
      stanceTargets?: string[]; method?: 'lexicon_rules' } }
  | { id: 'pain_points'; parameters: { intents?: string[]; minClusterSize?: number;
      groupByCommunity?: boolean; method?: 'statistical' } }
  | { id: 'comparison'; parameters: {
      groups: { id: string; label: string; communities?: string[];
        aliases?: string[] }[]; attributes?: { id: string; aliases: string[] }[];
      unit?: 'document' | 'sentence'; metrics?: string[] } }
  | { id: 'evidence'; parameters: { ref?: string; sort?: 'relevance' | 'score' | 'time';
      kinds?: ('post' | 'comment' | 'article')[]; after?: string; limit?: number } };
```

模块目录返回实际支持的方法和参数范围。numTopics 为 2–12，maxVocab 为 50–1500，短语长度为 1–3。对比初始最多 20 组对象与 20 组属性。服务端按输入大小公开计算上界。

各模块只执行上表中的现有主算法。目录返回 methodVersion。实际样本和因数据量缩小的主题数在回执中明确说明。

### 11.4 独立与组合示例

```json
{
  "scope": {
    "universe": "authorized",
    "communities": ["technology", "smallbusiness"],
    "platforms": ["reddit"],
    "window": {"preset": "90d"},
    "timeBasis": "published_at_or_first_seen",
    "filters": {"kinds": ["post", "comment"], "languages": ["en"]}
  },
  "modules": [
    {"id": "sentiment", "parameters": {"bucket": "1d", "stanceTargets": ["brand-a"]}}
  ],
  "sampling": {"mode": "stratified", "sampleLimit": 5000, "seed": "study-1"},
  "coverage": "sampled"
}
```

组合研究可以将 modules 替换为 topics、sentiment、pain_points 和 comparison。用户可复用上次 inputSnapshotId。服务端按 moduleKey 读取已完成模块。

### 11.5 指标字典

| 字段 | 定义与单位 |
|---|---|
| storedPosts / storedComments / storedArticles | 同 Scope、同窗、available、canonical 去重条数 |
| nativeComments / nativeScore / nativeLikes | 分平台原生累计值；附 observedAt 与 metricSampleSize |
| heatScore | 排序分；返回公式版本与构成 |
| totalScopedCount / selectedCount | 范围总存量 / 实际入样条数 |
| fitPopulation / assignedPopulation | 模型拟合条数 / 实际分配条数 |
| termDocumentCount / eligibleDocumentCount | 词项命中文档数 / 同方法有效文档数 |
| termMentionRatio | 文档提及率，0..1 |
| deltaRatio | `(current-previous)/abs(previous)`；展示百分比时乘 100 |
| sharePct / deltaPctPoints | 百分数 / 百分点差 |
| comparisonBasis | stored_cohort / observation_delta / unavailable |
| collectionState | collecting / paused / blocked / historical / restricted |

42,041→47,537 的增长显示为 +13.1%。前窗零值标记 new。缺失前窗标记 unavailable。帖子平台累计评论与已收录评论分别计量。

所有模块返回真实数据组成、语言覆盖、缺测、字节截断和方法。removed/deleted 与 available 分开统计。未知作者和未知语言单列。原生互动附有效记录数。帖子与其已收录评论按关联关系计算覆盖。

图表下钻复用原 Scope 与输入身份。按发表时间的存量趋势与按采集时间的新增趋势分别命名。

### 11.6 兼容与清理

新 analytics 入口使用原生模块 DTO。旧 project/monitor/adhoc 路由保留三类 taskType 与旧结果投影。旧列表只返回旧协议支持的任务。

旧同步 discovery/mention-matrix 保留 200 结果与现有错误响应。Phase 3 将冷计算提交给同一 Worker，并在既有 HTTP 期限内等待。超时使用原错误语义。显式异步协议由新入口提供。

旧 Web 在 Phase 7 迁移后，删除同步等待适配器与对应旧 DTO。纯算法始终共用一套。

保留并扩展 analysis_result/evidence。旧 kind 在 TTL 和消费者结束后清理。零运行消费者 research_cache 可用新迁移删除。

公开字段政策在 open_topic 目录迁移前接续。Stories 与 feed/hot 按真实消费者逐项清理。详情、评论与基线共用授权。

## 12. 分阶段实施与量化门禁

**依赖顺序：现有任务可靠性→Scope/特征/配额→七模块→预计算→阅读与翻译→后端发布→用户前端。**

S01–S06 已交付迁移 090–093。S01–S03 提交为 b798ff5，后续网络修复为 e08571b。每个工作包交付实现与对应验证；后续迁移从 094 顺延。

### 12.1 工作包依赖

```text
S01 锁与 SQL → S02 运行隔离 → S03 Scope → S04 特征/口径/采样 → S06 七模块 → S07 预计算
                                  └→ S05 原子配额
S03 → S08 Feed             S02 + 固定片段契约 → S09 持久翻译
S05 + S07 + S08 + S09 → S10 生产修复与验收 → S11 分析一致性与消费者交付
```

S05、S08、S09 可在依赖完成后独立交付。共享文件按工作包顺序归并。

S01 可先按现有发布门禁上线。后续工作包按兼容 schema 分批部署。S10 汇总验收完整后端。

S09 以自托管 MTran 放行。其他已验收工作包继续推进。

### 12.2 每包开工与完工契约

开工前固定四项：当前调用者、输入输出、缺失的迁移、代表性验收。只为真实缺口加列、表或接口。

每包交付代码、必要迁移、消费者适配、旧代码清理和验证记录。完成后立即转下一包。

新增差异先定位依赖：本包缺陷在本包修复；新需求入后续任务；运营配置按独立清单处理。

### Phase 0：方向收敛（本轮）

- 产出：算法主线、已知返工表、工作包依赖和一致的活跃文档。
- 迁移：无。
- 验收：七模块、自定义范围、90 天与 5k/10k/null 完整保留。
- 回退：按文件恢复文档；保持原代码与部署。

### Phase 1：S01/S02 现有任务与运行隔离（已实现）

**S01：先修原链路。**

- 文件：research/tasks、sample-snapshot、read-gate；storage/db。
- 迁移：复用已有 stage/retry/lease；只补 failure_code。
- 输出：锁外重验、短发布、分阶段期限与明确终态。
- 验收：两连接复现后发布成功；旧 token 发布被拒；一次 8s SQL 缺陷回归。
- 上界：最终锁内≤1s；重 SQL 单条≤20s。
- 回退：兼容应用读取已有列；保留租约与费用回执。

**S02：再交完整运行切片。**

- 文件：apps/api/src/{server,app}；新apps/worker/src/main；platform/cpu-executor/cpu-worker；package、tsconfig.build、dependency-cruiser、build-api、smoke、Compose。
- 开源适配：用Piscina承接Node线程生命周期，保留CpuExecutor外观。迁移lane、错误码和受理上界后，删除旧spawn/pump分支。
- 输出：Worker 运行采集/研究/monitor/清理；API 保留旧同步 CPU 和翻译，直到 S06/S09 接替。
- 验收：编译产物包含两个入口；一次 Worker 重启恢复本地任务；关停后仅一套付费派发权。
- 资源：MTran 保持运行，Worker 硬预算 768MiB。
- 命令：check、对应 PG16、build、smoke:compiled。
- 回退：先交出租约，再恢复兼容进程。记录单执行权。

### Phase 2：S03/S04/S05 统一数据契约（已实现）

**S03：Scope 与基础 SQL。**

- 文件：contracts 的 Scope；research/scope；content/search 与公共选择器；intelligence queries/analytics。
- 迁移：仅补 EXPLAIN 证实缺失的索引。
- 输出：同维并集/跨维交集、完整日期、稳定 scopeKey、绝对 resolvedWindow。
- 验收：同 Scope 计数一致；同 discovery 私有批次隔离；长尾社区先 WHERE 再 TopN。
- 回退：保留旧 DTO 投影；复用同一查询实现。

**S04：算法输入、口径与样本。**

- 文件：shared/text；content/text-features 与公开 index；research/algorithms/sample-snapshot；intelligence/metrics/rollups；contracts。
- 迁移：content_text_feature；已有桶补 DF/eligible/methodVersion。
- 输出：统一分词、真实日桶词项、代表性抽样、指标字典和12/1500一致上界。
- 开源适配：首选scikit-learn求解器；同包交Worker依赖、矩阵协议、取消和compiled smoke。英文VADER只在保持同步评分契约的适配通过后切换。
- 验收：相邻日期返回不同词项；42,041→47,537 为 +13.1%；默认样本覆盖非空日期与社区；12/1500 回执与实际执行一致。
- 旧接口：保留原字段含义，新增明确单位和新投影。Web 格式修复在 S11。
- 回退：保留原文与版本化特征；暂停新方法预计算。

**S05：原子配额。**

- 文件：collection policy/plans/config/managed；intelligence sql/hydration；collection/intelligence contracts。
- 迁移：policy、monitor null 预算与预算函数；导出逐项变更清单。
- 验收：Free 4999+1 后再+1受限；Pro 同理；跨 provider/手动/定时同时受理保持总账正确。
- Owner：隔离预留跨旧 20k/500k 后仍按 null 受理；费用与有界计划生效。
- 共享来源：一个 job 只扣一个主体；其他 monitor 复用。
- 回退：恢复可兼容策略；保留 usage、Run、hold 与未决收费。

### Phase 3：S06 七模块与结果复用（已实现）

- 文件：research tasks/routes/algorithms/findings/mention-matrix/materialize-evidence；shared/text；contracts。
- 迁移：task_type=analysis、partial 状态、必要结果引用；扩展现有 analysis_result 的 kind/adhoc/slot；任务项继续复用。
- 同批消费者：认领、retry、cancel、TTL prune、列表、证据和研究译文。
- 输出：七模块独立/组合、模块缓存、固定输入重试、原文证据。
- 已收口：痛点按意图内词项相似度聚类，去重后应用 minClusterSize；MMR 选择代表句；期望/约束/替代方案返回明确原句引用。对象立场使用目标所在分句，同一内容的冲突返回 mixed。两个模块的方法版本已更新。
- 验收：七次单模块和一次组合；失败模块单独重试；成功模块命中缓存；原文 hash/span 全匹配。
- 边界：coverage=all 沿用 10k/16MiB。超限明确报错。
- 切换：旧同步 API 等待同一 Worker 并保留响应；随后删除 API 重计算线程。
- 回退：停止新 analysis 认领，保留旧任务适配与已发布结果；使用兼容 Worker。

### Phase 4：S07 预计算与社区

- 前置：S04/S06 已交付。预计算直接消费已验收算法。
- 文件：intelligence rollups/refresh-worker/queries/analytics/provisioning；content 变更回调；Worker 装配。
- 迁移：dirty/snapshot、桶范围与时间依据；使用现有 source revision。
- 输入：public/owner 范围；后台入口按领域授权执行。
- 回填：30 社区→活跃 monitor→全部社区；批次500–1000，可暂停恢复。
- 验收：全部目录及7/30/90常规图表直读；30社区主题/情绪/痛点完成；29 collecting + 1 blocked准确。
- 原文变更与迟到只刷新受影响桶。union、作者与p90用参考SQL对账。
- 性能：预计算 p95≤2s，首屏≤512KiB。
- 回退：停回填，读上个仍获准版本；撤权结果立即失效。

### Phase 5：S08 阅读 / S09 翻译

**S08：Feed 与热门。**

- 文件：feed sql/queries/ranking/routes/prewarm；connectors/web；feed/source contracts。
- 迁移：reader_policy 与必要公开字段政策。
- 输出：两频道、RSS归类、授权召回、分层候选、稳定轮次和新批次。
- 消费者：迁移或退役Feed Insights的旧NMF调用后，删除共享旧求解器。正文完整性按真实来源字段记录。
- 验收：频道和授权隔离；充分候选下同轮无重复、换批有新ID；稀疏热门返回实际窗口。
- 兼容：保留当前参数和默认响应；新消费者显式选择频道。
- 回退：恢复旧默认投影，保留新参数与数据事实。

**S09：持久翻译与 MTran。**

- 文件：content translations/translation-runtime；platform/text-translator/translation-queue；研究译文；Feed预热；contracts；Compose。
- 迁移：translation task/work。成品沿用 fragment。
- 输出：提交后202、持久进度、partial、真实provider/时间、重启恢复与 MTran 并发控制。
- 验收：一次重启与一次撤权；GET零外部调用；12–20真实授权文本覆盖已复现错译/长句。
- 默认部署：保留 MTran，MTRAN_MAX_CONCURRENCY 默认 8，可设 1..8；预热最多 1。验收真实翻译、并发与整机资源。
- 回退：停新翻译派发，保留原文、缓存与任务记录；使用兼容配置。

### Phase 6：S10 修复生产阻塞并验收

**状态：阻塞。** 基线为 33f71d1 / 097。生产事实见[状态页](../status.md)第 6 节；下面是待开发工作包。先修复会返回错误结果、持续空白或失去任务所有权的路径，再测吞吐。沿用 PG16、持久任务和单个 Worker 部署。

| 优先级 / 包 | 定位与机制 | 改动及交付判据 |
|---|---|---|
| P0 / A 范围失效 | `094_precomputed_scopes.sql:90–100` 对 batch/item 语句推进单例 ACL；`intelligence/precomputed.ts:49–55,94–99,174–181` 拒读旧快照并为每个主体重铺 180 日桶和 57 个 6h 桶。生产 Explore 38 次读取中 29 次未就绪。 | 新迁移区分权限收缩、原文更正、普通新增；按变更前后来源、批次、社区、主体标记范围与时间桶，在内容事务内合并同键变更。范围外快照保持 fresh；范围内新增可返回带 asOf 的 stale；撤权或无法确认可见集时立即拒读。统计证据目前重查实时 SQL：旧版无法精确还原时显式返回版本已变，禁止把新证据挂到旧计数。 |
| P0 / B monitor 主体 | `intelligence/precomputed.ts:38,174–193` 用 owner 生产、caller 查找；统计证据检查 audience；`research/precomputed.ts:79–96` 的模块证据另查 result owner。管理视图 9/9 未就绪。 | 先鉴权，再确定可见数据主体。概览、统计证据、模块证据使用同一规则；共享 owner 快照的前提是调用者获准读取该视图中的内容。生成时重取有效 monitor 绑定：轻统计当前使用种子里的 sourceIds 和仅含 visibility 的 resolver；绑定缩减后，即使十分钟种子刷新尚未执行，也须按当前范围发布。以管理员跨所有者读取到原文为正例，以撤权和受限来源为隔离门禁。 |
| P1 / C 刷新吞吐 | `intelligence/precomputed.ts:27–45,100–139,143–170` 枚举活跃用户×社区，每秒至多处理一个范围；每次扫描 7/30/90 天。300 个重点社区已占满五分钟理论上限，尚有 baseline、monitor、深分析和 15,820 个长尾主体。轻刷新持续到期时，深分析轮次仍会让位。 | 依赖 A/B。首次发布、增量和深分析各保留处理机会；有积压时完成即取下一项，空队列才休眠。增量更新可相加的计数；独立作者、p90 和窗口边缘用范围 SQL 精确核算。种子只更新变化的范围。按类别记录到达数、完成数、最老等待、过期数；持续轻负载下验证深分析取得进展。若实测服务率仍小于到达率，先消除重复主体/扫描，再决定并发。 |
| P0 / D 租约 | `research/lease.ts:5–19` 将成功延长与跳过行锁合为 valid；`research/analytics-runs.ts:54–63,100–104,150–158` 在持任务锁时写入整批输入，异常终态只检查 token/status。第二轮 5k 主题任务在 input 连续采样到同一截止时间，最小余量 0.657s。 | 可与 A/B 分开实施。返回 renewed / lock_skipped / lost 及当前期限；记录 timer 漂移、control pool 等待、SQL 时长、两次实际续租间隔。把输入序列化移出锁区；若批量写是瓶颈，按 attempt 准备输入后用短事务校验租约并切换可见清单。成功、异常、取消交接均检查相应所有权；旧 attempt 不得覆盖已发布模块。PG16 覆盖锁释放后的真实延长、过期未接管时拒写，再定向跑一个 5k。 |
| P0 / E 精确结果缓存 | `research/analytics-input.ts:77–84,123–136` 的 comparison 精确 SQL 读取原生指标；输入指纹含文本和计数、缺少这些指标。`research/analytics-runs.ts:73–79,131–146` 以该指纹查缓存并复用整个响应。固定绝对窗口内只更新 score，文档和计数可完全相同。此项来自源码审查。 | 缓存键包含该模块实际消费的冻结输入、参数及算法版本；精确 SQL 模块包含精确聚合指纹，依赖互动量的排序/样本结果包含对应指标。读取旧快照保留旧值；新运行与同窗参考 SQL 一致；重复相同输入仍可命中。先在隔离 PG16 用同一文档改分数复现。 |

**执行顺序与停止条件。** A/B → C；D、E 独立。每包先记录原失败，再交付定向 PG16 结果。SQL/权限改动使用临时 PG16，迁移从当前最大编号顺延；保留 001–097。源码发布按 `npm run check`、build 和 compiled smoke 门禁执行。兼容镜像回退时保留已应用迁移、原任务和收费回执。

**生产退出条件（沿用约 21 万存量、唯一部署）：**

1. 固定重点范围清单（baseline30、重点社区、活跃 monitor）及授权主体，逐一记录 7/30/90d 首次就绪时间和覆盖分子/分母；重点常规快照全部可读，重点深分析完成。范围外一次写入造成的失效数为 0；范围内一次新增最终恢复 fresh。分别统计 fresh/stale/not_ready；就绪 overview p95≤2s、首屏≤512KiB。
2. A–E 定向通过后，最终候选镜像按原 2/4/8 行为流各 60s 跑一次。Feed/内容 p95≤3s、混合 p95≤8s、零 5xx；报告排队、输入、CPU、发布与端到端时间、RSS/连接峰值。续租从预定触发到实际延长分别记录成功耗时与跳锁次数，心跳 p95≤1s，运行中无非预期过期。归档镜像、迁移、请求分布和截止时间序列。
3. 保留 5k 七模块、矩阵证据、Kaix、Red Crawler 同 Run 续读、RSS 的既有证据；改到对应路径再定向复测。翻译核对 8 并发资源、partial、重启与真实撤权；分别报告新翻译和缓存复用。Feed 核对原授权轮次与 raw 到期。X 503/unknown 单列待对账，核对 hold、Run 和派发次数；新增付费采集逐次授权。注册邮件按运行手册单列配置与收码验收。

### Phase 7：S11 分析一致性、性能与消费者交付

**入口：S10 关闭生产阻塞；出口：同一授权数据在即时查询、后台运行、预计算和证据导出中有可核对的含义。** 后端先交付契约，页面与交互仍由用户决定。以下为源码审查得到的待实现项，行号以 33f71d1 为基线，源码路径相对 `src/modules/`。

| 包 | 已定位的问题 | 实施与最小验收 |
|---|---|---|
| F 精确口径 | `research/analytics-query.ts:12,30–36` 按 handle 聚合 author；`research/analytics-input.ts:43,64–75` 按平台+handle 聚合并将缺失映射为 unknown。即时和异步对同名作者返回不同分组。预计算时间线只返回非空桶，异步趋势补零。 | 给 author 身份、缺失、UTC 边缘桶、分母、原生指标单位定义唯一口径；相同范围与绝对时刻，以 PG 参考聚合核对即时/异步/预计算各自支持的字段。样例包含跨平台同名作者、缺作者和空时间桶。实际差异随契约版本发布。 |
| G 七模块与证据 | `research/analytics-engine.ts:104–119` 的 evidence 分支按 kinds/sort 分页，忽略契约中的 ref；intent 分面 SQL 有计数，CPU 对 intent 却生成空节点集合。 | trends/facets 标出总体；topics/sentiment/pain_points 标出拟合、入选、未分类数量；comparison 分开完整组统计与样本共现；evidence 按引用限定结果或显式拒绝未支持参数。固定一份冻结输入，核对七模块的分母、节点、原文 hash/span 及导出；意图多标签允许一文进入多个桶，零样本证据需标明覆盖。 |
| H 有界计算与读取 | `research/analytics-engine.ts:38–58,101` 情绪循环反复 some/find，对比重叠逐组嵌套扫描；两百万操作预算约束的是文档×组×属性，遗漏组间重叠成本。`research/analytics-runs.ts:197–209` 读模块结果也重载并重验整批文档。 | 先用已有 5k 输入记录模块 CPU 与读单模块的 SQL 行数/字节；按 ID 建索引、按组做集合交集，保持数值与证据顺序。先消除重复查询/投影，再优化结果页；任何轻量校验须保留撤权与原文变更栅栏。对同一输入交付优化前后结果差异为零及时间/字节对照。 |
| I 异步与消费 | 研究、采集、翻译共享单机资源，具有不同重放语义。Feed 签名轮次、按模块 partial、翻译片段状态已有消费者。 | 以“选 Scope → 提交返回运行 ID → 轮询 → 部分失败只重试失败模块 → 证据 → 导出”为主链。核对冻结输入与成功 resultId 保持；无权限读不到旧证据；GET 不触发采集或翻译。翻译的派发、成功和异常写入补查有效期限（`content/translation-runtime.ts:113–136`），过期由恢复流程保留 unknown。费用与配额继续使用原子预扣。 |

F/G 共用同一份参考输入；H 在语义固定后做；I 在版本化契约稳定后移交独立 Web 工作树。保留 F02 范围/年份、F07 百分比只格式化一次、热门频道、原位译文与运行状态五项消费验收。旧路由在消费者迁移且既有结果 TTL 届满后退役。本阶段沿用单套部署和现有模块表所有权。

### 验证比例与停止条件

每包只补代表性行为、一个真实边界和已复现缺陷。外部HTTP可mock。内部算法和数据库使用真实执行。

定向验证通过后交付。常规check、对应PG16和生命周期smoke按仓库门禁执行。最终候选的完整混合负载按 S10 退出条件执行一次。

## 13. 文档审计、去留与事实维护

### 13.1 原 17 份文档

| 文档 | 当前处置 |
|---|---|
| PRODUCT.md | 本轮全面重写；七模块与完整自定义能力 |
| README.md | 同步专业底座定位与后端优先路线 |
| AGENTS.md | 保留鉴权、费用、迁移和验证铁律；沿用 V3 阅读入口 |
| docs/README.md | 统一事实、当前契约、目标设计和归档入口 |
| docs/status.md | 保留前轮生产快照；明确本轮纠偏与待实施模块 |
| docs/architecture.md | 重写 Scope/SQL/预计算/模块/异步数据链 |
| docs/contracts.md | 保留当前接口语义；更新可组合目标契约 |
| docs/development.md | 保留隔离验证与 090 起号规则 |
| docs/invariants.md | 保留核心不变量 |
| docs/archive/README.md | 修正归档理由；完整继承情绪、主题、痛点、对比能力 |
| plans/v2-reconstruction.md | 已移 archive/r6-r7；V3 接管总路线 |
| plans/production-readiness.md | 保留活跃运维职责；同步 MTran 与费用要求 |
| plans/deep-analysis-r6.md | 已归档；证据、NMF、情绪、需求与矩阵全部继承 |
| plans/web-productization-r7.md | 已归档；前端由用户在后端验收后重定 |
| plans/email-registration-r-reg.md | 已归档；注册事务与运营门禁继承至契约/手册 |
| plans/translation-r-trans.md | 已归档；片段缓存与权限保留，持久任务替换内存队列 |
| plans/r-bug.md | 已归档；实际交付入状态，未修缺陷入本方案 |

六计划的实际路径为 `docs/archive/r6-r7/`。早期 11 份归档只承担追溯。上一轮链接修复继续保留。

### 13.2 Web 文档差异

- `/opt/datamonitor-rebuild-web/apps/web/DESIGN.md` 记录旧模式和页面方案。
- `/opt/datamonitor-rebuild-web/apps/web/MAP.md` 记录 open-topics、同步分析和旧翻译调用。
- Phase 7 按新契约更新数据访问与执行状态。
- 原有主题、情绪、痛点与对比交互可继续独立存在。
- 用户决定名称、导航和页面组合。本轮保持 Web 工作树只读。

### 13.3 两轮审查闭环

| 审查项 | 本方案承接 |
|---|---|
| pi-1 A/B：频道与 RSS 噪音 | 第 10.1 节；Phase 5 |
| pi-1 C/D：分层召回、真刷新与热门 | 第 10.1 节；Phase 5 |
| pi-1 E：翻译质量、片段与持久任务 | 第 10.4 节；Phase 5 |
| pi-1 F：全局异步隔离 | 第 8 节；Phase 1/6 |
| pi-3 F01/F10/F11：锁、SQL 与资源 | 第 6/8 节；Phase 1 |
| pi-3 F02/F12：范围、版本与缓存 | 第 4/5/11 节；Phase 2/3 |
| pi-3 F03：主动探索与分析选择 | 第 1/6/7 节；Phase 3/4 |
| pi-3 F04/F05/F13：社区目录、绑定与下推 | 第 6/10.2 节；Phase 2/4 |
| pi-3 F06/F09：真实词桶与统一提词 | 第 6.3/10.3 节；Phase 2/4 |
| pi-3 F07/F08：百分比与数据口径 | 第 11.5 节；Phase 2 |

### 13.4 证据与验证记录

- 纠偏指令：`/tmp/master_correction_ste100_pi3.md`。
- pi-1 审查：`/tmp/review_report_pi1_feed_async_trans.md`，774 行。
- pi-3 审查：`/tmp/review_report_pi3_explore_topics_monitor.md`，505 行。
- 两段历史会话：`2026-12-06T09-38-31-718Z_01a24ab8-24a2-75ca-afc9-e16d1f9aadf2.jsonl` 与 `2026-12-06T09-38-31-796Z_01a24ab8-24f1-7365-ace6-8dfbc3d659ef.jsonl`。
- 会话目录：`/root/.local/share/pi/agent/sessions/--opt-datamonitor-rebuild--/`。
- 前轮已完成生产只读核查、产物核对和 147 项单测。
- 上轮纠偏执行 npm run check，147 项单测通过。
- 上轮 check 日志：`/tmp/master_correction_check.log`。文档链接与差异检查见交付记录。
- 本计划完整副本：`/tmp/master_plan_synthesis.md`。

本轮重新对照源码与两份审查，补充已知返工来源和S01–S11依赖。本轮验证结果记录在状态页。

S07–S09 已完成源码、隔离验证与生产部署。S10 已执行生产存量拟真负载、真实 MTran 和限额付费采集。当前验收阻塞，先修复状态页列出的生产缺陷。后端通过生产验收后，用户主导前端改版。
