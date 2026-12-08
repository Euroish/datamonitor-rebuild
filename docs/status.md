# 当前状态

**2026-12-08 · RS2 免费灰度、RS3 阅读 API 已发布。** API 与单 Worker 使用 `siftline-production:rs23-44bb1ba`，PG16 已应用 101 条迁移。此次只切换后端。RF2 独立发布 Web。

- 12:23 UTC 首批 6 个 RSS、6 个 Bluesky 来源自动入队。12 个任务成功，提交 12 页，新增 52 条；按主阅读用途和 canonical 去重计 48 条（Web 4、Bluesky 44）。自动付费派发 0 次。白名单之外的定时采集与自动评论水合保持关闭。
- Worker 分开扫描与消费。控制连接续租；提交事务重验 token。公共预计算主动刷新 baseline 和 30 个重点社区，另刷新启用的 monitor。新购须有按账户和计价单位配置的单次费用上界及日预算；生产尚未配置付费报价。已购 Run 保留续读。核账管理员可用原 reconcile 入口按 dispatch ID、单位、金额和凭据编号结算。
- 生产浏览器按 30 天窗口在资讯、社媒各读取 160 个不同 ID，串台 0 条。五种透镜均有内容。切透镜复用原游标返回 409。八个公开专题均返回出处。七日跨源故事排除了同出版方跨平台自转及同一原文链接；《Rayman Legends Retold》可分别打开 Eurogamer 原文与 IGN 视频。Readability 0.6 的 Rust Blog 只读试验提取 7,787 字符；常规采集继续保留来源摘要和原链接。
- Reddit `top/day` 原生连接器已部署，预算默认关闭。生产探读 technology/science 返回 404、books 返回 429；记录供给缺口，保留 baseline30 口径。五组 X 最终查询预览为 197、219、189、226、268 个 UTF-8 字节，付费派发 0 次。Bluesky 先运行六个已核验账号；扩至 50–80 个以免费灰度观察结果为准。
- 12 月 9 日、11 日 12:24 UTC 已安排 24h、72h 只读统计。报告使用[灰度统计 SQL](../scripts/reading-canary-report.sql)；观察日从 12 月 8 日 12:23:31 UTC 起算。日增目标、慢请求续租 p95 和社媒覆盖按实际观察单列。

**2026-12-08 · RS1 已发布。** API 与 Worker 使用 `siftline-production:rs1-e1212a0`，迁移 099 已应用。Web 保持 RF1。下列 098 及旧镜像记录为发布历史。

- 来源：29 个主阅读源和 7 个媒体源通过免费 GET 与解析后恢复。changhai.org 排除微博和 Threads 标题后也已恢复。theinitium.com 和附录 A.4 的 26 个来源保持归档。端点及原文样本见[迁移 099](../src/storage/schema/099_reader_editorial_sources.sql)。
- 发现：Cloudflare Changelog 扫描 1,588 条，解析上限 1,000 条；阮一峰 Feed 的 3 条 HTTP 原文链接全部通过。10 次有界免费 Feed 补采全部完成，新增 43 条。生产自动采集及付费配置保持原值。
- 信息流：生产匿名 `channelScope=info&seed=rs1-accept&limit=20` 首屏覆盖 8 个领域，前 10 条来自 10 家出版方，游戏 2 条、媒体 1 条。签名游标续页 20 条，与首屏重复 0 条。轮次版本 `feed-editorial-v1`。

**生产代码为 7f5bf1b，迁移 098。七模块已支持确认补采批次的样本归因，生产实测见第 12 节。上一轮 S10C 候选为 4295e01。5k/10k 七模块分析与并行信息流通过生产复测，原空模块范围已发布三类结果。上一轮大批采集受套餐限制，已派发任务因本地页准备超时而保留 reading 回执，见第 11 节。** 唯一实施计划为 [专业后端 V3](plans/backend-consolidation-v3.md)。

