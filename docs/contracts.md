# 数据与 API 契约

**本页记录主线接口语义。** 客户端经同源 `/api/v1` 访问服务端 `/v1`。结构以 [TypeBox](../packages/contracts/src/)、注册路由和 `/v1/openapi.json` 为准。部署见[状态](status.md)。提案见[交付计划](plans/product.md)。

## 分析运行与证据

- 分析运行入口使用 browserOnly。GET /analytics/modules 返回七模块 schema、方法版本与预算。POST /analytics/runs 接收 Scope、modules、coverage、sampling 和可选 inputSnapshotId，要求 Idempotency-Key。
- GET /analytics/runs、/:id、/:id/results 提供主体列表、逐模块状态与结果。POST /:id/cancel 保留成功模块；POST /:id/retry 选择失败或取消模块，复用冻结输入。状态支持 partial。
- 模块为 trends、facets、topics、sentiment、pain_points、comparison、evidence。统计覆盖完整 Scope；文本返回覆盖模式、完整总体与实际输入数。all 使用所有获准匹配记录及完整正文，topics/sentiment/pain_points/evidence 消费同一冻结清单。
- pain_points.clusters 先在同一意图内按词项相似度聚类，配置本地 MiniLM 后可继续合并语义接近的痛点。semantic.status 区分 complete、not_needed、disabled、memory、timeout 和 unavailable。返回簇 ID、标签、原始和去重内容数、作者、社区、词项与 MMR 代表句。minClusterSize 约束簇内去重内容数。groupByCommunity 开启时按平台社区分组。expectation、constraint、alternative 返回原句 TextReference 或 null。
- sentiment.stance 根据目标分句的词项判断立场（target_clause_lexicon），比较句还可按比较方向分别给两个目标评分（target_comparison）。同一内容同一目标兼有正负立场时标为 mixed。证据引用包含 runId、resultId、moduleId、nodeId。GET /analytics/evidence 的 ref 参数使用该对象的 JSON 字符串。
- 普通运行的 ref 可附 `snapshotId`，其值须等于结果的 `inputSnapshotId`（复用冻结输入时可能与 runId 不同）。预计算引用应原样回传模块签发的 `evidenceRefs` 或统计节点的 `evidenceRef`。深度分析使用 `<scopeKey>:<7|30|90>` 与结果 UUID，统计节点使用 `overview:<token>` 与 `statistics`。不要用顶层 overview 快照替换模块快照。
- GET /analytics/runs/:id/export?format=json|markdown 流式导出所选结果与冻结原文，末尾保留完整标记。证据读重验权限与投影，并返回获准父上下文和已存高分评论。
- POST /analytics/query 支持 execution=async；auto 的派生过滤交给 Worker。instant 在特征缺失时返回 feature_pending。classificationVersion 为 bilingual-clauses-need-v1。
- 主题使用 scikit-learn 1.7.2。numTopics=2..12、maxVocab=50..1500、phraseLength=1..3；solver 回执包含实际迭代、收敛与请求上界。
- 新建 `/analytics/runs` 默认 coverage=all，完整清单无记录数采样上限；按 500 条分块水合，输入预算 64MiB、单文档 256KiB，超限显式失败 `all_input_budget_exceeded`。sampled 须显式选择，默认 5k、可选 20..20k、16MiB，正文投影前 4,000 字符；sampling 参数要求 coverage=sampled。all 的 Boolean 文本条件读取完整存储正文；主题遍历完整文本，maxVocab=1500 是词表上限。模块返回 mode/totalScopedCount/selectedCount/fullText/complete；all 证据 total 为完整节点总体、coverage=complete_scope，limit 只控制当前页。inputSnapshotId 固定 Scope、覆盖和抽样；已有 SQL 结果保留原 asOf，更换 SQL 参数时使用版本相同的存量。

## 范围与即时查询

- 研究任务增加 failureCode。发布前锁外重验；状态仅验证到期与范围授权，结果和证据读重验输入。
- Scope 定义位于 packages/contracts/src/analytics-scope.ts。统一授权全库、baseline30、monitor/project、来源/批次、社区、平台、作者、Boolean 表达式及 UTC 窗口。显式空数组为空选。
- POST /v1/analytics/query 使用 browserOnly。接受 Scope、dimensions、metrics=['count']、limit 和 execution=auto/instant/async。即时结果返回 scopeKey、resolvedScope、绝对 window、snapshotAt、版本、精确计数和分面。当前 dimensions 支持 platform/community/kind/language/author/domain。
- Scope 预设为 7d/30d/90d；instant 与 sampled 自定义跨度最多 90 天。异步 all 的明确绝对窗可从 Reddit 建站日 2005-06-23 起，要求 community、batchIds、sourceIds、monitorIds 或 projectId 至少一个范围；community 可与 kinds 交集，已购 batchIds 同样支持长窗。Boolean 表达式最多 64 叶节点、8 层。
- 本人浏览器可通过 `/content`、`/content/facets` 的 `researchId` 或 `/analytics/query`、`/analytics/runs` 的 `scope.researchId` 读取研究内全部获准、未丢弃的批次，不受历史列表分页限制。按同来源发现取批次交集、按内容去重；与 `batchIds` 等筛选同时传入时均须匹配。未知或他人的研究返回空范围。`/content` 不传日期时不裁剪历史；显式 `batchIds` 的限制不变（内容 100、分析 200）。
- 内容检索和分面共用 Boolean、作者、域名、独立原生指标及时间谓词。collected 采用获准 discovery 的首次发现时间。
- 情绪/意图过滤要求 classificationVersion。即时查询在特征缺失时返回 409 feature_pending；异步运行先补齐特征。

## 1. 内容、来源与时间

- 内容唯一键为 `(source_id,kind,external_id)`；`content.source_id` 指平台 `source`，采集来源为 `collection_source`。多个来源发现同一内容共享 canonical，分别保留 discovery、observation 和批次归属。不同 Feed 发现同一文章时，全文优先于摘要，摘要优先于标题或讨论链接占位。低质量发现保留独立来源记录，沿用原文及其发布时间。
- 来源身份为 `(platform_id,primary_provider,content_kind,target)`，deliveryMode 创建后固定。usageDomain、feedLane 当前分别承担管理域和分发用途。PATCH 省略可选字段保留原值。
- 内容版本按观测时间、采集时间和证据键比较。同版本异值拒绝，旧版本保持较新证据和删除状态。观测同键重放幂等、异值拒绝。
- 发布时间、来源观测、采集时间各自保存。`textState` 表达已存文本完整度。RSS 摘要按摘要展示。正文/线程 GET 只读已存授权内容，缺父节点返回 `contextMissing`。
- 研究时间依据为 published、collected、published_at_or_first_seen。后者使用发布时间优先、first_seen 兜底。窗口采用 UTC 半开区间 `[from,to)`。
- 批次可见性在同一 discovery 上取来源、批次和过滤交集。Viewer 读取共享或本人批次。显式空数组为空选；省略字段按该接口默认范围解析。
- 内容检索采用与范围绑定的 keyset 游标；范围变化返回 `409 cursor_scope_changed`。分面与检索使用同一授权谓词。

