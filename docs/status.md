# 当前状态

**源码：S01–S06 已实现。实施基线为 main@e08571b，交付提交见 Git 历史。生产发布按 S10 执行。** 唯一实施计划为 [专业后端 V3](plans/backend-consolidation-v3.md)。

生产事实沿用 2026-12-06 11:48–11:53 UTC 的只读快照。本次交付修改源码、部署配置与迁移文件，生产容器和主库保持原运行状态。

## 1. 源码交付

| 阶段 | 当前实现 |
|---|---|
| S01 | 研究输入锁外重验；短事务发布；租约栅栏；failure_code；后台 SQL 20s、发布 1s、锁等待 250ms |
| S02 | API/Worker 双入口；采集、研究、monitor、清理迁入 Worker；Piscina fast/long 两个独立计算通道；启动失败清理与优雅关停 |
| S03 | 统一 Scope、稳定 scopeKey、UTC 绝对窗口、Boolean AST、授权基础选择器；社区 WHERE 下推；即时 count 与分面 |
| S04 | 版本化文本特征、派生筛选、UTC 日/社区分层抽样、桶内独立 DF 词项；scikit-learn 1.7.2 稀疏 NMF；主题 12/词表 1500 上界 |
| S05 | Free/Pro 日资源 5k/10k、单批 5k/10k、回看 90/180 天；Owner 日资源 null；跨 provider 原子总账；共享任务一个计费主体；新 monitor 预算 null |
| S06 | 七模块独立/组合运行；固定输入、逐模块发布、partial、选择重试、缓存、原文证据与流式导出；旧同步 CPU 经 cpu_job 接入同一 Worker |

痛点模块按需求意图内的词项相似度聚类。它执行原句去重、簇大小过滤与 MMR 代表句选择。期望、约束和替代方案取明确原句并保留 hash/span；缺失字段返回 null。groupByCommunity 开启时分别在各平台社区内聚类。

对象立场只评分包含目标名称的分句。同一内容中目标分句同时出现正负判断时返回 mixed。句内其他对象的情绪分别归属。

旧 sentiment/topic_modeling/discovery 与同步响应继续保留。当前英文情绪继续使用既有词典；VADER 保留为候选。

新增迁移为 090_research_failure_code.sql、091_text_features.sql、092_collection_quota.sql、093_analytics_runs.sql。092 在 source_quota_migration_manifest 保存逐项旧值和处置；存量 monitor 主动预算以 legacyOverride 保留。

运行配置为 API 384MiB、Worker 768MiB；Worker data pool=2、control pool=1。API 使用只读 Apify relay，Worker 持有派发出口。Python 依赖与本地配置见 [开发手册](development.md)。

## 2. 生产快照（2026-12-06）

| 对象 | 快照事实 |
|---|---|
| 唯一部署 | siftline-production |
| API / Web | API rbug-live2；Web 已接入同源 /api/v1 代理 |
| 数据库 | PG16，89 条已应用迁移，最新 089_translation_fragments.sql |
| 内容 | 共 212,526；Reddit 帖 23,183、评论 173,330；X 帖 9,846；Web 文章 6,167 |
| 来源 | 总 278、活跃 206；Agent Key 显式授权 193 来源 |
| 社区 | 存量 1,601；核心 monitor 绑定 29 个启用社区 |
| 90 天存量 | 可用内容 133,130 条 |
| 宿主 | 4 vCPU、约 3.8GiB RAM |
| 付费阻塞 | AskHistorians 保持未决；旧 X 任务 4bcc44a9-3afd-4881-8986-4212ba2ee995 保持 unknown |
| 注册 | 邮件与公开注册开关 false；Resend Key、Turnstile Secret 待配置 |

生产快照中的旧配额、单进程与 Rollup 缺陷由 S01–S06 源码处理。发布时按 S10 执行备份、迁移和双入口切换。生产运维步骤见 [运行手册](plans/production-readiness.md)。

## 3. 后续阶段

- S07：持久脏桶、90 天预计算、全部社区与预设范围消费者。
- S08：Feed 召回、窗口、正文完整度与分析消费者收口。
- S09：专用 Google NMT、持久翻译任务、逐片段 partial；完成后退役 MTran。
- S10：后端生产发布与验收。
- S11：用户主导前端产品与交互。

## 4. 验证记录

- S01–S03：隔离 PG16、150 项单测与 API/Worker 编译冒烟通过，代码提交 b798ff5；网络修复提交 e08571b。
- S04–S06：lint、TypeScript、OpenAPI、隔离 PG16 的 Scope、七模块/缓存/证据/配额用例通过；NMF 定向单测 4 项通过；build 与 93 条迁移 compiled smoke 通过。
- 最终编辑复核：七模块链路与 monitor 精确窗口两项隔离 PG16 用例通过。
- 痛点与立场收口：先复现需求仅按类别汇总、句内多对象情绪串扰；新增两项行为测试通过。配置 ANALYTICS_PYTHON 后，npm run check 全部通过，包含 152 项单测。

历史设计与运行证据见 [归档](archive/README.md)。
