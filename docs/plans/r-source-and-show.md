# RSource&Show：Openfield 来源、采集与展示开发计划

**状态：RS1 已发布，RS2 免费灰度与 RS3 阅读 API 已发布；RS2 长窗运营验收进行中，RS4 待实施。** RS1–RS4 与 [RFrontend](./rfrontend.md) 的 RF2–RF4 并行。RS5 为可选的多平台接入阶段。下列核心修复已与 Web 联合发布，各切片按原计划继续验收。生产版本以[状态页](../status.md)为准。

本文采用 STE100 受控中文写法。“必须”表示验收要求。“建议”表示可调整的初值。“记录”指已有数据；“目标”指拟交付能力。技术边界见[产品约束](../../PRODUCT.md)、[后端 V3](./backend-consolidation-v3.md)和[核心不变量](../invariants.md)。

## 当前交付：修复生产数据口径（2026-12-09 已发布）

以 12 月 9 日生产检查为基线。保留现有 Feed、内容详情、预计算、证据和采集任务。后端负责以下三个变更。Web 按 [RFrontend](./rfrontend.md) 的同名交付验收。两端使用同一组记录。

| 变更 | 服务端要求 | 交接证据 |
|---|---|---|
| 正文 | 按实际取得的正文设置 `textState`。已知只发导语的来源返回 `summary`，包括使用 `content:encoded` 的来源。校正已入库的误标记录。今日全文候选只选有可靠正文的文章。 | ProPublica 样本 `8e9f7724-4c6e-99e1-1429-49393fabe7e4` 保留末段。Quanta 样本 `f390be96-01bf-edba-925c-3d26c4d1c579` 保留导语和原链接，退出全文候选。 |
| 社区 | 按 Reddit 社区采集目标与已入库发现记录的交集列目录。按 subreddit 去重。读取时应用来源和批次权限。历史提及单列。公开目录只列已发布且通过来源、提供方及字段白名单的社区。 | 基线：80 个配置目标中有 60 个具备直接匹配证据；全库提及 1,612 个社区。分别用登录和匿名身份核对目录、详情和原帖。保留撤稿控制。 |
| 采集准入 | 预览、监测估算和 Worker 使用同一套报价、可用预算及未决收费规则。预览只读。Worker 在派发事务内重验并预扣。 | 无报价时，预览返回阻断原因。已有未决收费时，保持原回执。生产验收只读预览和历史回执；真实付费采集须逐次取得授权。 |

热门讨论、跨源故事和监测图表已复用现有读取接口。正文、社区与采集准入已通过生产联合验收，结果见状态页。保持免费灰度名单。RS4、来源扩容及新平台接入按后续阶段单独执行。

## 1. 保持三个扩展入口

| 需求 | 修改位置 | 完成条件 |
|---|---|---|
| 接入同协议的新来源 | 来源配置：端点、来源身份、调度、领域、阅读用途 | 一份新 RSS 通过现有连接器进入阅读流。 |
| 接入新协议或新平台 | 连接器：声明能力，读取有界页面，映射原生身份 | 调度器、账本和写入链复用原实现。新平台值通过契约检查。 |
| 调整阅读体验 | Feed：召回、评分、配额、透镜 | 更换策略只影响新轮次。既有游标和证据继续可用。 |

内容必须经 `commitContentBatch` 写入。每条卡片必须保留原文出处。研究只处理授权存量。补采使用独立的预览和确认。保留现有确定性算法及稀疏 NMF。RS&S 不引入 LLM、向量库、通用插件运行时或第二套任务账本。

## 2. 按证据确定改动

生产记录基线：2026-12-08，后端基线 `7f5bf1b`，PG16 迁移 098，宿主 4 vCPU / 3.8 GiB。下表区分状态页的生产验收、原方案的现场记录和 `main@819d84b` 的源码行为。

| 链路 | 证据 | 决策 |
|---|---|---|
| 定时调度 | `collection/dispatch.ts` 的 leader 同时扫描到期来源和执行网络任务。每个执行循环还会从 data 池刷新凭据。生产记录显示自动采集开关关闭。 | 将扫描和消费分开。合并并限制凭据刷新频率。刷新错误必须可见。 |
| 数据库和 CPU | Worker 使用 data 池 2、control 池 1 和两个单线程 CPU 通道。原现场记录含翻译取连接超时、Kaix 四次锁超时。状态页记录 10k 七模块排队 44.784 秒，执行 68.018 秒，零重试。 | 分开测连接等待、行锁等待和 CPU 排队。保留重 SQL 单并发。 |
| 大批采集 | 状态页第 11–12 节记录：一次 Kaix Run 计费 444 个 dataset item，本地提交 0 页。后续版本已将页准备移至短 CPU 通道。 | 先验收同 Run 续读和本地页提交，再调整页大小或 10 秒期限。 |
| 预计算 | `intelligence/precomputed.ts` 每十分钟枚举全部活跃用户和社区。每个待刷范围计算 7、30、90 天窗口。生产曾记录 15,820 个长尾范围。 | 缩小主动刷新集合。将用户授权范围与公共目录分开。 |
| RSS | 原现场记录：Cloudflare Changelog 解压约 9.95 MB，连续失败 202 次；阮一峰源 102 次成功、入库 0 条。Web 读取器整体缓冲和解压，条目链接只接受 HTTPS。 | 使用有界流式解析。分别记录格式错误、链接过滤、窗口过滤和上游空集。 |
| 付费供应 | 原现场记录：X 有 39 次 502/503、12 次成功；Apify 单日出现 14 次 402。代码对付费启动结果不明的任务保留回执。 | 分开处理供应商健康与单笔交易对账。见第 4 节。 |
| 首页 | 原现场记录：默认资讯前 40 条中，三家游戏源占 19 条。近 30 天 6,079 篇 Web 文章的原生互动分均为零。代码仍计算来源层级、时效和候选内共振。 | 修召回和最终排序。保留游戏来源。用领域覆盖和出版方占比验收。 |
| 预计算写入 | 原现场记录包含 PG `22P02` 代理对错误。当前源码所引行是调度逻辑。 | 用原失败文本复现。定位产生非法 UTF-16 的投影后，在截断处修复。保留原文和证据坐标。 |