## 2. 认证、注册与个人数据

- 浏览器角色为 Owner/Admin/Viewer；planTier 为 Free/Pro。Machine Key 受主体、scope 和来源交集约束。账户、后台、工作区、配额、凭据及 browserOnly 写入限定浏览器。
- 只读用 `read`，导出用 `export`。浏览器写请求验证同源 JSON。会话可单独或全部撤销；浏览器退出与 Machine Key 撤销独立。
- MFA 挑战完成后签发会话；敏感写按生效策略检查近期 TOTP。恢复码用于恢复流程。认证规则保持 [核心不变量](invariants.md)。
- `GET /v1/auth/session` 返回 `publicRead/publicRegistration/turnstileSiteKey?`。界面按会话返回值显示入口，启用步骤见 [生产运行手册](plans/production-readiness.md)。
- 邮箱注册创建 `viewer/free`，验证后单独登录。start 接收 `{email,proof,invite?}`，先校验 Turnstile，再占共享两槽发信容量。忙时 `503` 且未建挑战。可处理时提交挑战并返回 `202 {accepted:true,challengeId}`，Resend 在事务外异步调用，超时 5 秒。
- 邮箱已占用、邀请无效、关闭公开注册或邮件额度不足返回同格式随机 challengeId。Turnstile 无效 `422`、供应商不可用 `503`、请求限流 `429`；响应保持邮箱枚举隔离。
- finish 接收 `{challengeId,code,password}`。code 为六位 ASCII 数字，保留前导零；15 分钟有效，最多 5 次错误。扣减提交后返回统一 `422`。正确验证码通过后检查密码并在事务外计算哈希；建号事务重新锁验挑战/邀请，提交账号、验证邮箱、密码、审计、挑战消费和邀请扣减。
- 新挑战在同事务内使旧注册挑战失效。锁序为挑战后邀请。验证码以注册专用派生密钥 HMAC 保存。全站滚动 24 小时 100 次、每邮箱 3 次、同邮箱冷却 2 分钟。找回密码和已有账号邮箱验证继续使用链接。
- 发信明文只留在进程内存/邮件；异常退出后由用户冷却期后重发。关闭注册保留邀请、恢复与现有会话。客户端 challengeId、密码、验证码只存页面内存。
- 收藏唯一现态为 workspace `content_annotation.favorite`，写入保留 note/revision。Feed events 只记录行为。冲突返回 `409`；收藏列表读 workspace。

## 3. 采集、配额与费用

### 当前实现