S01–S09 首次发布快照（2026-12-07 09:09 UTC）：API/Worker 均为 healthy，主库已应用 96 条迁移，最新 096_translation_tasks.sql。MTran 自托管并发为 8；Worker 的 SOURCE_NETWORK_ENABLED=false，继续关闭真实采集派发。后台预计算回填已启动。内容与来源数量沿用下表标注的历史快照。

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

生产快照中的旧配额、单进程与 Rollup 缺陷由 S01–S06 源码处理。S01–S09 首次发布按当次授权跳过备份；S10A/B 发布前均完成备份。生产运维步骤见 [运行手册](plans/production-readiness.md)。

## 3. 后续阶段

- S07–S09：c2ad818 已提交并部署，091–096 六条新增迁移已应用，MTran 并发 8 已生效。
- S10：A/B 已发布。C 验收普通用户的预计算与按需分析；D 测实际续租尾延迟；E 在隔离 PG16 复现精确结果缓存问题。X unknown 保持待对账。翻译按成功率验收，继续使用 MTran。
- S11：待 S10 通过，再统一三条分析路径的指标、证据与性能契约，交付消费验收；用户主导前端产品与交互。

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

## 5. S10 生产拟真测试（2026-12-07 09:10–09:30 UTC）

**本轮测试完成，S10 验收阻塞。** 使用唯一生产部署、专用浏览器验收账号和原有 212,978 条内容。全程保留存量与 96 条已应用迁移。镜像保持原版本。执行脚本与响应保存在仓外 `/tmp/siftline-s10/`。

### 功能与性能

| 链路 | 实测结果 |
|---|---|
| 身份与授权 | 正常浏览器登录成功；匿名分析返回 401；Machine Key 调用 browserOnly 返回 403；机器来源目录恰为 193 个 |
| 七模块 | 七个独立运行均成功；500 样本组合成功；5,000 样本组合首次失败，经两次选择重试后七模块成功，原 SQL 结果 ID 保持不变；本轮 13 个分析运行最终均成功 |
| 缓存与生命周期 | 冻结输入的七模块全部 cacheHit；同幂等键复用、异体 409、取消、选择重试通过 |
| Scope 与口径 | Boolean、显式空社区、超过 90 天返回 422 通过；同一绝对 90 天窗口即时与预计算均为 26,354 条（3,379 帖、22,975 评论） |
| 证据与导出 | 七模块原文证据及续页通过；新鲜预计算证据通过；过期快照引用返回 409；JSON/Markdown 完整结束标记通过 |
| Feed 与工作区 | 续页无重复、重复游标结果稳定、改范围 409；收藏写入、revision 冲突、恢复原值、保存查询与删除通过 |
| 浏览器页面 | 阅读、探索预览、monitor 趋势可用；旧同步话题矩阵两次返回 503 |
| 固定混合基线 | 8 个并发行为流，共用一个专用账号和出口 IP；180 秒、每流请求后等待 1 秒；后台为 5k 主题、500 样本七模块、预计算与翻译 |
| 基线响应 | 共 1,254 请求：350 个 200、904 个 429、零 5xx；成功请求 p95=1.319s；预计算 200 响应 p95=0.633s；Feed/内容 200 响应 p95=1.561s；有效吞吐 1.94 次/s，受每 IP 120 次/分钟限流约束 |
| 资源 | API/Worker/PG/MTran 内存采样峰值分别为 119.5/389.2/779.2/237.5 MiB；CPU 采样峰值分别为 103.3%/129.07%/287.87%/56%；PG 连接采样峰值 19 |
| MTran | 持久入口选择 20 个真实片段，最终 17 ready、3 unavailable；另以现有适配器执行 9 个真实单片段请求，观测 HTTP 峰值 8，8 成功、1 因受保护标识符变化失败 |

### 已复现阻塞

