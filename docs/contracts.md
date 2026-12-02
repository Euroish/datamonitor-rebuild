# 数据与 API 契约

完整端点和参数以 `GET /v1/openapi.json`、实际路由注册及 [TypeBox 契约](../packages/contracts/src/) 为准。`npm run check:openapi` 验证注册与鉴权；本文只补 schema 不能表达的语义，不手抄全量路由清册。现有研究任务状态与独立结果读取已经实现；新增范围准备、结果变体、本机工作集等仍属[拟议契约](plans/analysis-and-client-contract.md#4-新客户端如何使用-api)，须实际发布后才能调用。当前能力/验证看[状态页](status.md)，不能把设计示例当已实现接口。

## 1. 内容、来源与时间

- 平台是 Reddit、X、Bluesky、Web；同平台可以有多个供应商。采集来源 `collection_source` 的身份是 `(platform_id, primary_provider, content_kind, target)`，创建后 `deliveryMode` 不变。`usageDomain` 是管理工作区，`feedLane` 是分发政策；省略可选字段的 PATCH 保留原值。
- 内容按 `(source_id, kind, external_id)` 去重。`content.source_id` 指平台命名空间表 `source`，**不是** `collection_source.id`：多个关键词或供应商命中同一帖可以共享同一条内容，但归属仍分别存到 `content_discovery`。外部 ID 为字符串；版本按照观测时间、采集时间及证据键比较。同版本冲突拒绝，旧数据不能使已删除内容复活。`textState` 区分正文完整度，摘要不冒充全文。
- 观测按内容、来源、供应商和证据键唯一；同载荷重放不更新，同键异值拒绝。发布时间、源端观测时间、采集时间分别记录，未知不填造。
- 批次型项目只读启用且已授权的批次。Viewer 只能看共享或本人批次；查询在同一个 discovery 上求批次、来源范围和过滤条件的交集。

## 2. 认证与授权

- Owner/Admin/Viewer 是浏览器角色，Machine Key 是受 scope 与来源约束的调用方。只读内容映射 `read`，导出用 `export`；账户、后台、配额、凭证管理、个人工作区和信息流行为写入拒绝 Machine Key。
- 浏览器写请求校验同源；登录/注册用同源 JSON。浏览器会话支持单独撤销、全部退出，退出浏览器不撤销 Machine Key。记住登录、空闲和绝对有效期按对应角色策略执行。
- 邮件挑战单次有效。启用 MFA 后登录 `202` 提示完成认证，完成前不签发会话。敏感写要求配置生效时近期 TOTP；恢复码不能代替 TOTP step-up。

## 3. 采集、检索与导出

- `/v1/sources/:id/collect` 和 `/ingest` 用 `Idempotency-Key`；同源同键同体复用回执，异体返回 `409`。摄入每批 `1..100` 条、解压后不超过 1 MiB。受限机器摄入还必须绑定来源。已知付费 Run 只读原 Run；配置的切备并不是任意失败均可重试。
- 付费 `unknown` 阻断来源并占用远端槽，不能凭确认潜在费用直接重试或解封。浏览器管理员按 `admin_mfa` 策略调用 `POST /v1/source-jobs/:id/reconcile`，核对确属该任务的 Run 后提交 `{ "runId": "…", "verifiedRunBelongsToJob": true }`，只续读该 Run；或确认远端已终止后提交 `{ "confirmedRemoteTerminal": true }`，适用于无 Run 的未决启动及本地 failed/cancelled、已知 Run 仍为 running 的回执。完整供应商账户 Run 列表确认没有创建对应 Run 时可提交 `{ "confirmedRemoteRunAbsent": true }`，但只接受本次派发的本地 provider 调用已结束并持久记录的无 Run 未决启动；lease 过期、取消或进程重启本身不是该证明，旧回执没有这一记录时不能走此路径。本地调用结束不证明远端请求不会延迟生效，管理员还须独立确认供应商侧处理已结束及列表完整。确认终态或不存在均保留回执，需要新采集时须另建任务并重新授权和预算。
- 关键词样本和基础分析无需项目：用同一筛选和 `from`/`to` 调用 `/v1/content` 与 `/v1/content/facets`。研究采集先调用 `/v1/research/collection-plans/preview` 查看可见存量、字段权限和费用；用户确认后才调用 `…/collect`，并用同一 `Idempotency-Key` 重试确认。预览如有 `matchedSource.id`，提交应传该值作为 `sourceId`。两步都可省略 `projectId`；此时产物是发起人名下的私有批次，不隐式建项目。提交与 Worker 派发重验授权和预算；套餐不开通手动采集不影响存量读取。全站社媒上限当前为每日 20,000 资源预留单位，不等同独立内容数。
- 内容列表以 keyset 翻页，游标与 scope 签名绑定，范围变更返回 `409 cursor_scope_changed`。检索、分面及线程只读库内内容，在授权范围内执行；线程缺父节点标 `contextMissing`，不把采样评论当完整线程。
- 导出采用单槽并发（忙时 `429`），按相同对象权限和导出资格授权。JSON 的 `complete` 表示写完整；CSV 处理公式前缀。缺少 `complete` 的 JSON 流不能视为成功。

## 4. 信息流与长期监测

- `GET /v1/open/topics` 列出已上架的公开主题，默认最近 7 天，`limit` 最多 30，`nextAfter` 用于目录翻页。`GET /v1/open/topics/:slug` 同一次数据库读取返回主题、样本数、UTC 日桶、社区及证据页；`from`、`to` 必须同时提供，左闭右开、最多 90 天，默认最近 7 天。时间按发布时间优先、获准来源首次发现兜底，按 canonical 帖子去重，不含评论。无样本日桶省略，不代表零覆盖；社区最多返回 100 项并标明截断，未知或未获准社区为 `null`。覆盖始终是存量样本、完整性未知，附来源状态、最后成功、当前样本最近记录发现时间和读取时间。
- `query` 只匹配完整可公开标题，`community` 只匹配获准公开的社区；无权字段不参与搜索和分组。标题过长或搜索投影缺失时不展示、不匹配标题；为防历史投影中的 HTML 命中隐藏内容，含 `<` 或 `&` 的标题可以展示净文本但暂不参与搜索。摘要、链接和社区按来源的字段授权分别返回，正文、作者、媒体、评论和互动指标不返回。跨来源 canonical 只有全部发现来源都在主题当前获准范围、每个来源有 provider 观测且所有观测的 provider 均获准、没有当前或已丢弃的私有批次时才进入；有批次记录的来源还需要有效共享批次。备用或刷新 provider 不随主 provider 自动获准。保守排除不能证明字段来源的内容，不将共享自动当公开授权。首次响应提供的绝对窗口必须在后续请求与 `nextCursor` 一起传回；筛选变化返回 `409 cursor_scope_changed`。每页重读当前授权，撤权或删除后旧链接/游标不能恢复数据；已登录浏览器与访客口径相同，Machine Key 不访问此入口。
- 主题配置与安全撤下见 [R Open](plans/r-open.md#31-受控配置与撤权)。普通匿名内容、Feed、Stories 和 AI 公告更新不再返回被 `monitor_only` 或开放主题来源发现的 canonical 内容；已登录的原内容入口仍沿用既有账号权限。`POST /v1/workspace/queries` 可传 `{name, openTopic: {slug, from, to, query?, community?}}` 保存条件，存储为 `kind: "open_topic"`；打开时仍需请求公开主题并重验授权。收藏复用既有工作区权限。所有公开主题读取只查库，不采集、不补采、不调用外部模型；`publicRead` 未开启时仍需登录。

- Stories、Stories 洞察、Feed 和 Hot 都接受 `channelScope=info|social|all`：`info` 只选 Web，`social` 只选 Reddit/X/Bluesky；与 `platform` 取交集。Stories 的 `includeTrends` 不属于 Feed/Hot 契约。匿名流不使用个人状态；展示层只读取已采评论。独立信源数是当前候选证据，火花线来自真实观测，允许缺测。
- `GET /v1/content/stories/insights` 在当前窗口的洞察尚未算出时返回 `202`、`{ "status": "pending", "retryAfterMs": 1000 }` 和 `Retry-After`；客户端按相同筛选重试，完成后返回 `200`。Stories 的 `topicId` 下钻也遵循同一约定，普通 Stories 不等待洞察。洞察使用 30 秒窗口锚点；每次读取重新检查当前可见内容，来源或权限变化后不会复用旧输入的结果。
- 曝光和行为按用户与内容记录，收藏/有用事件按语义幂等；`accepted` 返回实际接受数。个性化状态不能泄漏到其他账户或公共缓存。
- 监测支持关键词、作者组和社区包。`POST /v1/intelligence/monitors/preview` 使用与创建相同的配置和来源规范化，只读返回来源、采样排序、过滤方式、调度资源估算和当前阻塞原因，不建源、排队或扣费；预览不是授权或价格承诺。新监测默认 `new`，显式 `top`/`hot` 是热门样本。关键词监测仅在显式设置 `redditKeywordScope: "subreddits"` 时按词 × 板块生成 Reddit 查询（最多 20 条）；未设置时 `subreddits` 不改变原有全站范围。按词统计基于对应来源的发现证据，同一帖子可以命中多个词，样本份额不是全网覆盖。
- 监测 `overview` 和 `posts` 支持传同一组 `from`、`to`（ISO 时间，左闭右开，跨度不超过 90 天），与滚动 `days` 互斥。前端可用概览返回的 `window.from`、`window.to` 下钻帖子；`window.previousFrom` 是同长度前一窗口的起点，不表示上期覆盖已确认。时间以发布时间优先、首次发现时间兜底。概览标明新鲜度、样本数和缺测；当前采集证据不能证明上期完整覆盖，环比和上期值返回 `unknown`/`null`。
- 修改用 `revision`。普通浏览器只访问本人监测器；管理员可跨账号处理，机器只访问本账号；来源受限的 Key 只访问已启用且全部所用来源均在其范围内的监测。创建监测要求浏览器。传 `enabled: false` 可只保存关注，不要求自动调度资格、不新建采集来源、不扣预算；只关联已有的同配置来源。启用监测时才补齐来源并检查查看者的自动调度套餐、来源和周期策略；查看者省略周期时取 6 小时与套餐最短周期中的较长者。停用后监测自身不得发起新采集，历史幂等结果仍可只读；单次补采可走独立的研究采集确认入口。新监测的 `scheduleMode: "per_source"` 按来源独立计费和安排周期；旧监测保留原有每监测周期，除非显式选择该模式或板块关键词范围。
- 多监测共用托管来源时使用最短启用周期；无启用引用时停止调度并撤未发起任务，不清除来源和历史。定时、手动和自动水合共享预算；`estimate` 的 `estimatedMaxItems` 是用户/监测资源预扣上界，`estimatedSystemResources` 是系统预留上界，均不是保证返回的内容条数；各来源另列请求和阻塞。社区自动补采基于已观测 P80 并仅抓受限 Top 评论。手动与自动补评论共用活动去重，同帖存在活动任务或待对账的付费 Run 时返回冲突或等待；已知 Run 续读，未知扣费不重放。手动补采可使用来源配置的可用评论供给，Red 单次最多 50 条，超限不会静默截断。手动回填不推进定时扫描游标；带时间窗的搜索或回填可能受排序/截断影响，不能声明完整覆盖。
- 分析和导出以可见样本与真实观测为准；声量、分位数、GEO 和互动率均不得外推为全网结论。L1/L2 以授权项目范围计算；`batchIds` 省略与显式 `[]` 不同，后者是空选，不回退到全部批次。L3 提交返回 `202` 和任务 ID，之后读取结果、证据或显式取消；当前进程重启恢复不是已实现的保证。
- `POST /v1/projects/:id/research/discovery` 是无需预设品类、对象或属性的浏览器只读探索；请求 `{}` 即分析当前项目中有权读取的默认范围，也可指定 `scope`。复用授权和分层样本（最多 600 条、2 MiB 输入、100,000 条范围），返回最多 20 个词和 10 个相邻词对的去重内容数、出现次数、样本比例、平台分布、已知作者/显式线程集中度和原句证据。分母是样本中标题或正文投影非空的内容；每条内容先标题后正文最多处理 240 个词，返回达到上限和无可识别词的内容数。主要支持中英文，其他语言、名称和单字可能漏检；词形合并、停用词和分词会使词对不必在原文紧邻。结果是探索线索，不是自动识别的实体、需求、情感或事实结论。状态区分 `empty_scope`、`no_text`、`no_recognized_tokens` 与 `ready`。可用返回的词或词对和 `expectedFingerprint` 在 `evidence` 中指定 `kind`、`key`、`offset`、`limit`（最多 20）分页；证据为实际参与样本的原始句子，含字段投影 SHA-256 和 UTF-16 偏移。快照不一致返回 `409`，无效词项返回 `422`；结果不缓存，发布前重验会话、范围和输入，不触发采集或外发。
- `POST /v1/intelligence/monitors/:id/research/discovery` 把同一探索接到已有监测，浏览器提交 `{}` 即可分析该监测来源中当前可读的已存内容；不要求或创建项目、不启动采集、不扣采集费、不向外发送正文。普通用户只能访问本人监测，内容再按当前来源许可和既有内容可见性规则过滤（他人的私人批次不可读）；管理员沿用监测域的访问规则，Machine Key 和访客不可调用。响应给 `monitorId`，采样、线索、状态、指纹和分页规则与项目探索相同，按 canonical 内容去重，包含可读的 pull 和 push 来源。默认是全部可读存量而非概览默认的 14 天；前端从监测概览进入时可把 `window.from` 和 `window.to` 放进 `scope`，默认时间依据 `published_at_or_first_seen` 与监测概览一致（发布时间为空时用首次发现时间），也可显式选择 `published` 或 `collected`。窗口为左闭右开；两端可单独省略，但范围超过 100,000 条仍需缩小。概览与探索的内容类型、采样和读取时点可能不同，不承诺其计数相等。可选来源、目标、平台、类型、社区、语言及信号筛选；`sourceIds` 与 `targetKeys` 不可同时指定，不支持选择批次或线程去重。发布前重验会话、监测归属、来源与可读成员；结果不保存，权限/输入变化时重新运行。
- `POST /v1/projects/:id/research/mention-matrix` 是浏览器同步只读分析：请求 `scope`、`objects` 和 `attributes`，后两者分别提供 `label` 与字面 `aliases`。结果是同一原文句子内、相距不超过 400 个 UTF-16 单元的对象—属性共现**候选**，不是需求、情感、事实支持或产品优劣；别名有歧义时标记，否定和反例保留原句供人工判断。内容按 canonical ID 去重，平台内时间/互动分层最多选择 600 条，输入估算上限 2 MiB；范围超过 100,000 条返回 `422`，需缩小筛选。样本、分层、实际成员和时间、正文截断、未知作者/线程及每格默认最多四条证据均随结果返回；`sampleSharePct` 的分母是样本中标题或正文投影非空的内容数；`shareOfObjectMentionsPct` 的分母是样本中任一投影提到该对象的内容数，分子仍是同句共现数。对象可重叠，标记相同别名的歧义和同文多对象计数；检测到相关别名歧义时 `comparisons` 不给领先对象，其他歧义仍可能存在。两个及以上对象可用时只比较样本内共现比例，不代表产品好坏或统计显著；比较按精确分数，显示百分比四舍五入到两位，小数显示相同不一定真实并列。敏感性对照从每个对象的分子和分母同时去掉其最大已知作者或显式线程；并列最大时返回所有单组排除结果的范围，未知身份保留，零分母为 `null`。可在同一请求附加 `evidence`，指定对象/属性标签、`offset`、`limit` 和首次结果的 `expectedFingerprint`，对实际样本中的该格证据分页；输入或成员变化时返回 `409`，不能用全库搜索替代原结果。证据偏移是对应字段投影的 UTF-16 半开区间，哈希对应计算时投影，不可直接套用译文或已修改正文。结果不缓存，计算后重验会话、范围及输入；变化则拒绝整份结果。
- `POST /v1/intelligence/monitors/:id/research/mention-matrix` 将相同候选矩阵接入已有监测，无需创建项目。请求必填 `objects`、`attributes`，可省略 `scope`；响应以 `monitorId` 标识来源。监测权限、来源与批次可见性、时间基准、可选筛选、采样和发布前重验与上面的监测探索一致；支持相同的证据分页和用户判断。范围解析与取样在共享 CPU 准入之后，队列繁忙返回 `503` 和 `Retry-After`。仅限登录浏览器，不是 R Open 匿名接口，不创建任务，也不触发采集或外发。
- 同一分析请求可选 `review`：提交 `claim`、首次结果的 `expectedFingerprint` 和至多 100 条 `{objectLabel, attributeLabel, verdict, reference}`。`verdict` 为 `supports|contradicts|uncertain|irrelevant`；`reference` 由结果中证据的 `contentId`、`field`、`projectionSha256`、`objectMatch` 与 `attributeMatch` 的起止偏移组成（分别填入 `objectStart`/`objectEnd`、`attributeStart`/`attributeEnd`）。后端重算并逐条核对样本、候选格、投影及偏移；指纹过期返回 `409`，无效或重复引用返回 `422`。响应按格返回用户提交的判断、原文证据和未判断数，`unreviewedCandidateCount` 是内容—候选格对数，同一内容可计入多个格。判断与论点均为用户输入，系统只验证来源与定位，**不证明判断正确，也不自动识别支持或反例**；未判断候选不等于反例或无证据。此结果不保存，`reviewFingerprint` 标识当前用户及输入而非签名或审核记录，后续请求需重新提交。