- Reddit 长窗口与大批量社区/关键词采集使用付费多趟扫描（[多趟检查点规划](../src/connectors/reddit/kaix-pages.ts)、[Kaix 连接器](../src/connectors/reddit/kaix-content.connector.ts)与[备用搜索渠道](../src/connectors/reddit/red-crawler.ts)）：按 `new`、`hot`、`top`（月/年/全时）正交排序与社区内高召回词片/动态 Flair 分片逐趟推进，提交阶段统一按 `commitContentBatch` 与任务批次去重截断，随后按高讨论/高赞/最新比例分批补齐评论树。
- 外置受控推送 `/v1/sources/:id/ingest` 保留给已绑定的 `external_ingest` push 来源（`Idempotency-Key` 幂等，单批 `1..100` 条且 `<= 1 MiB`）。历史首次补缺（`archive_initial`）仅补缺失 ID；若与现有内容重叠则整批 `409` 回滚，不覆盖实时来源正文、观测指标与删除墓碑。
- `/sources/:id/collect` 与 `/ingest` 用 Idempotency-Key，同源同键同体复用，异体 `409`。摄入每批 1..100 条、解压后 ≤1 MiB；受限机器摄入还须绑定来源。
- Kaix 托管社区定时追新（非关键词）沿用一次列表启动。管理员或 Owner 已批准的固定费率计划在无全局资源上限、无 `fetchPolicy.maxItems` 且采用默认调度参数时，最多取 20,000 帖，按 20,001 资源预扣；逐帖补评论的双授权计划也将新列表请求限制为 20,000 帖，不改变已有 Run 或评论续读；每 500 行续读同一 Run。旧版未指定排序的社区监测自动追新按 `new`，保留显式排序及原来源。未配置 `maxCatchupHours` 的社区允许补追至少 48 小时的调度延迟，正常轮次仍从扫描位置减重叠量开始。手动搜索按批准的请求数逐社区补查，单个社区全部重复不代表其余社区已查完。
- 浏览器用户可用 `PATCH /me/batches/:id` 修改本人独立采集成功批次的名称 `label` 和可见性 `visibility`（`private` / `shared`）。`/batches` 返回 `canManage`。`/batches` 与 `/source-jobs/recent` 支持 `mine=true`。采集表单用 `/quotas/summary?mine=true` 读取本人策略、用量和重置时间。
- `GET /sources` 为已开启调度的拉取来源返回 `automation`。状态区分仅手动、名单外、渠道停用、调度离线、来源暂停、待核对、处理中、逾期和已排期。无在途定时任务且超过到期时间 5 分钟时标记逾期。仅统计保留的定时发现任务：`lastSuccessAt` 为最近成功时间，`lastNonemptyAt` 为最近处理至少一条内容的成功时间。手动任务只更新来源级成功时间。
- `/source-jobs/recent` 对本人浏览器提交的独立 Reddit / X 搜索按用户和关键词（去首尾空白、折叠空白、忽略大小写）返回稳定 `researchId` 与 `researchKeyword`。独立 Reddit 社区（无 `query`）显示 `r/<community>`，与同名搜索分开。`collect` 和已绑定本人的 `scheduled` 任务共用规则。优先用创建时快照；历史任务仅在审批版本匹配或无审批且来源仍为初始版本时回填或回读。无法核验原目标、项目或无研究标识的任务各自单列，不按当前标签推断。机器任务不合并。
- 本人浏览器可传 `groupResearch=true`，先筛选、分组再分页。每组返回最新任务、`researchJobCount`、去重 `researchPlatforms` / `researchSourceIds`、全部未丢弃的 `researchBatchIds`（非空优先）、有效内容去重数 `researchTotalItems`、`researchActiveCount` 与最新 50 条 `researchRuns`。`purpose=collect|scheduled|research` 中 `research` 选两个平台的手动与定时 radar 任务。省略分组参数时保留逐笔回执。按任务返回窗口、最近提交时间、实际观测发布时间范围、已提交页与 datasetOffset、扫描、窗外过滤、跳过重复、超限、未变化、新增和修订。Kaix 的 bounded_sample 表示已读完供应商返回的有界样本，评论独立于帖子上限。指定 jobId 时 eligibleText 为当前批次可用有效文本条数。管理浏览器可见 charges，按单位分列已结金额和未结笔数。
- `/batches` 返回关联任务的 `jobStatus`、`from`、`to` 和本人研究的 `researchKeyword` / `researchId`。`mine=true` 也包含无所有者、绑定本人且有权读取的定时 radar 批次，不增加管理权限。`/batches` 和 `/source-jobs/recent` 均可按 `researchId` 筛选，以创建时间、ID 倒序分页，`limit` 最大 100，续页传 `offset=nextOffset`，顶层 `nextOffset=null` 为末页。
- `/batches` 逐批和 `/source-jobs/recent?groupResearch=true` 整组返回 `publishedFrom` / `publishedTo`，表示全部可用内容的 UTC 首末时间（均含，空为 null）。口径为 `published_at_or_first_seen`：缺发布时间时用范围内同来源的最早首次发现。用于半开时间窗时，末端加 1 毫秒。
- 七模块支持“存量 + 本次补采”。先用同一目标和时间窗预览；用户确认后由采集入口执行，待 job 成功，从 `GET /v1/batches?jobId=…` 取获准批次 ID。在 `POST /v1/analytics/runs` 的顶层传 `supplementBatchId` 并保持原 Scope；`scope.batchIds` 仅用于主动缩小分析总体。分析本身仅使用已提交数据，执行和重试均无爬取副作用。
- `scopeCoverage.totalScopedCount` 是快照中去重的授权总体；`supplement.matchedCount` 是该总体与补采批次的交集，`otherStoredCount` 是其余记录，`supplement.selectedCount` 是进入文本样本的补采记录数。重复发现的内容计入交集一次。`upstreamCoverage=unknown` 标明未测得全网覆盖率。省略批次时依据为 `authorized_stored`；输入快照固定批次及计数。空范围表示授权存量没有命中。
- 独立研究采集先 POST `/research/collection-plans/preview` 读存量、字段、费用和阻塞，再由用户确认 POST `…/collect`。预览对独立 X / Reddit 关键词搜索及独立 Reddit 社区返回与任务历史一致的 `researchId`，其他范围为 null。双平台按同一研究分别预览、确认、计费，按授权批次并集分析。预览返回 `estimate.requests`、`estimate.personalResources` 与收费报价 `purchase.{unit,maximum}`。确认时使用 `matchedSource.id` 作为 `sourceId`。独立任务可指定获授权的 pull 来源；项目任务仅支持研究来源。projectId 可省略，此时创建发起人的私有批次。派发重验权限与预算。
- staff 浏览器可对未注册 Reddit search/community 先只读预览：按新采购批次计算 `purchase.{unit,maximum}` 与 `estimate.requests`，返回 `requiresPreparation:true`、`executable:false`，purchase 保持无 approval；准备为唯一阻碍时 blockers/restrictions 为空，其余渠道、凭据、预算等实际阻塞保留。预览保持零建源、零采购。用户明确探索后调用 `POST /research/collection-plans/prepare-source`，提交 `{platform:'reddit'|'x',targetType:'community'|'search'|'account',targetValue}`；Reddit 支持社区/搜索，X 支持账号/搜索。仅 staff 浏览器可调用，按规范化来源身份事务锁自然幂等，无需 Idempotency-Key，返回 `{sourceId,sourceRevision}`。新来源为私有研究用途、关闭调度，已有暂停/归档来源返回 409 并保留原状态。随后按 sourceId 重新预览，核对目标、最高费用与请求数后使用现有 approve-once（继续要求 MFA、Idempotency-Key、sourceRevision、quoteId 与费用上限）。X 未匹配账号/搜索沿用已有按需 preview → collect，自动建源及私有批次，按账号及渠道额度派发。
- 预览匹配来源时，`limits` 区分个人、渠道和账户余量；账户可用额与未结预留仅管理浏览器可见。`blockersByStage` 给出受阻阶段、原因、下一动作和可重试时间。`alternatives` 提供缩减规模的候选，选中后按新参数重新预览。Web 将五分钟有效的 `quoteId` 随审批提交，创建前在锁内核对主体、来源版本、时间窗、参数、启动数、费率和最高费用；同一幂等键先复用已有任务。
- `GET /source-jobs/recent?jobId=…` 返回请求窗、批次唯一内容、有效文本和分 Run 的 `stages`。评论组重取根帖单列；批次有效文本按当前可见内容统计，新增有效文本按写入时首次插入统计。同单位费用全部结清且分母为正时返回单条成本，否则查看 `costStatus`。历史缺项保留 null。
- 任务操作按 `canPause` 和 `resumeAction` 展示。原购买方可暂停后续认领或恢复原授权；已购 Run 续读原偏移，费用未决时先对账。Kaix 样本的实际发布时间范围与追新起点分列；连续两轮相同样本且零新增时展示下次检查建议。
- 管理员和 Owner 浏览器预览已匹配的 Kaix 社区或搜索帖子时，无备用渠道、无项目的计划可返回 `purchase.approval=once`（单次）或 `batch`（多次）、`sourceRevision` 及 USD 费用上限。多次请求须原样提交评论参数及 `maximumStarts=estimate.requests`，服务端重新计算总启动数和整批价格。用户确认后，按 admin_mfa 策略 POST `/research/collection-plans/approve-once`，提交 sourceId、sourceRevision、from、to、limit、可选 queryHints、六位小数的 maximumUsd 字符串及 Idempotency-Key。事务创建与任务同 ID 的一次性采购批次。任务结果默认私有。派发时重查管理员或 Owner 身份、来源版本、费率与账户及批次预算。
- 无来源范围限制的浏览器管理员可用 `GET /sources/purchases` 查看内部费用账户、待结算优先的 100 条回执与最近 100 条 unknown 任务。可用金额为每日上限减 UTC 今日已结算金额和全部未结算预留。按供应商凭证登记实付金额沿用 `POST /source-jobs/:id/reconcile`。
- Free 日资源 5,000、单批 5,000、每帖评论 50、项目 10、采集窗口 90 天、启用监测 2、最短周期 24 小时。Pro 对应 10,000/10,000/200/50/180 天/10/6 小时。日请求继续计量，套餐请求业务额度为 null；实际策略和个人覆盖由 quotas summary 返回。
- 监测自动预览、监测估算和来源目录共用 Worker 心跳、渠道开关与预算判断。显式启用并获 `automatic_authorized` 的监测按已确认目标/渠道调度；其余自动来源继续取编辑名单与渠道限制交集。存量监测迁移保持未授权，需显式重新启用。Kaix 监测使用 MFA 批准的生命周期采购预算；原名单 Kaix 路径仍校验 `SOURCE_SCHEDULED_KAIX_KEY_FILE` 的 collect、有效期、绑定来源、采购批次及账户余额。
- `GET /quotas/summary` 的 `bypassPlanLimits` 对管理员和 Owner 返回 true。浏览器管理员可按 revision 修改渠道预算，Owner 可按 revision 修改套餐。渠道预算与付费采购授权分开管理。
- quotaOverride 仅存例外字段。整份覆盖为 null 恢复继承；dailyRequests/dailyResources 内的 null 表示个人不限量，0 表示零额度。套餐修改使用 revision。
- 个人窗口规则作用于新采集请求。授权存量读取按接口窗口执行。管理员和 Owner 的日请求、日资源、采集回看窗口及其名下监测 `dailyItemBudget` 返回 null；旧监测保存的数字在这些账号下不参与受理，角色变为 Viewer 后继续生效。Viewer 按生效个人策略和监测预算受理。渠道、账户费用预算与采购授权继续生效。
- 渠道和全局资源上限默认留空。全局社媒上限仍参与资源准入。渠道日、月资源值参与可用性判断和 Kaix 社区、搜索报价，派发时的渠道时间窗按开关、请求数和最小间隔计算。暂停渠道请关闭渠道开关。个人日资源跨渠道汇总并在账户锁内预扣，共享来源任务只扣一个计费主体。
- 定时、手动、回填、自动水合分别走既有预扣入口；估计资源是有界供给预留，处理、新增、更新、去重、次级评论和真实费用分别记录。`accountingVersion:2` 区分 acceptedPrimary/acceptedSecondary；旧运行恢复中无法还原的分类用 null。
- 多 monitor 引用一个托管来源使用最短启用周期；无引用停止调度及未启动任务，保留来源/历史。per-monitor 与 per_source 调度并存。
- Kaix 社区和搜索的手动采集、研究计划、监测手动采集共用分阶段预算。开启 includeComments 时，limit 只限制帖子；maxCommentPosts（1–1,000，省略按 50）限制抽样帖子数，maxCommentsPerPost 省略按 15。Web 管理员和 Owner 默认 10,000 帖，开启评论后默认 500 串 × 50 条；手动监测每来源最多 10,000 帖。先收录窗口内合格帖子，再从有讨论的帖子中每五席按评论数、得分、发布时间、评论数、评论数依次选取未选中的帖子，每 25 帖一组取 Top 回复。定时发现仍独立于自动补评论。
- 研究计划 estimate.commentSample 为 threads、perThread、requests 上限，请求已包含在预估总数内。任务 recent 的 acceptedPosts、acceptedComments 为收录量；commentSample.covered/requested 统计已取得可读评论的讨论串数和已进入采样的讨论串数。新增和更新按 canonical 写入另计。
- Reddit minCommentScore 与 minCommentReplies 同时生效，独立于帖子的 minLikes/minComments；得分缺测不通过已设门槛，直接回复数取供应商计数和当前页去重子评论数的较大值（不含孙级，跨页可能低估）。本地过滤后写入，不降低上游请求费用。它作用于 Kaix、Red Crawler 及继承的水合，不回删历史。X 不接受该评论门槛。
- 管理员和 Owner 手动采集 Kaix 社区或搜索时单任务最多申请 50,000 帖，实际收录取决于上游返回、筛选和去重。TwitterAPIs 手动任务最多 50,000 条（每页 20 条，最多 2,500 页），费用和套餐仍独立校验。Kaix 其他目标和 Scrapebadger 仍最多 10,000 条，Red Crawler 搜索/评论各自有界，Web 每任务最多 100 篇。预览返回实际供给限制和覆盖提示。