1. **5k 组合运行续租失败。** 初始运行 `03f4a5f3-7b70-44f9-9a13-256a4ff0126e` 在 trends/facets 成功后中止。PG 于 09:14:46 记录续租 UPDATE 的行锁超时。模块错误 code 输出为数字 20。冻结输入选择重试可完成剩余模块。
2. **预计算回填不足。** 09:27 时 4 个 monitor 均未生成新快照；300 个重点社区主体仅 17 个完成轻刷新，15,820 个长尾主体仅 13 个完成。存量单社区返回 backfill_pending。baseline30 在采集写入后返回 input_changed，09:26:08 生成新快照后恢复。90 天首屏曾为 526,320 字节，超过 512 KiB 目标。
3. **旧同步话题矩阵 503。** 浏览器连续两次 POST `/intelligence/monitors/246c2898-38b4-4a30-ab0c-0920d9379c0b/research/mention-matrix` 返回 503，页面显示分析队列繁忙。
4. **API/Worker 采集开关不一致。** API preview 返回 executable=true，常驻 Worker 的 SOURCE_NETWORK_ENABLED=false。首批四个新任务均以 Provider is disabled 结束，外部请求计数为零。
5. **Red Crawler 供给结构变化。** 远端成功返回的 community_feed 记录含 authorName/createdAt/text，缺少 subreddit；本地映射报错并保留原 reading Run。
6. **MTran 质量。** “4 weeks / favourite flicks” 译为“为期一周的4 / 最喜欢的电影”；技术名词和受保护标识符变化造成片段失败。八并发上限已由真实调用验证。

### 本轮真实采集与费用

使用公开 preview/collect 受理。随后在同一生产 Worker 容器内，以现有编译产物调用有界 workOnce，临时开启该进程的网络。期间暂停常驻 Worker 主进程约 20 秒，保持 API、DB、Relay 与 MTran 在线。完成后恢复主进程与原配置。此切片保持定时派发关闭。

| Provider / 任务 ID | 结果 |
|---|---|
| Kaix `4f56b4c0-d0e7-4296-85a5-c67c270b0940` | 两个 Run，新增 7 帖、8 评论；raw 扫描 23 条，窗口外过滤 3 条；幂等重复提交复用同一任务 |
| Red Crawler `1e83ff8c-5224-4f7c-b39f-60fcad3b55af` | Run `h0jZ5UNyrEaz8tvnw` 远端成功，本地映射失败，保留 reading 回执 |
| X `53d19af4-0a6c-4c36-9fae-320b997cf97f` | HTTP 503，phase=unknown；来源已阻断；再次 preview 显示未决付费阻塞，费用预留保留 |
| RSS `af566b74-9471-4b13-b60f-aaaeecb519cc` | 成功，当前窗口 upstream_empty，新增 0 条 |

三个新 Apify Run 的供应商 usageTotalUsd 字段合计为 **0.0010514492414858607 USD**。X 的新 unknown 单独保留待对账。原有 45 条 starting/unknown/running/reading 回执逐项保持原样，包括 AskHistorians 与旧 X 任务。本轮未执行未决任务重放。

剩余验收项为上述缺陷修复后的定向验证、全部重点 Scope 就绪、研究心跳 p95、真实撤权/重启恢复，以及配置完成后的注册邮件链路。退出时 API/Worker/PG 均 healthy。

## 6. S10 第二轮复测与收口（2026-12-07）

**分析与已修复采集链路通过复测；S10 总验收继续阻塞。** 本轮发布 9fee8de、ebfa504、33f71d1。最终 API/Worker 均 healthy，主库为 97 条迁移。用户明确授权真实付费采集。生产内容由 212,993 增至 213,006。原有 47 条未决回执的状态、Run、provider_state 与派发计数逐项保持原样。仓外证据位于 `/tmp/siftline-s10-retest/`。

### 已执行结果

