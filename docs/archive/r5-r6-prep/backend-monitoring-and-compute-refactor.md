> **历史归档（2026-12-03）：非现行状态或待办来源。** 当前入口见[当前状态](../../status.md)、[主开发路线](../../plans/v2-reconstruction.md)、[R6 深层分析计划](../../plans/deep-analysis-r6.md)与[R7 Web 产品化计划](../../plans/web-productization-r7.md)。

# 采集、监测与算力：现行边界

**状态：现行采集、监测与算力边界。** 不恢复旧 A–F/C1/C2 施工路线。源码与运行快照见[状态页](../../status.md)，现有故障和收口由 [R Fix](r-fix.md) 维护；总体决策以[主计划](../../plans/v2-reconstruction.md)为准。旧诊断、Actor/算法实验和完整历史规格已[归档](../README.md)。

## 1. 产品与事实

- 阅读、持续监测、授权分析各有用户路径，基础阅读不等待重计算/外部模型；读取不暗中触发付费。
- canonical 内容、发现/观测、来源/批次归属与个人动作分开；唯一内容写入口仍是 `commitContentBatch`。
- 四个总体不能混用：平台实际开放集合、本次意图/费用范围、已购买 Dataset 可用行、当前授权分析范围。完整回收 Dataset 也不等于平台全量。
- 发布时间、源端观测时间、采集时间和结果生成时间分开；未知/缺测不当零，热门/互动样本不代表全网需求或可比历史覆盖。

## 2. 决策证据

当前代码已替换早期“全量 Dataset 堆积、Run/回收同槽、提交后同步回算”等路径；详情见[状态表](../../status.md)。保留以下能力边界：

| 供给 | 当前采用与限制 |
|---|---|
| Kaix | 固定 `0.2.25`，有界搜索/社区/作者/按帖评论；终态后按最多 500 raw 行分块回收。商店最新版说明不证明该 build 实跑支持全部字段/完整线程。 |
| Red Search / Scrape | 独立输入/映射，共用 Apify 传输；搜索/社区当前 100、评论 50 的有界能力，不默认双跑相同查询。 |
| Apify | 同账户共享远端容量，已知 Run 续 GET，unknown 不重放；当前未接通运行中 Dataset 回收、永久 raw 存档或所有 metadata/abort 操作。 |
| X / Bluesky | 各用自己的查询/cursor/时间片与资源语义，不伪装 Actor；X 新回复/上下文能力由 R6 按需接入，未返回字段不能补造。 |
| RSS / Web | 当前订阅窗口不等于历史全集；正文资格、媒体/时间等消费字段按实际输入核实，不能仅靠长度断言全文。具体阅读补采由 R7 拥有。 |