### 长期费用与 raw 规则

- 派发前原子预扣。已知 Run 只续读原 Run；unknown、未决启动保留回执并阻断新购。租约失效后失去提交权。
- 浏览器管理员按 admin_mfa 策略 POST `/source-jobs/:id/reconcile`。`runId + verifiedRunBelongsToJob:true` 仅绑定核实属于该任务的 Run；`confirmedRemoteTerminal:true` 确认远端终态；`confirmedRemoteRunAbsent:true` 还要求本地调用已结束的持久记录及供应商侧处理结束、完整列表核验。
- 本地超时、取消、lease 过期或进程重启后继续保留未决状态。对账后需新采集时另建任务、重新授权和预扣。
- raw 30 天到期在读与重映射入口硬拒，后台按批删载荷。保留元数据与费用事实。恢复后沿用原 expiry。
- 终态采集任务超过 90 天后每轮最多裁剪 100 条，保留幂等键、付费 Run、未决/对账、父子/切备引用等必要事实。
- 内容导出单槽，忙时 `429`。JSON 末尾 complete 标志表示完整写入，CSV 处理公式前缀；范围与导出资格沿用当前授权。

### 配额迁移

092_collection_quota.sql 保存逐项迁移清单。单批、monitor 与 provider 限制区分业务额度、主动预算、物理能力、费用预算和背压。Owner 继续受费用确认、并发和速率约束。

## 4. 信息流与长期监测

### 当前信息流与开放话题