## 3. RS1：恢复来源，修正首页和 RSS 发现

**交付给 RF2.1–2.2：沿用现有 FeedCard、双频道和签名游标。**

1. 按附录 A 核验 64 个归档源。29 个进入主阅读流，7 个进入媒体轨，2 个满足条件后启用，26 个保持归档。保留 IGN、Eurogamer、GameSpot 和 MrBeast。前三个标记为 `culture-pulse / gaming`。给活跃推荐源补齐领域、出版方和内容类型。
2. 对免费 Feed 使用缓存验证和有界流式解压。XML 使用事件解析器（候选：[sax-js](https://github.com/isaacs/sax-js)）。分别限制传输字节、解压字节、条目大小、条目数和总时长。保留 Atom、RSS、媒体字段和原文链接。接受合法 HTTP 原文标识；外抓继续使用现有出口校验。
3. 定时发现按来源保存最后成功检查时间。定时发现使用重叠时间窗和稳定链接去重。适用时记录来源内 GUID。保留现有 canonical ID。显式历史查询继续执行用户时间窗。若上游截短、页限触顶或缓存只覆盖部分窗口，报告实际覆盖；只在页提交后推进对应检查点。
4. 默认资讯候选先按可见性、频道和阅读用途筛选。为可见领域留出候选，再按年龄层与质量补足。先应用近期曝光降权，再执行最终打散，最后保存轮次。单平台流跳过平台交替规则。
5. 候选充足时，默认前 10 条每个出版方最多 1 条；前 20 条每个出版方最多 2 条，游戏最多 2 条，每领域最多 4 条，至少覆盖 6 个领域。媒体槽最多 2 条。供给不足时依次放宽平台、领域和来源配额，记录原因。显式订阅和单领域筛选服从用户选区；权限和内容去重始终生效。
6. 首版评分使用来源类型、近 14 天发布频率、正文完整度和广告/版本信号。更新日志进入对应阅读轨。社区卡只从已收录评论选 Top-1；过滤机器人与无信息短评。推荐理由引用可核验的信号。

**验收：** 固定候选与 seed，检查最终前 20 条及续页。用单领域候选验证配额放宽。抽检默认首屏，以 14/20 条愿意打开为编辑目标。使用大 gzip、HTTP 条目和失败文本核验相应修复。恢复前对候选端点执行有界 GET 和解析；保存可用条目或过滤原因。

## 4. RS2：先稳定免费采集，再验收付费容量

**交付给 RF2.3–2.4：稳定的双频道供给；有界、可恢复的后台任务。**

### 4.1 分开调度、网络和提交

- 保留 PG 任务表、`SKIP LOCKED`、通知唤醒和现有 Piscina 通道。扫描器只负责入队。消费者按供应商容量与主机冷却执行。部署缺少自动采集配置时保持关闭。
- 复用现有租约 token。将页准备阶段现有的 15 秒心跳扩展为一次认领的续租机制。用控制连接覆盖长网络等待及页准备。记录续租异常和剩余租期。失去租约后停止本地执行。提交事务重验 token。
- 保留整页 raw。分开计量网络、排队、页准备和持锁提交。只为本轮接受的条目准备写入批。内容、批次成员和 dataset offset 必须一起提交。中断后从最后已提交的位置恢复。
- 分开计算空扫间隔与失败间隔。免费来源连续 304 或无新增时，建议将周期乘 1.5，常规上限 24 小时；尊重更长的来源周期。有新增时恢复配置周期。暂时故障采用有上限的随机退避，并尊重 Retry-After。连续格式失败时暂停该源，显示最后错误与恢复条件。
- 首轮保留单 Worker。缩小预计算范围后，若混合负载仍使采集或续租超出预算，再拆同镜像的采集进程和计算进程。分配角色专用连接与 CPU 通道。仅采集角色持有派发出口。保留原总内存预算；用各角色峰值确定分配。关停先停止认领，再处理在途回执。

### 4.2 让预计算随实际需求增长

固定刷新公共 baseline 和重点公共社区。保持全部社区目录可浏览。对已启用 monitor 按所有者和范围刷新。对私人长尾范围用已有即时查询或显式异步请求生成结果。GET 保持只读。公共统计只使用公共可见数据。复用缓存时检查主体、范围、数据版本与权限版本。撤权后拒读受影响的快照及证据。

### 4.3 按交易状态决定恢复动作

| 回执 | 允许的动作 |
|---|---|
| 免费读取遇到 429、暂时性 5xx 或超时 | 按来源或主机退避。继续处理其他健康来源。 |
| 供应商明确确认启动前拒绝且未计费 | 记录拒绝原因。仅在本次授权覆盖备选供应商、费用上限和目标时，重新检查准入。 |
| 已取得 Run ID | 只查询或续读同一 Run。保留已提交的 offset、费用与 raw。 |
| 付费启动结果未知，或缺少可核实的 Run ID | 保留预扣、回执和来源阻断。交给现有对账入口。禁止自动重试、切源重购或自动解封。 |
| 账单余额或支出上限触发 402 | 暂停同一账单账户的新购。保留已购 Run 的读取路径。区分余额问题和已确认的启动容量不足。恢复供给前核实原因。 |

派发前在原事务中检查用户额度、供应商请求预算、共享账单支出和并发槽。迁移 092 已退役 provider 资源业务帽。支出预算必须声明计价单位、预留上界与结算方式。分别记录预估、预扣和实际费用。建议后台最多使用已批准日预算的 70%，其余留给交互。真实付费调用必须逐次取得用户明确授权，包括探活和备选调用。

### 4.4 分批启用来源

1. 免费灰度名单先覆盖入队、认领和自动水合。只放行已核验的 Web RSS 与 Bluesky AppView。观察 24 小时，确认付费派发为零。
2. Reddit 阅读轨以原生 RSS 发现 `top/day`。低频试读 72 小时，目标成功率至少 90%。用原生帖子 ID 映射为 Reddit post；保留社区和出处。缺失互动值标未知。免费读取受限时记录缺口。经单独授权才对已知帖子补采评论。研究轨 `baseline30` 保持既有采样口径；变更时保存版本和生效日期。
3. Bluesky 先验活候选账号，再扩至 50–80 个。X 优先采用附录 B 的免费替代来源。对不可替代账号预览五组复合查询。每天两轮为 10 次计划查询；分页、时间切片和实际派发单独计量。511 字节限制适用于最终编译的 UTF-8 查询。
4. 只在隔离 PG16 验证付费恢复和配额并发。生产验收使用存量只读数据或本次明确授权的调用。停用某供应商时停止新购，保留回执、预算和对账能力。

**配置起点：** Web 同主机请求间隔建议至少 1.5 秒。Apify 初始共享并发 2，X 初始并发 1。Bluesky 以 200 毫秒为最短请求间隔，日请求上限建议 5,000。Kaix、Red Crawler、两个 X 供应商的候选日请求上限分别为 120、80、各 25。上线前用实际单价和单次授权收紧上限。

**验收：** 在慢上游和并行分析下测到期至认领延迟、连接等待、续租 p95 和页提交耗时。以续租 SQL p95 ≤1 秒为目标。用同一 Run 的两页脱敏样本，在首个页提交后中断；恢复后核对无重复成员、无新增启动。用一个无回执超时验证预扣保留。用新增用户验证后台范围数不再按全部社区倍增。候选充足时，两个频道各翻过 120 条，检查重复和串台。

**运营目标：** 稳态连续观察 72 小时。日增目标为 400–800 条通过筛选的唯一主内容，其中 Web ≥200、Reddit ≥150、Bluesky/X ≥50。同一 canonical 每天只计一次；评论、更新和重复发现单列。按相同口径与 12 月 5–6 日的 Kaix 资源量 5,639 / 5,431 对比，目标降幅 ≥50%。分别报告覆盖、费用和供应商拒绝；达量不能触发自动购买。

## 5. RS3–RS4：复用排序、证据与用户反馈

| 切片 | 输入与实现 | RF 接口和验收 |
|---|---|---|
| RS3：七日跨源故事 | 复用 `feed/story-groups.ts` 的 URL 归一、标题指纹和相似度。现有 `queries.ts` 已在候选内统计独立来源。扩展到七日窗口。按独立出版方去重，并只返回当前主体可见的出处。 | 展示至少一个有两个独立出处的故事。逐一打开证据。撤权后移除对应引用与计数。 |
| RS3：阅读与探索 | 短摘要先入库。对允许抽取的主阅读文章，低优先级试用 [Mozilla Readability](https://github.com/mozilla/readability)。保持原链接和公开字段白名单。新增 8–12 个有证据的公开专题。 | 给 RF3 增加可选的阅读时长、来源类型及出处字段。五种透镜为长文、跨领域、热议、中文、视觉。透镜和领域进入轮次范围键。旧请求保持原语义。 |
| RS4：校准与源包 | 复用 `/v1/feed/events`、用户偏好和已有 exploreRatio。用八领域编辑分布与用户分布作确定性校准。在候选允许时，每 10 条预留约 2 条探索内容。 | 下一轮反映反馈，当前轮次排序固定。交付 6 个 Starter Packs 和 OPML 往返。订阅操作只更改关注关系。 |
| RS4：运维 | 沿用浏览器管理员权限。汇总来源存活、最后成功时间、空扫原因、队列年龄、覆盖缺口、账单和未决交易。 | 从异常来源定位到具体 job、Run 和最后一次提交。公共 Feed 不暴露私有任务或凭据。 |

## 6. RS5（可选）：通过 Apify 接入其他平台

**启动条件：** 用户指定一个目标平台、一个现有免费通道无法提供的内容样本，以及可接受的费用上限。先接一个 Actor。RS1–RS4 独立交付。

**当前边界：** [relay](../../deploy/apify-relay.mjs) 只放行已列名的 Reddit Actor 启动路径。API 经只读客户端查询；Worker 经派发客户端启动。relay 从部署密钥读取 Apify token。已有 [ContentProvider](../../src/connectors/shared/content-provider.interface.ts) 可声明执行族、凭据供应商、容量组、对账能力和时间窗语义。

1. **选型。** 记录目标平台、公开原文、所需字段、使用许可、原生 API/RSS 覆盖、Actor 标识与计价单位。记录请求、结果、运行时间或其他收费项。无法给出可执行的最坏费用上界时，保留候选，关闭派发。
2. **适配。** 复用现有 Apify client、Run/dataset 读取和 provider registry。先从仅允许的目标类型生成 Actor 输入，限制单次运行时间、结果数和费用。复用现有 preview/confirm，给用户显示平台、Actor、计价单位和支出上限。固定执行规格，记录实际 Actor build、输入指纹与 normalizer 版本。声明每页大小、最大页数、截止时间、时间窗覆盖和取消语义。区分平台与供应商：同平台不同 Actor 产出的同一原生对象必须合并。新增平台时同步更新共享契约、存储约束、权限过滤和 Feed 频道；只有需要时才增加前端专用呈现。
3. **准入。** 为该 Actor 精确登记必要的 relay 方法和路径。保持固定上游、API 只读、采集 Worker 派发。token 只由 relay 读取；禁止放入 URL、前端、raw、日志或仓库。新 provider 和来源默认关闭；Machine Key 的来源绑定保持显式。平台选择、启用凭据和生产购买分别授权。
4. **验收。** 先用脱敏样本和隔离 PG16 验证映射、可见性、按页提交和重启续读。核验未列名 Actor 被拒、同账单账户的预扣共享、未决启动不会重购。随后按单次授权做一笔有上界的灰度，核对预估、实际费用、Run、dataset offset 和原文。以这些记录决定保留或停用。
5. **退出。** 停用来源和新启动。保留受控的已购 Run 续读、对账和历史证据。单个 Actor 退役时移除其启动许可，保留其他已批准 Actor 的出口。第二个平台先复用首个适配器的稳定部分；出现实际重复后再提取公共代码。

## 7. 执行与交接

| 顺序 | 进入条件 | 交付证据 |
|---|---|---|
| RS1 → RF2.1–2.2 | 来源清单与候选样本就绪 | 来源处置记录、固定轮次首屏、RSS 过滤计数。 |
| RS2 → RF2.3–2.4 | 免费灰度名单、默认关闭策略就绪 | 调度延迟、页恢复、授权隔离、双频道续页和每日唯一新增量。 |
| RS3 → RF3 | 原文证据和可见性通过定向验证 | 七日故事、选区、专题与旧游标兼容记录。 |
| RS4 → RF4 | 真实反馈和来源健康数据可读 | 校准前后轮次、源包往返与管理员视图。 |
| RS5 → 按需接入 | 用户选定平台并批准单次费用 | 单 Actor 成本、续读、对账与停用记录。 |

执行人按[开发手册](../development.md)选择门禁。SQL、权限、预算和租约使用隔离 PG16。变更进程入口时执行编译冒烟。发布后在[状态页](../status.md)记录实际版本、生产开关与结果。

## 附录 A：按清单处置 64 个归档源

历史条数和正文均长取自原方案的 2026-12-08 盘点。启用前核验端点、可解析条目、语种和阅读用途。新增来源按同一准入规则办理。

### A.1 恢复主阅读流（29）

| # | 来源 | 领域 | 类型 | 语言 | 历史条数 / 均长 | 选入依据 |
|---:|---|---|---|---|---:|---|
| 1 | Colossal | `design-visual` | `visual_story` | en | 13 / 351 | 艺术、手工与摄影 |
| 2 | Dense Discovery | `design-visual` | `curated_digest` | en | 1 / 70 | 设计与文化周报 |
| 3 | Spoon & Tamago | `design-visual` | `visual_story` | en | 1 / 554 | 日本艺术与建筑 |
| 4 | The Public Domain Review | `design-visual` | `curated_digest` | en | 1 / 91 | 历史与公共领域作品 |
| 5 | designboom | `design-visual` | `visual_story` | en | 28 / 330 | 建筑与工业设计 |
| 6 | Aeon | `humanities-essays` | `deep_essay` | en | 10 / 155 | 哲学与科学随笔 |
| 7 | Atlas Obscura | `life-craft` | `curated_digest` | en | 17 / 1376 | 地理与地方故事 |
| 8 | Low-tech Magazine | `dev-craft` | `indie_blog` | en | 1 / 3133 | 能源与工程实践 |
| 9 | Reasons to be Cheerful | `humanities-essays` | `deep_essay` | en | 7 / 413 | 城市与社会案例 |
| 10 | The Marginalian | `humanities-essays` | `indie_blog` | en | 9 / 359 | 文学与思想随笔 |
| 11 | kottke.org | `humanities-essays` | `indie_blog` | en | 36 / 385 | 人工精选链接 |
| 12 | 卫报 · Life and Style | `life-craft` | `deep_essay` | en | 76 / 775 | 生活方式报道 |
| 13 | 换日线 · 跨境生活 | `life-craft` | `deep_essay` | zh | 14 / 76 | 跨文化田野观察 |
| 14 | Just One Cookbook | `life-craft` | `indie_blog` | en | 2 / 178 | 日本料理与工艺 |
| 15 | ProPublica | `humanities-essays` | `deep_essay` | en | 16 / 126 | 调查报道 |
| 16 | The Conversation · US | `humanities-essays` | `deep_essay` | en | 45 / 7278 | 学者署名文章 |
| 17 | eff.org | `tech-society` | `deep_essay` | en | 10 / 4899 | 数字权利与隐私 |
| 18 | 報導者 The Reporter | `humanities-essays` | `deep_essay` | zh | 8 / 90 | 中文深度报道 |
| 19 | Our World in Data | `science-wonder` | `deep_essay` | en | 1 / 119 | 数据叙事 |
| 20 | nasa.gov | `science-wonder` | `visual_story` | en | 34 / 328 | 太空观测与影像 |
| 21 | nature.com | `science-wonder` | `deep_essay` | en | 8 / 0 | 科学评论；核验导语 |
| 22 | pansci.asia | `science-wonder` | `deep_essay` | zh | 10 / 118 | 中文科普；过滤活动通稿 |
| 23 | quantamagazine.org | `science-wonder` | `deep_essay` | en | 6 / 268 | 数学与物理报道 |
| 24 | science.org | `science-wonder` | `deep_essay` | en | 21 / 102 | 科学新闻 |
| 25 | smithsonianmag.com | `science-wonder` | `deep_essay` | en | 40 / 197 | 科学与历史报道 |
| 26 | 404 Media | `tech-society` | `deep_essay` | en | 17 / 102 | 独立科技调查 |
| 27 | Ars Technica | `tech-society` | `news_brief` | en | 57 / 76 | 科技评测 |
| 28 | MIT Technology Review | `tech-society` | `deep_essay` | en | 3 / 327 | 技术与社会评论 |
| 29 | Stratechery | `tech-society` | `indie_blog` | en | 3 / 140 | 科技商业分析 |

### A.2 恢复媒体轨（7）

| # | 源名称 | 目标 `source_group` | 语言 | 历史条数 / 均长 | 定位说明 |
|---:|---|---|---|---:|---|
| 30 | YouTube · NOWNESS | `design-visual` | en | 3 / 1453 | 全球艺术短片与文化影像策展 |
| 31 | YouTube · Never Too Small | `design-visual` | en | 14 / 474 | 小户型建筑与室内巧思纪录短片 |
| 32 | YouTube · Chinese Cooking Demystified | `life-craft` | en | 1 / 697 | 中餐工艺深度解析 |
| 33 | YouTube · Great Big Story | `life-craft` | en | 5 / 1367 | 全球奇人奇事微型纪录片 |
| 34 | YouTube · 3Blue1Brown | `science-wonder` | en | 8 / 868 | 数学可视化 |
| 35 | YouTube · Veritasium | `science-wonder` | en | 10 / 998 | 反直觉物理与科学实验故事 |
| 36 | YouTube · MKBHD | `tech-society` | en | 8 / 267 | 高制作水准硬件体验（兼代 `@mkbhd`） |

### A.3 满足条件后恢复（2）

| 来源 | 目标领域 | 条件 |
|---|---|---|
| changhai.org | science-wonder | 用 `excludeTitlePatterns` 排除“最新微博”和“Latest post on Threads”。核验剩余条目。 |
| theinitium.com | humanities-essays | 历史正文均长 39。RS3 检查合法导语；仍只有短摘录时设为 links 或保持归档。 |

### A.4 保持归档（26）

| 归档类别 | 源名单（历史条数 / 均长） | 维持归档理由 |
|---|---|---|
| **营销/水论坛/热榜/带货（11 源）** | `OpenAI Developer Community · Latest` (131/2489 客服工单)、`Google Trends · 美国` (1337/28 热搜条目)、`B站全站热门` (291/0 泛娱乐)、`cnbeta.com.tw` (93/127 搬运短讯)、`ithome.com` (166/821 公关通稿/出货量)、`technews.tw` (181/59 极短快讯)、`The Kitchn` (33/177 带货清单)、`Budget Bytes` (7/203 重复食谱SEO)、`Shopping Design` (9/68 品牌营销稿)、`TechCrunch` (64/135 融资公关快讯)、`The Verge` (104/2194 混杂黑五带货) | 高频短浅、公关/带货味重或纯工单/热搜，严重拉低整体阅读品味 |
| **冷门/短通稿与机构公报（12 源）** | `BBC World` (79/118)、`theguardian.com` World (191/650)、`NPR · All Things Considered` (52/169)、`德国之声 · 中文` (41/98)、`联合国新闻 · 中文` (9/105)、`BBC · Science & Environment` (33/104)、`BBC Tech` (26/107)、`ecb.europa.eu` (10/0)、`federalreserve.gov` (12/103)、`who.int` (1/5400)、`earthquake.usgs.gov` (8/149)、`ifanr.com` (17/73) | 日常新闻通稿、央行/世卫公告或地震告警流，缺乏好奇心与深度叙事 |
| **混合噪声/偏娱乐（3 源）** | `Boing Boing` (37/420 混杂导购水帖)、`Creative Boom` (12/203 偏广告营销业稿)、`YouTube · Linus Tech Tips` (16/1168 偏硬件娱乐秀) | 与核心阅读气质偏离；LTT 若用户需要可手动订阅，不占默认池 |

### A.5 维护默认编辑分布

| `source_group` | 中文频道名 | 内容气质 | 冷启动首页目标占比 |
|---|---|---|---:|
| `ai-frontier` | 前沿 AI 与智能体 | 模型突破、一线实践、开源推理（隔离 nightly 版本日志） | 16% |
| `dev-craft` | 工程、开源与造物 | 系统底层、独立开发、硬件/Homelab、手工造物 | 14% |
| `science-wonder` | 科学、数学与奇观 | 物理/生物/太空/数学之美、数据可视化、反直觉科学 | 15% |
| `design-visual` | 设计、建筑与视觉 | 建筑/摄影/Blender/工业设计/公共领域艺术 | 13% |
| `humanities-essays` | 人文、历史与长文 | 深度随笔、调查报道、历史、哲学、跨文化叙事 | 15% |
| `tech-society` | 科技社会与商业 | 科技深度评论、产业链、互联网文化、隐私与数字权利 | 10% |
| `life-craft` | 生活、器物与旅行 | 烹饪工艺、独自旅行、家居改造、BuyItForLife 器物 | 10% |
| `culture-pulse` | 影音、游戏与热议 | 纪录片、影评/音乐、播客、游戏文化（IGN 等归此）、社会热议 | 7% |

类型权重建议：deep_essay 30、indie_blog 28、curated_digest 27、visual_story 23、community_thread 22、news_brief 14。release_catalog 进入 updates 或 catalog。频率先验建议取类型权重除以 `log2(2 + max(0, 近14天日均发文数 − 1))`。优先保留有上下文的专家回复和有出处的人工索引。营销搬运、招聘和版本预告移出默认主阅读流。

## 附录 B：分配社媒来源与候选端点

### B.1 分配 109 个 X 账号

17 个复用现有或候选恢复的来源，34 个查找官方免费 Feed，39 个进入复合查询，19 个排除。另有 5 个增量账号进入复合查询。分流代表编辑计划；端点启用和购买分别执行第 4 节的准入步骤。

**17 个已有替代：** `@simonw`（Simon Willison Weblog）、`@openai`（OpenAI News）、`@googledeepmind`（DeepMind Blog）、`@arstechnica`（Ars Technica）、`@mkbhd`（YT MKBHD）、`@linustech`（YT LTT 归档库可按需启）、`@nasa`（NASA）、`@nature`（Nature）、`@sciencemagazine`（Science）、`@quantamagazine`（Quanta）、`@aeonmag`（Aeon，实测已停止更新 X）、`@propublica`（ProPublica）、`@publicdomainrev`（Public Domain Review）、`@colossal`（Colossal）、`@golang`（go.dev）、`@rustlang`（blog.rust-lang.org）、`@arxiv`（rss.arxiv.org）。

**34 个候选替代：**
- **人文与长文（6）：** `@newyorker`、`@theatlantic`、`@nybooks`、`@lareviewofbooks`、`@longreads`、`@historytoday`
- **设计与视觉（6）：** `@archdaily`、`@dezeen`、`@designmilk`、`@itsnicethat`、`@creativebloq`、`@pentagram`
- **工程与独立博客（11）：** `@martinfowler`、`@b0rk`（jvns.ca）、`@gergelyorosz`（Pragmatic Engineer）、`@brendangregg`、`@mitchellh`、`@antirez`、`@dhh`（world.hey.com）、`@kentbeck`、`@kentcdodds`、`@freecodecamp`、`@langchain`
- **科学、医药与科技（6）：** `@erictopol`（Ground Truths）、`@seanmcarroll`、`@semianalysis_`、`@nejm`、`@biorxivpreprint`、`@9to5mac`
- **影像与生活（5）：** `@dave2d`（YouTube）、`@seriouseats`（实测 X 已停更）、`@ricksteves`、`@theminimalists`、`@thepointsguy`

**五组复合查询。** 下表字节数只含表内 ASCII 文本。执行前由连接器校验含时间条件的最终查询。G2 保留回复；G3 保留转发，以覆盖专家回复和一手索引。

| 组 | 领域 | 账号数 | 原始字节 | 查询 |
|---|---|---:|---:|---|
| `X-G1-AI-Labs` | `ai-frontier` | 7 | 153 B | `(from:anthropicai OR from:deepseek_ai OR from:alibaba_qwen OR from:kimi_moonshot OR from:aiatmeta OR from:minimax_ai OR from:clementdelangue) -is:retweet` |
| `X-G2-AI-Founders` | `ai-frontier` | 9 | 175 B | `(from:karpathy OR from:sama OR from:demishassabis OR from:jeffdean OR from:_jasonwei OR from:tri_dao OR from:polynoamial OR from:soumithchintala OR from:andrewyng) -is:retweet` |
| `X-G3-AI-Indexes` | `ai-frontier` | 8 | 145 B | `(from:_akhaliq OR from:drjimfan OR from:dair_ai OR from:arankomatsuzaki OR from:tom_doerr OR from:akshay_pachaar OR from:_avichawla OR from:swyx)` |
| `X-G4-Science-Tech` | `science-wonder` / `tech-society` | 9 | 182 B | `(from:ylecun OR from:chrmanning OR from:segal_eran OR from:askalphaxiv OR from:leanprover OR from:stevenstrogatz OR from:aliceyting OR from:markgurman OR from:mingchikuo) -is:retweet` |
| `X-G5-Eng-Culture` | `dev-craft` / `humanities-essays` / `design-visual` / `life-craft` | 11 | 224 B | `(from:copyconstruct OR from:ashishps_1 OR from:mishaalrahman OR from:nntaleb OR from:praisethecamera OR from:brianferoldi OR from:nneka_eze OR from:levelsio OR from:patio11 OR from:culturaltutor OR from:visakanv) -is:retweet` |

**19 个排除账号及原盘点依据：**
- **低互动/边缘/搬运 AI 与工程号（12）：** `@ifm_ai`（相关 27%）、`@openbmb`（中位赞 1）、`@giffmana`（中位赞 6）、`@liyana_coder`（中位赞 25, 67% RT）、`@mojunel`（中位赞 31）、`@solst1ne`（中位赞 38）、`@dr_cintas`（中位赞 26）、`@amitiitbhu`（中位赞 34）、`@amitsha77280075`（中位赞 65）、`@dailydoseofds_`（中位赞 76 搬运）、`@devopscube`（中位赞 53）、`@piotr_minkowski`（中位赞 58）。
- **无外链搬运/品牌营销/低赞生活号（7）：** `@nanotechnoworld`（无链接/62赞）、`@scienceisnew`（无链接/55赞）、`@shiningscience`（无链接/60赞）、`@jaydwivedi_`（搬运/84赞）、`@xiaomi`（品牌营销号）、`@ramit`（中位赞 2）、`@thekitchn`（带货号，Web 端同步维持归档）。

### B.2 分开 Reddit 阅读与研究

以原 67 板块清单为起点。按原生社区标识去重。阅读轨目标为 60–80 个板块。以下 20 个是补充候选：

| 类型 | 社区 |
|---|---|
| **人类故事与深度思辨（4）** | `r/HobbyDrama`、`r/AskHistorians`、`r/DepthHub`、`r/ChangeMyView` |
| **好奇心、冷知识与热点解惑（4）** | `r/TodayILearned`、`r/ExplainLikeImFive`、`r/AskScience`、`r/OutOfTheLoop` |
| **好玩工具、数据与视觉奇观（7）** | `r/InternetIsBeautiful`、`r/DataIsBeautiful`、`r/MapPorn`、`r/ArtisanVideos`、`r/DesignPorn`、`r/UrbanPlanning`、`r/CozyPlaces` |
| **独立创造与生活品味（5）** | `r/SideProject`、`r/TrueFilm`、`r/books`、`r/Coffee`、`r/boardgames` |

阅读轨起始参数：每 6–12 小时试读一次，每页 25 帖。已授权评论补采最多选择每板块当日 5 帖，每帖最多 25 条评论。先选已知评论数 ≥10 的帖子。按规模试用本地筛选阈值（点赞 / 评论数 / 评论分数）：大板块 150/15/15，中型板块 40/8/8，小众板块 15/5/5。指标缺失时保留缺测状态。AskHistorians 等有未决回执的源继续按原状态管理。

### B.3 分批核验扩容候选

Web/RSS 的编辑目标为 160 个以上活跃源。记录探测日期、实际端点和最近可用条目。按领域缺口分批接入。

**英文杂志、独立博客与数据叙事：**

| 来源 | 领域 | 类型 |
|---|---|---|
| **The Pudding** | `design-visual` | `visual_story` |
| **Experimental History** (Adam Mastroianni) | `science-wonder` | `indie_blog` |
| **Works in Progress** | `science-wonder` | `deep_essay` |
| **Construction Physics** (Brian Potter) | `dev-craft` | `indie_blog` |
| **Astral Codex Ten** (Scott Alexander) | `humanities-essays` | `indie_blog` |
| **Marginal Revolution** (Tyler Cowen) | `tech-society` | `curated_digest` |
| **Rest of World** | `tech-society` | `deep_essay` |
| **Noema Magazine** / **Nautilus** / **Asterisk Magazine** | `humanities-essays` / `science-wonder` | `deep_essay` |
| **Escaping Flatland** (Henrik Karlsson) / **Dynomight** | `humanities-essays` | `indie_blog` |
| **Waxy.org** / **Messy Nessy Chic** / **50 Watts** | `culture-pulse` / `design-visual` | `curated_digest` |
| **One Useful Thing** (Ethan Mollick) / **Paul Graham** / **Derek Sivers** | `ai-frontier` / `humanities-essays` | `indie_blog` |
| **Benedict Evans** / **Citation Needed** (`molly0xfff`) | `tech-society` | `indie_blog` |
| **Bear Blog Discovery** & **Kagi Small Web** 精选子集 | 全领域（惊喜位池） | `indie_blog` |

**中文来源与播客：**

| 类别 | 来源 |
|---|---|
| **中文深度媒体与工具发现** | `少数派 sspai`、`机核 GCORES`（文化/历史/设计长文）、`小众软件 Appinn`、`潮流周刊 Tw93` |
| **中文高质独立博客** | `云风的 BLOG`、`张鑫旭 - 鑫空间 - 鑫生活`、`Matrix67（顾森）` + 从 `chinese-independent-blogs` / **博友圈** 精选 15–20 个稳定更新的真人博客（技术/旅行/摄影/阅读） |
| **中文顶级播客 RSS** | 《故事FM》（亲历者口述真实人生）、《忽左忽右》（历史文化考据）、《声东击西》（跨文化科技社会）、《随机波动》（文化思辨）、《博物志》（博物馆与奇物） |
| **英文顶级播客 RSS** | `99% Invisible`（城市与日常物品背后的隐藏设计）、`Radiolab`（科学奇闻叙事）、`Dwarkesh Podcast`（深度对谈）、`Acquired`（商业史诗） |

**开放社区：** HN 主榜建议用 `points=100`，Show HN 用 30，Ask HN 用 50。独立过滤招聘。其他候选为 Tildes、MetaFilter。Bluesky 先核验账号，如 `@simonwillison.net`、`@b0rk.jvns.ca`、`@quantamagazine.bsky.social`、`@publicdomainrev.bsky.social`、`@kottke.org`、`@404media.co`、`@propublica.org` 和 `@arstechnica.com`。RS3 再核验 Science、SciArt、Artists: Trending、BookSky、AcademicSky 的实际 Feed URI。入库前验证返回结构。

## 附录 C：保留原始需求

### A.1 第一段原始提示词（`2026-12-08 13:45`，附 `x-review.html`、`reddit-review.html`、`信息源名单.xlsx`）

> 目前我已经跑通了整个后端，目前正在推进前端的开发，rf1的开发给了我一点启示，我需要多样化多元化的信息监测获取，目前我的后端有一个29subreddit定期爬取但是我还不知道稳定性和持续性如何，能否做到每天爬取新的高质量内容入库，另外我也许到调整rss来源，目前rss爬取的信息一方面比较片面不够全面首页推送的全是游戏内容或者一些airelease，我需要优化整个信息源，另一方面内容也不够优质，没办法引起人们的兴趣，我需要真正吸引人的内容，让人看到我示例的内容之后更想主动利用产品去探索更多有意思有趣的东西，而不全是一些硬核的东西，还有就是信息流的推送，必须要广泛一些要灵活开放而不是像现在这样有点死，我说的有点泛，你能理解我的意思就好，我给你的信息源名单和html都不够全面，我不仅要监测这些，更要检测更多有意思有趣有热度的高中了内容，我后续可以在阅读/信息流这里分的更细，目前是社媒和rss分开。我这里的一些需求一部分已经在后端有相关优化实现，一部分规划在rf后续，但还有很大一部分是缺失的，进入服务器，根据当前状态，参考借鉴相关信息流/高质量推送/爬取/多元信息有意思有趣有人性!!有品味的平台/实践/工程/算法，设计一个文档r source&show开发阶段，我会和前端开发并行

### A.2 第二段原始提示词（`2026-12-08 14:20`，需求收敛与规范重构要求）

> 一，11.23我移除了一部分批量源主要是有一些中英文的营销论坛(内容简短低质量没有深度，还有一些冷门新闻事件报道类的，这些既不能吸引人的兴趣也没有意思，那可能就是过激了，深度筛选，把最后恢复名单写进md里面，同时也需要更好推荐算法，ign游戏相关的不用移除，但是我要保证我的rss信息流是多元全面平均，不会在前端失衡)二，要在文档里写明到底是采集的代码/算法/程序异步问题，还是其他问题，必须要想办法做出长期稳定定时采集的能力，可以重构/使用优秀开源算法 三，社媒统一开启走免费rss，然后不可替代转为复合查询，然后用ste100语言重构文档，禁止幻觉/漂移/丢失核心重要判断和细节，明确需求