| 场景 | 结果 |
|---|---|
| 5k 七模块组合 | 运行 835067b2-0a4c-468b-a05c-c7fde3ecd654 一次成功。七模块均选取 5,000 条；范围为 26,350 条。排队 0.101s，执行 45.563s，七模块结果读取成功 |
| 5k 主题与 500 七模块 | 两个运行一次成功。排队分别 0.281/0.139s，执行 54.596/20.136s。补修后的 5k 主题运行 885233ec-acb7-4872-8955-1165b5a28cfd 执行 18.687s 后成功 |
| 固定混合负载 | 9fee8de 上按 2/4/8 个行为流各跑 60s，聚合目标 1.2 req/s，后台混入分析、预计算、翻译和真实采集。204 请求全部 200，零 429/5xx，p95=0.754s；Feed/内容 p95=0.948s |
| 补修后混合负载 | ebfa504 上 8 个行为流与 5k 主题、两次矩阵、翻译及同 Run 续读并行，60 请求全部 200，p95=2.693s，最大 4.712s |
| 旧同步矩阵 | 实测定位到数组附加 evidenceIndex 在持久 CPU JSON 传输中丢失。显式对象返回后，两次请求均 200，耗时 4.810/3.375s，分别返回四个 cell 与证据 |
| Kaix | f96287c2-7fdb-40a1-a01f-65f1bc1dcc7e 成功。两个 Run，处理 14 条，新增 4 条、更新 10 条；同幂等键复用原任务 |
| Red Crawler | c0b48c6c-0db8-4a53-b761-f1e1cff78428 首次被空 community_feed 占位行中断。补修后续读原 Run qYVspmkmWUuyTnCqK，新增 9 条，request_count 保持 1；原始偏移包含占位行，回执记录跳过告警 |
| RSS | ff34e76c-6329-446b-ae8c-24a9a4fe4c85 成功，upstream_empty，新增 0 条。该来源属于阅读域，使用直接来源采集入口 |
| X | 833c3bec-389b-4d40-a009-d5d2cb0ac4af 的唯一请求返回供应商 HTTP 503。任务保留 unknown，来源保持阻断，等待费用对账 |
| MTran | 初次 4/8；HTTP 期限由 2s 调至 15s 后为 6/8；两条失败确认由数字/缩写占位符校验触发。33f71d1 保留 URL/代码保护，放开词汇质量校验。显式重提后任务 396c5209-a578-4676-950f-7222d8256664 为 8/8 ready，其中 6 条缓存复用、2 条新翻译，3.5s 完成 |

三个 Apify Run 的 usageTotalUsd 合计为 **0.0009593779069847531 USD**。X 的费用结果随 unknown 单独保留。手动网络保持开启；SOURCE_AUTOMATIC_COLLECTION_ENABLED=false 同时暂停定时派发、自动水合与已排队自动任务，保持本轮付费授权范围。

### 资源与剩余阻塞

- 180s 基线的 API/Worker/PG/MTran 容器内存采样峰值为 132.1/395.0/778.3/200.7 MiB；CPU 采样峰值为 68.31%/214.02%/221.42%/103.06%。PG 连接峰值 15，采样锁等待者为 0。
- 预计算 47 次读取中，9 次 fresh、38 次 not_ready；fresh 响应 p95=0.315s。采集产生的新批次推进全局 ACL revision，使范围外快照也返回 input_changed。退出前 baseline30 30d 与自有 monitor 7d 已恢复 fresh，分别为 11,578/2,038 条；全局失效后的恢复成本继续阻塞验收。
- 246c2898-38b4-4a30-ab0c-0920d9379c0b 的预计算按 monitor 所有者 3a19f72a-7337-411b-a22e-e55cbef6e482 建键；管理员 6cd76473-991e-4b9e-9cb8-3c7eda37eccd 读取时按调用者建键，持续返回 backfill_pending。下一步统一已授权 monitor 的主体键。
- 29 个运行中租约样本的最小剩余时间为 0.657s。四个分析运行均成功，failure_code 均为空。下一步分离输入阶段主线程耗时与控制池等待，并采集真实续租 SQL p95，保留 p95≤1s 门槛。
- X 的供应商 503 与新增 unknown 继续待对账。原有 unknown 与收费回执保持原状态。

### 本轮源码门禁