- `/feed/stream` 当前 mode=foryou/hot/following/explore；channelScope=info/social/all。info 仅 Web，social 为 Reddit/X/Bluesky，和 platform 取交集。
- Stream 支持 window=72h/7d/30d/90d，默认 72h。SQL 先按时间层选取至多 480 个窄 ID，再水合正文。匿名用户读公共内容；登录用户按当前权限召回，包含获准 monitor_only。
- 首轮保存 seed/asOf/rankVersion/picks，返回签名 nextCursor。续页绑定用户与查询范围，并重验当前权限。换批可更新 seed 并传 excludeIds，近期 seen 内容降权。
- readerPolicy=primary/updates/catalog/links/media 独立于 usageDomain/feedLane。info 默认 primary，可显式选择其他策略。updates 的 alpha/beta/rc/nightly 同来源同日合并。Hot 稀疏时逐级扩窗，返回 effectiveWindow。
- following 要求登录，SQL 截断前限定 RSS 订阅或显式关注分组，与当前来源和内容权限取交集。无关注返回空。bookmarked 读取 workspace。
- `/feed/hot` 为独立榜单。Stories 的真实路径是 `/content/stories` 和 `/content/stories/insights`。insights 当前返回内存异步 `202` 与 Retry-After，窗口缓存/分析 Map 随进程失效。普通 Feed 读取有效译文缓存。
- `GET /v1/feed/trending` 无参数，权限为 `public_read`，Machine Key 需 `read`。固定顺序为 hn、github、bilibili、lobsters、dev、google-us。各榜保留上游顺序，最多 20 条，rank 从 1 开始。heat 为平台原生指标，跨榜不可直接比较，界面可直接展示 heatLabel。

```ts
type TrendingResponse = {
  updatedAt: string
  boards: Array<{
    id: string, platform: string, title: string, subtitle: string
    updatedAt: string | null, status: "ok" | "stale" | "unavailable"
    items: Array<{
      id: string, rank: number, title: string, url: string, heat: number, heatLabel: string
      summary?: string, tag?: string, author?: string, commentCount?: number
      thumbnailUrl?: string, publishedAt?: string
    }>
  }>
}
```

所有时间均为 ISO 8601 UTC。顶层 updatedAt 是本轮刷新时间，各榜 updatedAt 是最近成功获取时间。进程内缓存 3 分钟，并发请求共用一次刷新。每个上游限时 5 秒，失败时保留不足 1 小时的旧榜并标记 stale。无可用数据的榜返回 unavailable、null 时间和空 items，其他榜照常展示。关闭 `SOURCE_NETWORK_ENABLED` 时接口返回 503。

- 公共 legacy canonical 投影排除含 monitor_only 或人工开放话题发现的内容，保护跨来源富化字段。登录原文入口使用账号权限。公开来源名单、订阅和机器来源范围分别生效。
- `/open/topics` 默认 7 天、目录最多 30；`/:slug` 可同时指定 from/to，最多 90 天。仅显式上架主题可见。
- 人工开放话题只返回白名单标题、摘要、链接、社区及帖子日桶；内容须满足全部 discovery/provider 来源许可、有效共享批次及私有批次隔离。字段来源缺失时排除。body、作者、媒体、评论与互动保持受限。
- 公开标题搜索使用净文本及现有投影，过长/缺投影标题不匹配；含 `<`/`&` 的历史标题只展示净文本。分页固定绝对窗口，每页重验授权。保存的 openTopic 查询仍需重新请求授权主题。

### 当前监测与社区

- monitor preview 与创建使用同一配置编译，只返回来源、估算和阻塞。普通用户访问本人 monitor，浏览器管理员沿用跨账号管理规则；机器限定本人且全部启用来源在其范围内。
- `POST /v1/intelligence/monitors/from-source/preview` 和 `/from-source` 接收 `MonitorFromSourceBody`（`sourceId`、明确的 `enabled`、`dailyItemBudget` 数字或 null，可选名称/周期/projectId），从探索 `job.sourceId` 直接绑定原目标，覆盖 Reddit 搜索/社区/账号和 X 搜索/账号。后端解析名称及类型；同用户同源自然幂等，重复创建返回原监测及原配置，调整走 revision PATCH。激活仅托管未调度的活跃研究来源，操作员暂停及未决费用继续阻塞。
- `GET /v1/intelligence/monitors/:id/sync?cursor=...` 返回 `MonitorSyncDto`。`cursor/changed` 覆盖任务及分析进度，`dataVersion` 覆盖证据和可读范围。最近成功/新增/修订来自可见定时作业；`latestScheduled.inserted/revised` 为该次 canonical 新增/内容修订，指标观测同样推进 dataVersion。读取走来源及作业摘要索引，沿用监测所有者/机器来源交集，轮询只读。
- `scheduleAuthorization` 给出字符串金额 `maximumUsd/remainingUsd` 与 `expiresAt:null`（生命周期预算）。管理员 MFA 调用 `POST /monitors/:id/schedule-authorization {revision,maximumUsd}`，预算同时涵盖已结算和未决回执，修订额度保留历史消耗。`schedule_confirmation_required` 通过显式 `PATCH {revision,enabled:true}` 重新授权；`purchase_authorization_required` 走 MFA 采购授权；另有 `purchase_budget_exhausted/account_budget_exhausted/owner_policy_revoked/personal_quota_exhausted/provider_budget_wait/unresolved_purchase/source_scope_changed` 等实际阻塞码。已绑定来源的目标变化保持阻塞，恢复原目标或使用新来源。
- 新监测及配置变更在同一事务排入已有预计算队列。`analysis.state=not_requested|pending|ready|failed` 与实际分析输入版本关联；新证据后的深度模块最多按一分钟合并刷新，原 overview/analytics/evidence 入口继续提供结果与证据。
- enabled=false 可保存关注；启用才补源并验证周期和套餐。POST /intelligence/communities/:subreddit/monitor 幂等绑定已有来源，创建 disabled monitor。绑定范围固定为该社区，调用只保存关注。
- keyword 显式 redditKeywordScope=subreddits 才按词×社区编译，最多 20 个查询；未设置保持原范围。发现来源统计可多词命中，返回样本归属。
- overview/posts 支持 days 或成对 from/to，最长 90 天。概览默认 14 天，帖子默认 30 天。posts 的 score/comments/views 按对应原生指标降序、缺失置后，再按时间降序及 ID 升序；offset 上限 2147483647。Rollup 当前仅约 30/14 天，读时可能补算边界或扫描全窗。
- `GET /intelligence/monitors/:id/overview?window=7d|30d|90d&view=trend` 单独读取[监测趋势](../packages/contracts/src/intelligence.ts)。`current/previous` 为等长 UTC 半开窗内按平台分组的稀疏日桶，`postCount` 不含评论，`sumComments` 为主帖平台报数之和，未观测返回 null。首尾按 `window.from/to` 裁剪。本人且不限来源时可读通过 ACL 与输入版本检查的近 10 分钟快照（附社区主帖数前十）；旧版、未就绪、超时效及其他授权范围使用轻量实时汇总。`freshness` 标明 `mode/asOf/stale`。不传 `view` 的固定窗仍按统计和分析证据协议读取，完整讨论排行按需用同一 `from/to` 请求。
- 监测概览中 posts 为帖子数，comments 为平台 metric_comments 累计，totalEngagement 为带权热度。coverage.previousWindowCoverage 按前窗有观测的天数返回 unobserved、observed_partial 或 complete。无观测时 previous 为 null，有观测时还要按指标判断是否有可用样本。`deltaPct` 为比率，展示百分数时乘 100。
- `GET /explore/overview` 读取 baseline30。社区目录支持 search/after/limit。登录后默认按直接采集的社区目标及其可见发现记录列目录。`view=historical` 单列历史提及。匿名目录走公开投影。
- 授权社区目录可传 `summary=true` 读取轻量整页摘要，省略时保留 `overview`。窗口使用 `window=7d|30d|90d`（默认 30d），或互斥的成对 `from/to`（最多 90 天）；`timeBasis=published|published_at_or_first_seen` 默认 published。响应 `window` 固定绝对 UTC 半开窗。各项 `summary` 给出可用去重新帖 `postCount`、可读评论 `commentCount`、分别的 `latestPostPublishedAt/latestCommentPublishedAt`、同窗代表帖 `representativePost:{id,title}|null` 和稀疏 UTC `trend:[{day,postCount}]`；无帖日保留空白。计数、标题与趋势使用同一来源/批次/monitor 权限交集，`collectionState` 和 `nextCursor` 保留。匿名目录包含 baseline30 和显式上架的社区；摘要和详情只计公开投影允许的帖子，不开放评论。
- Worker 维护 180 天日桶、14 天 6h 桶与固定窗快照。内容、discovery 和 ACL 变动持久失效；前后日期分别标脏。回填分批恢复。读请求返回 not_ready/backfill_pending 或 input_changed；GET 保持只读。
- 固定窗 total/authors/p90/facets/前窗计数覆盖完整授权 Scope。7 天曲线用 6h，30/90 天用日桶。summary、趋势与分面附 evidenceRef；统计证据分页覆盖完整 Scope，输入变更返回 409。主题、情绪与痛点按 500 条分层输入预计算，返回独立覆盖、方法、证据与 analysisFreshness。
- 自动社区补评论选最近 7 天平台评论数排名前 20%（向上取整，排除零评论，并列时按互动与 ID 排序）的帖子，优先选同源可见评论样本最少的讨论串。已有可读正文样本达到 15 条或平台报数时跳过，单次最多取 Top 15。补采活动去重、未决费用锁、已知 Run 续读保持生效；纯读不水合。手动回填保留定时扫描游标。

