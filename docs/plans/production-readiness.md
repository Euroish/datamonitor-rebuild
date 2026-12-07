# 生产运行、采集出口与恢复手册

**状态：现行生产运维手册。2026-12-06 基线为唯一部署 `siftline-production`、API 镜像 `rbug-live2`、89 条迁移，Web 已接入代理。后续实时事实统一读 [当前状态](../status.md)。**

本手册定义单套部署拓扑、备份恢复演练、Apify / TwitterAPIs 采集出口、外部模型预算防护与回退步骤。实时运行基线见[当前状态](../status.md)。

## 1. 单套部署与变更边界

- 生产只维护一套持续部署。当前包含 App、PG16、Caddy 与 MTran，复用既有 relay/gateway 出口。S01–S06 源码已提供 API/Worker 双入口与七模块分析。它们属于同一个 `siftline-production` Compose 项目，按 S10 发布切换。
- 数据库迁移与容器常规启动分离。常规发布先执行逻辑备份并校验哈希，再验证候选镜像迁移链。S10 本轮按用户明确授权跳过数据库备份，复用已通过的迁移验证。
- 生产环境保持存量完整，禁止清表与夹具写入。源码回归使用隔离 PG16；S10 按用户授权直接在生产存量执行逐档拟真负载，使用专用账号并记录停止条件。

## 2. 发布前检查与身份安全

1. 核对仓外受限环境文件与 Compose 合成配置（只运行 `--quiet`，禁止打印展开后的环境变量）：

   ```sh
   docker compose --env-file "$PROTECTED_ENV_FILE" \
     -f docker-compose.yml -f deploy/collection-production.compose.yml config --quiet
   ```

2. 核对凭据存储符合红线：所有密钥与浏览器验收凭据仅保存于 `/etc/siftline-production/` 仓外受限路径；禁止进入镜像、仓库、日志或前端构建。
3. 核对应用启动前 `schema_migration` 数量、最新迁移文件名及未决付费回执指纹；上线后复核 `/readyz`、公网 TLS `/healthz` 返回 `200` 及匿名受保护接口返回 `401`。
4. 核对 DB 的实际 `SHOW` 值。仓外 runtime 覆盖不能恢复旧 DB command；R6.0 已按 Compose 生效 512MB shared buffers、16MB work mem、1.1 random page cost、1536MB effective cache 与紧凑 autovacuum。

## 3. 独立部署与恢复演练

1. **常规升级备份（S10 本轮按用户授权跳过）：** 优雅停止旧应用，使用同大版本 `PG_BIN` 执行备份并记录文件字节数与 SHA-256：

   ```sh
   npm run db:backup -- --file output/backups/<name>.dump
   ```

2. **常规隔离恢复验业务（S10 本轮跳过）：** 将备份恢复至全新隔离库并关闭外部调度与模型调用：

   ```sh
   npm run db:restore -- --file output/backups/<name>.dump --target info_workbench_restore_check
   ```

   校验关键表行数、登录/MFA、私有批次可见性、raw 到期拒读及受控凭据解密。
3. **回退不倒迁移、不重放收费：**
   - 回退前先停止新任务派发，记录在途与已知 Run。
   - Schema 兼容时直接切回受限发布目录保留的旧镜像，不以倒迁移作为默认回退方案。迁移 `085` 后若回退旧写入器，重新升级前必须在维护窗口重新回填并核对文本标志；旧写入器不维护这两列。
   - 若回滚数据库快照，备份点之后的内容与费用回执可能缺失；必须先人工对账，再逐源恢复调度，禁止直接开启旧快照上的付费 Worker。

## 4. 采集出口迁移：Apify / TwitterAPIs

### Apify 出口

当前生产链路：`siftline-production-app-1` → 私有 client 网络 → [Apify Relay](../../deploy/apify-relay.compose.yml) → 独立受限网关 → Apify。