- 9fee8de：check 的 154 项单测、PG16 的手动/自动派发隔离与采集入口回归、97 条迁移 compiled smoke 通过。
- ebfa504：check 的 154 项单测、PG16 持久 CPU 证据传输及其余 S10 定向回归、97 条迁移 compiled smoke 通过。
- 33f71d1：词汇质量阻断先复现；URL/代码保护及数字/缩写可翻译的 11 项定向单测通过。旧版“所有数字必须原样保留”的断言已随当前验收要求更新。
- 临时 PG16 容器已删除。生产 API/Worker/PG 保持 healthy。前端生产镜像保持原版本。

## 7. S10A 范围失效发布

098 将批次成员新增、删除和批次可见性变更定位到相关范围，区分可读旧统计与必须拒读的旧版本。角色、来源政策与 monitor 配置变更仍使用保守全局权限版本。范围粒度允许同社区的不同主体同时失效。后续主体键、调度、租约和缓存列入 S10 B–E。

- 隔离 PG16：共享成员新增后相关社区 stale、范围外 fresh；批次转私有后相关社区 not_ready。定向 5 项通过，常规 check 155 项单测通过；compiled smoke 应用 98 条迁移通过。
- 生产发布前完成逻辑备份与 SHA-256 校验。升级后 API/Worker healthy，readyz 200；运行生产概览读函数，匿名 baseline30 / 7d 返回 fresh、49 条。生产使用存量只读验收，写入与撤权场景在隔离 PG16 执行。
- 发布前后 48 条未决回执的状态、请求计数与 provider_state 聚合指纹一致。本次没有发起付费采集。

## 8. S10B 源码验收（发布前）

monitor 概览先校验调用者的 monitor 权限，再读取所有者的快照。统计及模块证据均重验 monitor 访问权，并按快照主体解析原文。隔离 PG16 覆盖管理员跨账号读取 24 条内容、两类证据、受限来源及管理员降权后的拒读。定向回归 6 项通过，`npm run check` 通过（155 项单测）。本包无迁移。

## 9. S10B 生产行为复测

生产发布前完成逻辑备份及 SHA-256 校验。API/Worker 更新至 1e68fcd。正常登录后打开阅读页并点击监测入口；API 行为流按 2/4/8 并发各 60 秒，后台并行提交 5k 七模块分析与一次手动付费采集。

| 场景 | 实际结果 |
|---|---|
| 混合读取 | 205/205 HTTP 200，p95 0.652s；Feed/内容 81 次，p95 0.827s。overview 48/48 fresh，其中跨所有者 monitor 10/10 fresh。 |
| monitor 统计下钻 | 7d 总体 320，使用首页返回的 evidenceRef 读取原文 2 条，证据总数 320。三个窗口均无派生模块引用，生产模块下钻仍待深刷新发布。 |
| 异步分析 | 853c266d-4bd6-46a0-aabe-0727783e15f1：样本 5,000，排队 0.189s、执行 46.815s，七模块全部成功，结果读取 200。11 次运行中采样最小租约余量 25.112s；实际续租 p95 归 S10D。 |
| Red Crawler | 预览后提交一次，limit=5，无评论、无 fallback。任务 7418f764-d1a5-4174-b5fb-3db8e0ffcff8 成功；派发 1 次，新增 4 条。原 Run 4680Xpp2Z70LL0aoQ 的 usageTotalUsd 为 0.00018041455283761027。 |

退出时 API/Worker/PG healthy；PG 连接采样峰值 15、锁等待者峰值 0。原 48 条未决回执指纹保持一致。4 个活跃 monitor 的 7d 概览均无派生模块，长尾 15,820 个范围中仅 291 个有轻刷新时间。S10C 优先定位深刷新与轻刷新间的调度及发布。逐请求、资源及任务回执保存在仓外 `/tmp/s10b-live/`。

## 10. S10C 调度与用户社区分析（发布前隔离验证）

只读调用生产选择器时，指定深分析轮次仍选中了 priority=2 的社区轻刷新。同期 300 个重点社区中有 100 个轻刷新到期，4 个监测范围中有 3 个从未发布过深分析。调度饥饿已定位；各范围生成与发布耗时仍需在候选版本上测量。