### 社区详情：按实际请求分开读取

[路由分流](../src/modules/intelligence/routes.ts)先判断访问主体，再判断参数。以下为 `GET /v1/intelligence/communities/:subreddit` 的现有行为。

| 请求 | 返回与用途 |
|---|---|
| `from` + `to`（Web 概览） | UTC 半开窗，最多 90 天，与 days、window 互斥。匿名走公开投影，不接受 monitorId 或 excludeRootIds。授权用户可携带这两项走[社区报告](../src/modules/intelligence/community-report.ts)，空窗也返回六组数据、紧邻等长前窗数量和实际边界 |
| 匿名访问 | [公开投影](../src/modules/intelligence/open-topics.ts)按发布范围返回日桶和最多 30 条白名单证据 |
| 登录后传 `window` | 带 `monitorId` 或 `excludeRootIds` 时转换为绝对窗口读取社区报告。单传窗口时走[预计算读取](../src/modules/intelligence/precomputed.ts)，受限来源返回 restricted 和 custom_source_scope，其余授权主体返回 not_ready 和 public_snapshot_audience |
| 登录后传 `days` 且省略 `window` | [即时详情](../src/modules/intelligence/analytics.ts)默认近 14 天。返回下列六组字段。无可见样本时返回 404 |

社区绝对窗 `GET /intelligence/communities/:subreddit?from=…&to=…` 返回 UTC 半开窗和结果 `version`。Web 显式传 `timeBasis=published`；省略时按 `published_at_or_first_seen` 使用可见首次发现回退，返回 `fallbackCount`。授权响应保留稀疏 trend；buckets 列出裁剪后的全部 UTC 日，coverage 为 partial 或 unobserved。未观测日的计数占位仅用于加总；部分观测日的零值指样本内零条。lateCount 为首次可见收录日晚于发布日的条数。collectionState 单列当前供给状态。

授权响应及有评论的日桶提供 activity。按窗内评论的 thread_root 关联独立可见的同社区根帖，允许窗外根帖。threadCount 为已归组串数；top 前三串的 replies、otherReplies 和 ungrouped 合计为本窗可读评论数。未归组回复保留在评论列表，根帖上下文单列。

向同一接口传回生效的 from、to、timeBasis、version，加 evidenceKind=post 或 comment、可选 day、thread（根帖内部 ID）、flair、utcDays，按 nextOffset 续传 offset。授权每页 50 条 items；匿名只读公开帖子，每页 30 条 evidence。逐页重验权限和结果版本，变化返回 409，刷新整窗。版本指纹用于实时对账。

授权原文分页支持 `evidenceQuery`（最多 120 字符，trim 后为空时省略；标题或正文的大小写不敏感字面子串）与 `evidenceSort=recent|score|comments`（默认 recent）。score/comments 按当前快照原生指标降序、nulls last，再按事件时间降序和 ID 升序稳定分页；recent 保留时间降序、ID 升序。`CommunityPage.total` 为应用全部条件后的匹配总数，空页也返回。搜索或非 recent 排序首次以报告 version 请求 offset=0，响应 version 绑定内容版本、类型、搜索、排序和证据条件；后续分页传该页 version，改变条件或内容返回 409。默认无搜索 recent 沿用原报告 version 与分页方式。

