# 当前状态

**源码基线：main@e3b6f5f。生产快照：2026-12-06 11:48–11:53 UTC。** V3保留七模块。本轮收敛到现有统计算法，并按源码依赖重排任务。

生产数字沿用下列快照。产品研究沿用上一轮记录。本轮补核源码、构建、消费者和专用NMT接口。实施按 [专业后端 V3](plans/backend-consolidation-v3.md) 执行。

## S01–S03 源码交付（待用户人工验收）

- 本轮在当前 main@62964f7 工作区实现，保留开工前文档改动。提交由用户完成。
- S01：研究输入在锁外重验；发布事务保留租约栅栏和原子写入。新增 failure_code。后台重 SQL 20 秒，发布 SQL 1 秒、锁等待 250ms。状态读按版本复用范围授权检查，结果与证据读继续重验原文。
- S02：API 与 Worker 双编译入口。Worker 运行采集、研究、monitor 和清理；API 保留同步分析、翻译与预热。Piscina 两个独立 lane 保留受理上界、取消、超时和错误码。
- Compose：API 384MiB、Worker 768MiB；data pool=2、control pool=1。API 的 Apify relay 地址为只读 .4，Worker 的派发地址为 .3。
- S03：Scope 契约、稳定 scopeKey、UTC 绝对窗口、Boolean AST、授权基础选择器和社区 WHERE 下推。POST /v1/analytics/query 提供浏览器即时 count 与基础分面。新异步模块按 S06 接入；派生特征过滤返回 feature_pending，按 S04 接入。
- 新迁移为 090_research_failure_code.sql。生产仍保留原镜像与 89 条已应用迁移。此次仅修改源码与部署配置。
- 已完成隔离 PG16 定向验证、150 项单测和双入口 compiled smoke。最终命令结果在本轮交付消息记录。

## 1. 仓库与部署

| 对象 | 当前记录 |
|---|---|
| 后端 | `/opt/datamonitor-rebuild`，main@e3b6f5f |
| 后端工作区 | 本轮开始已有上一轮文档 diff；本轮继续保留未提交文档改动 |
| Web | `/opt/datamonitor-rebuild-web`，feat/r7-web@b9e8e7c；工作区干净 |
| 历史提交 | 两分支已在历史会话末提交并推送 |
| 唯一部署 | siftline-production |
| API 镜像 | siftline-production:rbug-live2 |
| PG | postgres:16-alpine |
| 代理 | siftline-production-proxy:36d3d5b |
| Web | 已切流；同源 `/api/v1` |
| 迁移 | 共 89 条；最新 089_translation_fragments.sql；下一号 090 |

前轮已比对五份后端 dist 文件。生产 Feed SQL、预热、研究 tasks/routes/evidence-export 的哈希与本地一致。

生产与本地 Web 主包均为 index-CR0aTIpx.js。SHA-256 为 `247a7cefb834ba2e8c8545210a45c921605ffb9a5e8bf2c4e6bba751526b3c12`。

前轮容器内 healthz/readyz 为 200。匿名 research/tasks 为 401。open/topics 为 200 空目录。

## 2. 生产只读快照