候选 Worker 每六次选取给深分析和长尾各保留一轮，空闲配额由其他工作使用。先发布首次轻统计；有积压时完成即取下一项，仍保持单个刷新在途。轻刷新复用同权限版本且在可读修订下限内的模块，普通新增后保留原生成时间并标 stale；权限变化清除旧模块。种子枚举只更新变化行。

隔离 PG16 验证普通 viewer 查询有权读取的 technology 社区：7 天统计 24 条，主题、情绪、痛点三个模块可读。轻刷新后负面情绪证据仍返回该社区原文；权限收缩后旧模块从概览移除。两组定向 PG16 共 11 项通过；常规 check 155 项单测通过。生产尚需验收积压下的刷新进展、端到端延迟，以及普通用户自定义话题/关键词的异步链路。

## 11. S10C 生产大样本验收

生产备份及 SHA-256 校验完成，API/Worker 更新至 siftline-production:s10c-4295e01。8 个行为流持续 180s：刷新 Feed、沿游标翻页、读内容详情及概览；同时提交两档七模块分析和一笔 Kaix 采集。

| 场景 | 结果 |
|---|---|
| 5k / 10k 分析 | 两个任务的七模块实际 selectedCount 均分别为 5,000 / 10,000。排队 0.108s / 44.784s，执行 46.505s / 68.018s，均成功，retry_count=0。任务 f70a4f99-2e90-480e-b621-d01b96b6ebf1、0504c057-1d2b-4a65-a025-38a2bd48e84b。 |
| 阅读 | 328/328 HTTP 200，整体 p95 1.478s；Feed 168 次 p95 2.359s，详情 80 次 p95 0.137s，80 次游标翻页与上一页重复 ID 为 0。 |
| 深刷新 | 原空模块 monitor 40/40 次读取均有三个模块。负载结束后三类证据 API 均 200。baseline30 30d 的 40 次读取中 12 次有模块、28 次只有统计。 |
| 采集容量 | 10,000 条 Kaix 预览被 Free 单批 5,000 和日资源限制拒绝。执行通过预览的 r/worldnews 单任务（最多 2,000 帖，50 帖×50 评论，预估个人资源 4,550）。任务 a0358424-0d74-4695-858e-6fbe4b058dc4 失败：派发一次，Run GRwo881O7VYLgFl6g 远端成功，供应商计费 444 个 dataset item，usageTotalUsd=0.01180050536650585。页准备报 CPU work timed out，pages_committed=0，入库 0，保留 reading 回执。 |

采集页准备和深分析共用 background CPU 槽；preparePage 的 10s 期限含排队。下一步分开测排队与执行耗时，再用既有 Run 验证恢复，保留收费回执。原 48 条未决回执指纹一致。27 个运行中租约采样最小余量 20.520s，数据库连接采样峰值 14。退出时 API/Worker/PG healthy。仓外证据：`/tmp/s10c-volume/`。

## 12. 采集准备与分析总体归因

7f5bf1b 已发布，无新增迁移。采集页准备使用短任务 CPU 通道，保留 10s 期限。隔离 PG16 以真实运行的长分析占住后台槽，手动采集仍能准备并提交。分析缓存指纹纳入冻结样本的原生指标、互动量和模块精确 SQL 输出；更新分数后新运行重算、旧运行保持原值。两组定向 PG16 共 5 项及常规 check（155 项单测）通过。

生产通过正常浏览器会话，在 r/ChatGPT 的 90 天授权范围指定第 9 节实际采集的 Red Crawler 批次。运行 3243a1cb-0d36-48ef-aa94-e50d86583553：861 条去重总体 = 4 条该批次命中 + 857 条其余存量；860 条可用文本全部入样，其中 3 条属于补采批次，七模块成功，执行 11.019s。上游覆盖率为 unknown。本次无新购买；原 49 条未决回执指纹一致。第 11 节已收费 Run 未重放，真实大页写入恢复仍待单独验收。

历史设计与运行证据见 [归档](archive/README.md)。