仅计可用的 Reddit 帖与评论。非空 UTC 日算部分观测，空白日期标为未观测。平台报数只加总有指标的帖子，样本数见 `reportedPosts`，全部缺失返回 null。授权报告的每个 `buckets` 日桶给出主帖 `sumScore`、`scoredPosts`、`reportedPosts` 和 `topScore:{id,title,score}|null`；最高分按得分降序、ID 升序选择，保留零与负分。发帖者与回复者分别按 handle 去重。标签排除未标注，前 12 项带逐日计数；同行按共同有帖日比较，缺榜标明未入榜。下钻 `GET /content` 复用窗口、timeBasis、community、kind 和 `availableOnly=true`，可传精确 `flair` 和逗号分隔的 `utcDays`。

Reddit 社区页按权限读取库存，最近窗口只预览付费方案。快速更新默认请求 10,000 帖，100 帖是快捷选项。本页单次最多请求 10,000 帖，采集中心的 Kaix 社区和搜索手动批次上限为 50,000 帖，最终按权限和报价确认。原生 RSS 入口和调度已移除。discussion 统计窗口内最近 200 个非空标题的重复词组（至少两帖），每组带最多三个原帖入口。

GET /sources/coverage 按授权来源（ids 最多 20 个）、days=7/30/90 与可选 `basis=fetched|published`（默认 `fetched`）查询 UTC 日覆盖（按首次发现时间或 `COALESCE(created_at_source, first_fetched_at)` 发布时间）、可见帖子/评论/文章数和最近一次定时任务状态。当天为部分日；跨来源可重复，首次发现与任务全局新增分开计数。

progress 按来源和定时扫描、主动发现、评论、指标分列最近任务与保留期内的成功、新增、连续零新增轮数，缺行表示无记录。nextFrom 是同一来源无额外筛选的成功扫描结束时间减重叠量（默认 300 秒），供下一轮明确授权时使用。Kaix 只推进样本扫描位置，覆盖仍为 partial。历史回填与评论、指标任务独立于定时追新。AppView 和 Reddit 原生订阅已退出采集，历史库存保留。

Kaix 分阶段采购在评论页派发前取消时，原采购 Machine Key 或原审批 Owner 可在前序回执全部结算后向 `/source-jobs/:id/continue` 显式提交 `acknowledgePotentialCharge:true`。仅派发原批次下一组评论，沿用原预算；已有 Run 仍只续读，unknown 只对账。

以下为 `days` 路径的[聚合实现](../src/modules/intelligence/queries.ts)。

| 字段 | 当前计算口径 |
|---|---|
| `summary.subscribers` | 窗口内帖子携带的最大订阅人数。标为「样本记录的成员峰值」。当前成员数与增长需另取带时点的社区观测 |
| `summary.uniqueAuthors` | 帖子中非空作者 handle 去重。标为「可识别发帖者」。回复者单列 |
| `summary.avgComments`、`totalComments` | 帖子自带的原生评论指标，查询中缺值按零聚合。使用时说明这一处理 |
| `trend.postCount`、`commentCount`、`sumComments` | 桶内非评论内容行数、评论内容行数、非评论内容携带的评论计数之和。后两项分别回答「收录了多少条评论」与「这些帖子报了多少条评论」 |
| `flairs`、`postingHeatmap` | 前 12 个帖子标签。热力按 UTC 星期与小时统计帖数和平均互动。时间取发布时刻，缺失时用首次发现时刻 |
| `summary.postsWithReplies`、`commentHighlights` | 本窗可见帖子中有本窗可见评论的帖子数，按 thread_root 关联。每帖选一条正分、正文前 240 字符去两端空格后至少 20 字符的最高分评论，排除 AutoModerator，跨帖按得分降序取最多 5 条。附摘录、原帖、评论 ID 和该帖样本数。仅授权报告提供 |
| `topAuthors`、`topPosts` | 按互动排序取最多 15 名作者，按热度取最多 30 条帖子。仅用于展示代表内容 |

## 5. 研究、证据与导出

### 当前持久任务

- project/monitor/adhoc 三种主体共用 `intel_research_task/task_item`。支持 taskType=discovery/sentiment/topic_modeling；Viewer 每范围最多 5 条活动任务，管理员和 Owner 浏览器按共享 Worker 能力排队。
- POST 提交需 Idempotency-Key，返回 202/taskId；GET 列表、状态、result、evidence；POST cancel/retry；DELETE 清理。修改限定浏览器；机器读取需 read、导出需 export，并重验对象和来源。
- 独立范围接受 query，以及 sourceIds、batchIds、本人 collectionJobId 三选一。显式 [] 为空选。关联采集只等待其终态后读取已提交批次，任务提交独立、采集重放独立。
- discovery preview 返回存量、文本数、新鲜度、可复用任务及补采确认入口。requiresConfirmation 保持 true。默认监测研究使用全部可读历史；前端可明确传入概览绝对窗口。
- discovery 固定最多 5,000 条分层样本，16 MiB 取样预算，加入上下文后输入合计最多 24 MiB，摘要最多 2 MiB，CPU 最长 120s。sentiment/topic_modeling 的 sampleLimit 为 20..20,000，使用共享分层选择器。
- 抽样按平台、UTC 日、社区及互动层稳定 hash 轮转。statistics 为同范围 canonical 完整统计，最多返回最新 366 个非空桶。样本数、有效文本、字节截断、无日期、分层和投影均返回。
- 任务每 5 秒续租、lease 30 秒，按 token/retry_count fencing。输入在锁外重验，短事务持锁发布。成功结果/证据读取重验授权与输入，变化 409，到期 410，清理后按入口返回 404/409。
- 研究终态与证据默认保留 30 天，重试重新计时。执行会话、来源、私有批次、上下文与指标依赖全部纳入验证。

### 当前同步分析与证据语义

- project/monitor 的 discovery、mention-matrix 仍为同步只读计算，sampled 最多 5,000；all 最多 10,000 条/16 MiB，单条最多 256 KiB。取样投影为标题前 512、正文前 4,000 Unicode 字符。超限显式失败。
- 同步结果以 resultId/fingerprint 保留 1 小时，Viewer 和机器主体最多 32 份；管理员和 Owner 浏览器使用独立结果记录。证据分页读实际结果索引；只读人工 review 使用已核验的同句对象/属性引用，最多 100 条，判断随请求返回。独立 comparison 模块已接入新 analytics 入口，可与其他模块组合。旧同步 API 经 cpu_job 等待同一 Worker。
- 原文引用使用字段投影 SHA-256、UTF-16 半开偏移；句子摘录可能截断，引用保持原坐标。父评论/主帖可超出子项查询与时间，继续受来源/批次权限限制。
- discovery 现有五类需求 cue、Monroe、MMR、漂移、行为、链接为原文计算结果。缺测和未知作者分别返回；增速使用同供应商同指标双时点；链接仅从授权文本抽取。
- 时间/互动/作者/全文和总体口径分别标明。跨桶作者去重、p90 和词项比例由同范围数据计算。