| 项目 | 实测 |
|---|---|
| 内容总数，11:48:54 | 212,526 |
| Reddit | 帖子 23,183；评论 173,330 |
| X | 帖子 9,846 |
| Web | 文章 6,167 |
| 来源总数 | 278：active 206、archived 66、paused 6 |
| 活跃 Reddit 来源 | discussion 19、monitor_only 103 |
| 活跃 X 来源 | discussion 14、monitor_only 28 |
| 活跃 Web 来源 | discussion 25、release 17；42 个 quality_grade 为空 |
| Machine Key | 显式绑定 193 来源；新来源继续显式授权 |
| 存量社区 | 1,601 |
| 直接 community target | 80，其中 62 与已有存量相交 |
| 核心 monitor | 4e05b061-31f3-4195-a406-89430b76ddfc，29 个启用社区 |
| 第 30 社区 | askhistorians：active、schedule=false、automatic_collection_blocked=true |
| monitor | 4 个 enabled；日预算 20k/20k/20k/500 |
| 研究任务 | 成功 12，失败 6，取消 2；task_item 29,757 |
| 成功任务类型 | discovery 11、sentiment 1 |
| 空表 | research_cache、open_topic、open_topic_source、当时 analysis_result 均 0 |
| 短期结果消费者 | analysis_result 仍有运行路径；TTL 1 小时 |
| 核心 Rollup | 日桶 31、6h 桶 58 |
| 日桶缺陷 | 仅一份相同词项数组；起点 2026-11-06 |
| 6h 缺陷 | 词项全空；起点 2026-11-22 |
| 可用 90 天存量 | 133,130；按 COALESCE(created_at_source,first_seen_at) |
| 采集终态，11:49 | succeeded 9,547、failed 279、cancelled 3 |
| provider phase | unknown 39、reading 6 |
| 翻译缓存 | 541 条，均为 mtranserver/fragment |
| DB 体积 | 约 1,001MB；content 446MB、搜索投影 225MB |
| 其他表体积 | observation 132MB、discovery 49MB、Rollup 408kB |

UTC 2026-11-06 00:00 起的同窗有 available 帖子 1,139、评论 9,580。帖子平台累计评论为 621,759。另有 removed 评论 291、removed 帖子 1、deleted 帖子 1。

两份报告的早先合计为 212,523。其 Web 文章为 6,164。brief 的 212,619 比该分项合计高 96。后续正常采集增加 3 篇 Web 文章。

早先滚动 30 天的 1,133 帖、9,536 评论和 619,333 平台评论使用另一组绝对边界。89,578 为全年可用帖子与评论。任务时间跨 2025–2026 年。

## 3. 当前配额与资源

| 项目 | 当前值 |
|---|---|
| Free | 日资源 5,000；日请求 20；单批 2,000；采集回看 30 天 |
| Pro | 日资源 10,000；日请求 100；单批 5,000；采集回看 180 天 |
| monitor | 默认 1,000；schema 上限 20,000 |
| 全站社媒 | 现场日帽 500,000；代码缺省 20,000 |
| provider | Kaix、Red Crawler、TwitterAPIs 日资源帽为 100,000,000 |
| Owner/Admin | 当前仅跳过部分个人限制；monitor/global/provider 检查继续生效 |
| 宿主 | 4 vCPU、约 3.8GiB RAM；采样可用约 1.9GiB；磁盘余约 37GB |
| 应用 / PG | 约 175MiB / 692MiB |
| MTran / 代理 | 约 256MiB / 23MiB |
| PG 参数 | shared_buffers 512MB；work_mem 16MB；effective_cache_size 1536MB；random_page_cost 1.1；jit=off |
| 连接 | API pool 8；后台 pool 4；另有 3 个 LISTEN |
| CPU | 2 条常驻线程；lane 可借槽 |
| 默认 SQL 期限 | 10 秒 |

## 4. 当前能力与 V3 目标

| 状态 | 内容 |
|---|---|
| 已运行 | 内容/发现/观测、持久采集、费用状态机、收藏、raw 到期、三主体研究任务与证据 |
| 已有独立分析 | sentiment、topic_modeling、discovery；同步 mention-matrix |
| 已进生产产物 | R6.2 流式 Markdown/JSON 证据导出；引入提交 5166bf2 |
| 已运行翻译 | 片段缓存与内存队列；局部成功投影仍有缺陷 |
| 已提交阅读修复 | R Bug 系列；RB-01 用户已验收；深审遗留缺陷列入 V3 |
| 待修 SQL/异步 | 发布锁阻塞心跳、重复全域重验、单进程资源争用 |
| 待修准确性 | 范围错配、百分比单位、热词复制、TopN 后社区过滤、指标分母和采样偏斜 |
| V3 待建设 | 统一 Scope、90 天预计算、七类可组合模块、模块缓存、API/Worker 分离 |
| V3 待统一 | 5k/10k/Owner null、Feed 授权召回、持久翻译 |
| 注册 | 邮件与公开注册开关均 false；Resend Key、Turnstile Secret 待配置 |
| 付费阻塞 | AskHistorians 保持未决；旧 X 任务 4bcc44a9-3afd-4881-8986-4212ba2ee995 保持 unknown |
| 供给验收 | X 10,000 条规模验收仍待授权与对账 |