- 生产使用 `docker-compose.yml` 加[采集出口覆盖配置](../../deploy/collection-production.compose.yml)。
- S02 切换配置将 Worker 绑定 .3 派发地址，将 API 绑定 .4 只读地址。配套 Relay 使用 APIFY_RELAY_READ_CLIENT，只允许 .4 发起 GET。DB 与 Caddy 保持独立；Relay 保持私网监听。
- 原始 Apify 令牌只留在 Relay 只读主机挂载中。App 内 `APIFY_API_TOKEN` 保持为空；Relay 不可用时排查私网与网关，禁止切回直连。
- 同一时刻只运行一个付费 Worker。S02 发布先优雅停止旧 App，等待退出并交出 .3。随后升级配套 Relay，执行一次 compiled 迁移至 090，启动新 API 与 Worker。回退先停止新 Worker，再恢复旧 App 的 .3 网络配置；费用回执按原状态保留。

### TwitterAPIs 出口

- 当前 Apify 网关仅放行 `api.apify.com:443`，不含 `api.twitterapis.com`。
- X 连接器走独立服务端 HTTPS，凭证由加密凭证库或仓外 `TWITTERAPIS_API_KEY` 提供。禁止借 Apify 代理转发 Twitter，禁止将服务端密钥注入前端。
- TwitterAPIs 搜索计费，禁止作为常规探活手段。

### 首次真实供给验收顺序

1. 离线回归保持 `SOURCE_NETWORK_ENABLED=false`。
2. 启动后先核对私网隔离、待派发队列、预算、已知 Run 与 `unknown` 回执；有积压时先处理派发门禁。
3. 获用户逐次授权后，使用限源、限额样本验证写入与费用回执；已知 Run 只续读，`unknown` 只对账不重放。

## 5. 分析算法、NMT 翻译与离线归档

- AI 行业情报的源码、历史材料与专属数据已移出主线并存于服务器仓外离线归档，不参与构建或运行。
- V3 分析复用现有分词、NMF、情绪、需求和共现算法。
- 翻译使用自托管 MTran，复用 TextTranslator。MTRAN_MAX_CONCURRENCY 默认 8，可设 1..8，预热最多 1。
- 任务保存字符用量、provider、方法版本和调用结果。
- 超时保留失败记录。费用不明的调用使用显式重试。采集的原子预扣和 unknown 对账保持原规则。
- MTran 保持常驻服务。模型切换时升级缓存版本，坏译按需重生成；保留旧缓存至自然过期和回退窗口结束。

## 6. 注册启用与待决费用的继承门禁

1. 当前 `AUTH_EMAIL_ENABLED=false`、`PUBLIC_REGISTRATION_ENABLED=false`。在仓外配置 HTTPS、Resend Key、已验证域名/发件地址及 Turnstile Secret/Site Key，凭据由运行进程读取。
2. 先保持公开注册关闭，仅启用邮件，使用指定真实邮箱与邀请验收发码、收码、六位前导零、验证码错误扣减、建号和登录。保留15分钟有效期、5次错误、两发信槽、全站100/邮箱3次滚动日预算及两分钟冷却。
3. 验收后由运营开启公开注册，仅创建 viewer/free。暂停时关闭公开注册，保留邀请、账号恢复和现有会话；回退前关闭公开注册并使未完成挑战失效。挑战、密码和验证码只存必要的页面/进程内存。
4. 核心定向集合实际为29个启用社区加受阻的 askhistorians。该社区和旧 X 任务保持原收费状态，新增采集须逐次取得用户授权。旧 X 503任务为 `4bcc44a9-3afd-4881-8986-4212ba2ee995`；真实10,000条供给验收留作有授权的独立任务。
5. 启动后端统一实施前，记录迁移、unknown/reading 回执指纹、在途Run与费用派发计数；发布后复核。已有Run续读，未决费用按当前 reconcile 契约对账。

## 7. 工程参考

- [Google SRE：Alerting on SLOs](https://sre.google/workbook/alerting-on-slos/)：按用户可感知影响定义告警与容量验证。
- [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html)：会话撤销与恢复属于认证生命周期核心能力。
- [PG16：Backup and Restore](https://www.postgresql.org/docs/16/backup.html)：按恢复点目标选择备份与演练策略。
- [Google Cloud Translation NMT](https://docs.cloud.google.com/translate/docs/advanced/nmt-model)：通过专用翻译接口使用 NMT。