### 任务导出

- 三主体 `GET …/research/tasks/:taskId/export?format=json|markdown`，默认 JSON。成功且有效 discovery 任务导出全部样本需求记录、桶命中、duplicateOf、同作者和获准上下文。
- schemaVersion=pain-evidence-v1；只输出白名单原文/分析字段，保留缺测 null。原文证据与摘要完整保留，范围仍为原有有界样本。
- 同一只读快照重验一次，窄 ID keyset 后每批水合 50，按背压流式输出。SQL 闸门每进程最多并发 2、等待 8，含排队总时限 65 秒；导出请求总时限 25 秒。队满或超时返回 503；断连时内部以 499 取消本次读取并释放连接，持久任务独立运行。
- 机器 export scope 足够，仍检查对象/来源。JSON 末尾 `complete=true`、Markdown 末尾 `<!-- siftline-evidence-export:complete -->` 标识完成。

## 6. 持久翻译

- GET 内容、Feed 和翻译只读缓存。card=标题/关键句，detail=扩展摘要，body=已存正文分段；每页最多 40 片段。原文版本与分页游标绑定。
- `POST /content/translations` browserOnly，只接收对象、服务端片段 ID、用途与 sourceVersion。原文变化 409、不可读 404。研究 tasks/results 翻译入口先校验代次、指纹和原文引用，再复用 content 翻译能力。
- ready=有效缓存、pending=持久受理、deferred=未受理、not_needed=无需、unavailable=分类失败。全命中返回 200；事务提交 task/work 后返回 202/taskId。GET /content/translation-tasks/:id 返回进度、调用计量与逐片段结果；partial 保留已成功译文。
- MTran 默认共享 8 个 HTTP 槽，MTRAN_MAX_CONCURRENCY 可设为 1..8；Worker 与适配器使用同一限额，预热最多 1。全站 32 片段/128KiB，每用户 8 未完成片段；提交≤40 片段/64KiB，单段≤4KiB。字符预算在受理事务中预留。
- 缓存保留 30 天，版本包含 segments-v2 与模型。任务绑定提交会话、当前权限与原文版本；网络前后重验。GET 重验当前读取会话。超时与丢租约记录 unknown，显式重新提交触发重试。
- 翻译使用自托管 MTran，保护 URL/code。后台预热仅选公共内容。provider 与 translatedAt 随成功片段返回。
- API 仅受理和读缓存。Worker 执行持久翻译与预热。MTran 保持常驻服务。
- 研究结果、原文偏移与英文检索标识继续独立。

## 7. 分析接口速查

### Scope

- 全库指当前主体的全部授权存量。
- Scope 支持 30 社区集合、任意社区、monitor、平台、来源、批次、作者和关键词。
- 用户可组合内容类型、原生指标门槛、语言、情绪、意图和外链域名。
- 同维度取并集。跨维度取交集。来源和批次在同一获准 discovery 上生效。
- 时间支持 7/30/90 天与自定义起止。instant/sample 跨度最多 90 天；异步 all 在明确社区、批次、来源、监测或项目下支持从 2005-06-23 起的绝对长窗。
- 用户可选已保留的历史时段。服务端返回绝对边界、UTC 和 timeBasis。
- 情绪与意图筛选绑定 classificationVersion。特征缺失返回覆盖状态或进入异步运行。

### 接口

下列路径均带 `/v1` 前缀。

| 资源 | 源码行为 |
|---|---|
| `GET /analytics/modules` | 返回七模块、参数 schema、方法和预算 |
| `GET /explore/overview` | 读取 30 社区与 union 的预计算结果 |
| `GET /intelligence/communities`、`/:subreddit` | 按权限读取社区目录与详情（支持 `rising`/`consistent`/`controversial` 排序、分位数、头部剔除重算与范围对账） |
| `POST /intelligence/communities/:subreddit/monitor` | 幂等绑定存量；采集启用单独确认 |
| `POST /intelligence/monitors/:id/read` | 记录用户跟踪已读时间与 `dataVersion`，刷新未读变化游标 |
| monitor overview/posts | 采用同一 Scope、指标和证据协议（分离 `newReplies` 与平台累计 `comments`） |
| `POST /analytics/query` | 自定义多维精确聚合（可选时间序列与社区基数千帖分母）；200 结果或 202/runId |
| `POST /analytics/runs` | 接收 Scope（含 `excludeContentIds`/`excludeThreadRoots`/`propagationMode`）、modules、抽样参数和 coverage |
| `GET /analytics/runs`、`/:id` | 列出运行与逐模块阶段、进度和失败 |
| `GET /analytics/runs/:id/results` | 按 `module` 读取结果（含 NPMI 自动选 `k` 主题动量、情绪震荡器、有向换用图、候选极性矩阵与 X 自回复串） |
| `POST /analytics/runs/:id/cancel`、`/retry` | 取消未完成模块或重试失败模块 |
| `GET /analytics/evidence` | 按 evidenceRef 与游标返回原帖、评论和 span |
| `GET /analytics/runs/:id/export` | 导出所选模块与原文证据 |
| `/feed/stream`、`/content`、`/content/facets` | 保留阅读与检索；共用授权和时间规则 |
| `/content/translations`、`/content/translation-tasks/:id` | 持久受理与逐片段翻译状态 |

POST 分析运行使用 Idempotency-Key。单模块使用一个元素的 modules 数组。多个模块共享 inputSnapshotId。同主体成功结果按输入、模块、参数与方法版本复用。

### 结果与证据

scopeKey标识查询意图。预设时间窗使用稳定标识。inputSnapshotId绑定绝对边界、snapshotAt和输入。

版本分别来自当前授权、既有来源evidence_revision和算法版本常量。

范围总存量、实际样本、模型拟合量、实际分配量和未分类量分别返回。原生互动按平台及 observedAt 计量。deltaRatio 展示百分比时乘 100。

图表节点、词项、主题、情绪与痛点均返回 evidenceRef。证据包含内容 ID、发布时间、字段、projectionSha256 和 UTF-16 偏移。读取继续重验权限和原文版本。

### 兼容协议

旧研究任务列表和结果保留原协议。同步路由在 HTTP 期限内等待 Worker。预计算 GET 保持只读，自定义查询显式选择即时或异步执行。