V3 保留 trends、facets、topics、sentiment、pain_points、comparison、evidence 七模块。用户可单选或组合。用户可自定义 Scope、时间、过滤和支持的模块参数。

报告用于汇总和导出所选结果。前端语言、导航和交互由用户在后端验收后决定。

## 5. 验证记录

### 前轮记录

- 历史会话记录后端 147 项单测、Web 27 项测试和 4 项定向 PG16 通过。
- R Bug 归档保留此前 164 项 PG16、89 迁移 compiled smoke 和混合读取记录。
- 上一轮文档任务执行 check，147 项单测通过。
- 上一轮执行只读 SQL、inspect/stats、产物哈希与健康 GET。
- 一次社区交集查询触发 6 秒 timeout。缩小集合后取得 62 个交集。

### 上轮能力纠偏

- 先联网核对 Brandwatch、Meltwater、Sprout Social、GummySearch 和 SparkToro。
- 读取 BERTopic、scikit-learn、YAKE、RAKE、pgvector 与 PG16 资料。
- 重新核对当前采样、NMF、心跳/发布、Rollup、翻译和 API 代码。
- 上轮 npm run check 通过文档/迁移策略、ESLint、依赖/表归属、TypeScript、OpenAPI 和 147 项单测。
- 完整日志位于 `/tmp/master_correction_check.log`。
- 上轮操作范围为文档、仓库读取与外部研究。

### 本轮算法收敛与任务重排

- 对照两份审查，核实任务锁、采样、版本、结果表、模块依赖和Web消费者。
- 确认Worker编译/架构门禁缺口，以及12/1500契约与10/1200算法上界差异。
- 移除LLM、Embedding、向量库、多算法路由与百万文本全量主题分配。
- 模块复用现有结果表。预计算改为消费已验收算法。来源版本与事务脏桶承接增量。
- 翻译改为专用Google NMT。MTran错译、持久任务和partial仍属待实施修复。
- 工作包固定为S01–S11，分别列出依赖、迁移、消费者、验证与回退。
- 本轮npm run check通过。文档/迁移策略、ESLint、依赖/表归属、TypeScript、OpenAPI与147项单测通过。
- 日志：`/tmp/master_simplification_check.log`。

### 本轮全链路开源选型

- 核对现有依赖、数值求解器、情绪、RSS、正文完整性、CPU池与消费者。
- 主推scikit-learn替换NMF核心。VADER与Readability按具体适配边界接入。
- 保留现有PG、采集、权限、配额、任务和证据。取消整套框架迁移。
- 文档记录Worker镜像、Python依赖、BLAS线程、UTF-16坐标及Feed消费者。
- 首次venv遇到ensurepip缺失。改用已有uv后完成临时Python实测。
- 5k×1500合成稀疏矩阵探针计算段约0.17s，峰值RSS约127MiB。真实语料门禁在S04执行。
- Piscina通过Node24命名导出、运行中取消、取消后执行与优雅关闭。自定义错误码由薄适配器保留。
- 本轮npm run check通过，147项单测全绿。日志：`/tmp/master_oss_selection_check.log`。
- 业务代码和生产环境保持原样。

历史证据见 [归档](archive/README.md)。发布与费用门禁见 [生产运行手册](plans/production-readiness.md)。
