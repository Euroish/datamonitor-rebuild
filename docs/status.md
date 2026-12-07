# 当前状态

**S01–S09 已提交并部署。生产代码为 main@c2ad818，API/Worker 镜像为 siftline-production:s01-s09-c2ad818。S10 生产拟真测试留给用户的新对话执行。** 唯一实施计划为 [专业后端 V3](plans/backend-consolidation-v3.md)。

2026-12-07 09:09 UTC 发布完成：API/Worker 均为 healthy，主库已应用 96 条迁移，最新 096_translation_tasks.sql。MTran 自托管并发为 8；Worker 的 SOURCE_NETWORK_ENABLED=false，继续关闭真实采集派发。后台预计算回填已启动。内容与来源数量沿用下表标注的历史快照。

## 1. 源码交付

| 阶段 | 当前实现 |
|---|---|
| S01 | 研究输入锁外重验；短事务发布；租约栅栏；failure_code；后台 SQL 20s、发布 1s、锁等待 250ms |
| S02 | API/Worker 双入口；采集、研究、monitor、清理迁入 Worker；Piscina fast/long 两个独立计算通道；启动失败清理与优雅关停 |
| S03 | 统一 Scope、稳定 scopeKey、UTC 绝对窗口、Boolean AST、授权基础选择器；社区 WHERE 下推；即时 count 与分面 |
| S04 | 版本化文本特征、派生筛选、UTC 日/社区分层抽样、桶内独立 DF 词项；scikit-learn 1.7.2 稀疏 NMF；主题 12/词表 1500 上界 |
| S05 | Free/Pro 日资源 5k/10k、单批 5k/10k、回看 90/180 天；Owner 日资源 null；跨 provider 原子总账；共享任务一个计费主体；新 monitor 预算 null |
| S06 | 七模块独立/组合运行；固定输入、逐模块发布、partial、选择重试、缓存、原文证据与流式导出；旧同步 CPU 经 cpu_job 接入同一 Worker |
| S07 | 持久脏桶、180 天日桶/14 天 6h 桶；7/30/90 天精确快照；全部授权社区目录、baseline30/monitor 预计算、只绑定存量与证据下钻 |
| S08 | 授权 monitor_only 召回、显式窗口、持久轮次与签名游标、窄 ID 水合、readerPolicy、稀疏 Hot 实际窗口、RSS 完整度与共享算法收口 |
| S09 | MTran 自托管翻译，默认并发 8；持久受理与 Worker、租约/unknown、逐片段 partial、字符预算；Google 适配与密钥配置已移除 |

痛点模块按需求意图内的词项相似度聚类。它执行原句去重、簇大小过滤与 MMR 代表句选择。期望、约束和替代方案取明确原句并保留 hash/span；缺失字段返回 null。groupByCommunity 开启时分别在各平台社区内聚类。

对象立场只评分包含目标名称的分句。同一内容中目标分句同时出现正负判断时返回 mixed。句内其他对象的情绪分别归属。

旧 sentiment/topic_modeling/discovery 与同步响应继续保留。当前英文情绪继续使用既有词典；VADER 保留为候选。

新增迁移为 090_research_failure_code.sql、091_text_features.sql、092_collection_quota.sql、093_analytics_runs.sql。092 在 source_quota_migration_manifest 保存逐项旧值和处置；存量 monitor 主动预算以 legacyOverride 保留。S07–S09 新增 094_precomputed_scopes.sql、095_feed_rounds.sql、096_translation_tasks.sql。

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

生产快照中的旧配额、单进程与 Rollup 缺陷由 S01–S06 源码处理。本轮按用户授权跳过数据库备份，执行迁移和 API/Worker 更新。生产运维步骤见 [运行手册](plans/production-readiness.md)。

## 3. 后续阶段

- S07–S09：c2ad818 已提交并部署，091–096 六条新增迁移已应用，MTran 并发 8 已生效。
- S10：部署后由用户在新对话启动生产存量拟真测试，验收首屏、混合异步负载与真实 MTran。直接使用生产现有数据，跳过虚拟环境、造数和数据库备份。
- S11：用户主导前端产品与交互。

## 4. 验证记录

- S01–S03：隔离 PG16、150 项单测与 API/Worker 编译冒烟通过，代码提交 b798ff5；网络修复提交 e08571b。
- S04–S06：lint、TypeScript、OpenAPI、隔离 PG16 的 Scope、七模块/缓存/证据/配额用例通过；NMF 定向单测 4 项通过；build 与 93 条迁移 compiled smoke 通过。
- 最终编辑复核：七模块链路与 monitor 精确窗口两项隔离 PG16 用例通过。
- 痛点与立场收口：先复现需求仅按类别汇总、句内多对象情绪串扰；新增两项行为测试通过。配置 ANALYTICS_PYTHON 后，npm run check 全部通过，包含 152 项单测。

- S07–S09：npm run check 通过，含 152 项单测、161 条路径/194 个操作的 OpenAPI 鉴权检查。隔离 PG16 的新阶段用例、Feed 范围与 RSS/翻译共 7 项通过。
- S07–S09：npm run build 与 npm run smoke:compiled 通过；编译产物应用 96 条迁移，API/Worker 启动、失败清理、在途任务恢复及优雅关停通过。
- 翻译收尾：unknown 显式重提回归通过，TypeScript 与定向 ESLint 通过。真实 MTran 负载、生产回填和性能验收归 S10 执行。

- 最终 MTran 收口：npm run check 通过，含 153 项单测；八并发/第九项排队、重启/partial/unknown 重提、RSS/翻译三项定向 PG16 用例通过。96 条迁移 compiled smoke 通过。
- 生产部署：2026-12-07 09:09 UTC，API/Worker healthy；容器 /readyz 与 /healthz 为 200；TLS 代理 /healthz 为 200，匿名 /api/v1/quotas/summary 为 401。用户授权本轮跳过数据库备份；本轮部署阶段保持生产大规模测试待执行。

历史设计与运行证据见 [归档](archive/README.md)。