**接入方式：** 用 [provider registry](../../../src/modules/collection/provider-registry.ts) 统一执行族、凭证归属和共享容量；具体 Actor 输入、计费和覆盖差异仍归 adapter。新增供给必须明确能力、预算、字段映射以及 relay 路径授权，不开放任意 URL。生产出口见[运行手册](../../plans/production-readiness.md#4-采集出口迁移apify--twitterapis)。

早期 12 个付费 Relay Run 和合成算法时延只保留为[历史决策证据](../r1-r5/backend-monitoring-and-compute-refactor.md#2-决策证据)，不作为当前容量结论；本次上线及真实采集状态见[状态页](../../status.md)。

## 3. 计划、回收与派生

- intelligence 编译具名监测意图；collection 负责来源、能力/授权、预算、持久任务及恢复；手动/自动评论使用统一 collection 命令，监测只选帖和定额度。
- 新持续发现优先 new；板块关键词通过显式 scope 编译，旧配置不静默改变范围/费用。预览与保存共用规则，预览不是预算预扣或未来价格承诺。
- 本地过滤不改变 raw offset。内容和 raw 的准备、编码及压缩在锁外 Worker 完成；锁内重验租约与成员，块内容/批次成员与 offset/checkpoint 仍同事务。已付费读取不重复预留 Run start。
- 持久化远端终态后回收不占远端 Run 槽；回收仍有本地准入，积压反压新启动。来源暂停/归档、供给预算停用不阻断已知回执的受控续读，也不抹掉 Run/unknown；adapter 的网络/凭证不可用仍阻断读取，不能把关预算与断网/删凭证混为一谈。
- 非空块在事务内保守推进 evidence/discovery 版本，包括正文已存在但归属新增；通知仅唤醒。刷新/自动选帖分别记完成位置，失败退避并补扫，不建立通用事件总线。
- rollup 计算与原子发布分开，发布重验实际输入；GET 不写刷新，但允许授权范围内实时 SQL/准确窗口边界。不能把“独立刷新”宣传成 overview 无 SQL 或全局重查询已受控。

## 4. 资源与执行

### 4.1 采集容量

默认 Apify Run 上限仍为 2，`KAIX_MAX_CONCURRENT_JOBS` 当前代码约束到 1–6，Kaix/Red 共用；这是配置边界而非已验吞吐。新 start、已知 Run、Dataset 回收、DB 提交、CPU 有不同资源含义，不能因换 Actor 名称各给一份全机预算。

队龄加有限偏置优先已付费恢复/近期扫描，回填等待足够久仍获机会；同来源在途继续串行，同帖补采防重。已有公平性回归不代表大规模队龄达标。

### 4.2 计算执行：同步、异步、预计算如何选

| 负载 | 现行边界 / 后续条件 |
|---|---|
| 列表、详情、任务状态/结果 | 同步授权读；状态不取 summary，但成员/数据版本成本仍待量化。 |
| L1 / L2 | 服务端有界聚合/比较；L2 与其他消费者共用 CPU，不安全的缓存与同键合并暂停。冷范围 SQL 成本仍取决于实际查询计划。 |
| L3 / 新长任务 | PG 持久认领、租约和代次栅栏支持本地计算恢复，发布和读取重验授权及实际输入；现有投影上限为 8 MiB。 |
| Stories 洞察 / 监测 rollup | 基础阅读不等重洞察；监测后台刷新、原子完成结果与实时精确边界并存，缺测/陈旧如实报告。 |
| 外部模型 | 显式授权和费用事实，等待网络不占 CPU 槽；未决收费不按纯计算重领。行业情报冻结不变。 |

现有 API/后台 PG 池 8/4、共享 CPU 1 槽不扩大；后台重 SQL 与 HTTP 等待预算不能只靠连接池数量。按具体瓶颈补准入/取消，不新建第二套执行平台。

## 5. 结果、证据与数据保真

精确 from/to、去重分母、指标实际样本数和权限范围随结果提供；监测前窗 coverage 无证据仍为 unknown。overview/posts 使用相同窗口下钻，不能以当前页重建总体或伪造缺桶零值；具体语义见[现行契约](../../contracts.md)。

完整规范化正文、搜索投影、模型工作集与客户端卡片是不同层。Apify/X 的有界 raw 到期拒读并定期有限清理，仍可在有效期内本地重映射；Dataset 引用不等于永久归档。保真/重映射按[主计划数据边界](../../plans/v2-reconstruction.md)与 [R Fix](r-fix.md) 执行。新特征/模型与图表见[分析契约](analysis-and-client-contract.md)、[R6](../../plans/deep-analysis-r6.md)和[R7](../../plans/web-productization-r7.md)。

## 6. 验收口径

固定数据/资源比较轻读、+采集、+分析及 2/4 槽；同时验完整性/精度、有效新增/费用、新鲜度、吞吐/绝对延迟、CPU/RSS/连接/出口、队龄与积压恢复。2–5 秒指操作到可用前端结果，不用 202、平均值或相对延迟倍数代替。

协议 fixture/PG16 行为测试、编译冒烟、同产物代理/恢复、浏览器与授权 live 探测各自证明不同边界；不混成“全流程已验证”。验证入口沿用[开发手册](../../development.md)，不扩日常性能/付费门禁。

## 9. 外部参考：借机制，不引入栈

[Graphile Worker job key](https://worker.graphile.org/docs/job-key)与[River 事务入队](https://riverqueue.com/docs/transactional-enqueueing/)仅用于合并/原子准入思路，不引入通用队列或覆盖付费状态；[PRAW CommentForest](https://praw.readthedocs.io/en/stable/code_overview/other/commentforest.html)仅借受限展开语义，不推定 Actor 能力；Node Worker 只隔离 CPU，不隔离 SQL/磁盘争用。历史来源核对细节保存在归档，不因文档存在就视为当前版本已实跑。
