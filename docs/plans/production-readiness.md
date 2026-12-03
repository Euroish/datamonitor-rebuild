# 生产运行、采集出口与恢复手册

**状态：现行生产运维手册。唯一持续部署为 `siftline-production`，当前镜像 `siftline-production:99cad6a`（R6.0，迁移 `085`）。**

本手册定义单套部署拓扑、备份恢复演练、Apify / TwitterAPIs 采集出口、外部模型预算防护与回退步骤。实时运行基线见[当前状态](../status.md)。

## 1. 单套部署与变更边界

- 生产只维护一套持续部署（`siftline-production-app-1`、`siftline-production-db-1`、`siftline-production-proxy-1`），不维护长期开发或预览实例。
- 数据库迁移与容器常规启动分离。每次发布前先执行逻辑备份并校验哈希，再验证候选镜像迁移链。
- 生产环境禁止执行清表、夹具写入或自动化压力注入；回归测试一律使用跑完即删的隔离 PG16。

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

1. **升级前必备份：** 优雅停止旧应用，使用同大版本 `PG_BIN` 执行备份并记录文件字节数与 SHA-256：

   ```sh
   npm run db:backup -- --file output/backups/<name>.dump
   ```

2. **隔离恢复验业务：** 将备份恢复至全新隔离库并关闭外部调度与模型调用：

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

链路：`siftline-production-app-1` → 私有 client 网络 → [Apify Relay](../../deploy/apify-relay.compose.yml) → 独立受限网关 → Apify。

- 生产使用 `docker-compose.yml` 加[采集出口覆盖配置](../../deploy/collection-production.compose.yml)。
- 仅 App 接入 Relay 私网并沿用允许的唯一地址；DB 与 Caddy 不接入该网络；Relay 不暴露公网端口。
- 原始 Apify 令牌只留在 Relay 只读主机挂载中。App 内 `APIFY_API_TOKEN` 保持为空；Relay 不可用时排查私网与网关，禁止切回直连。
- 同一时刻只允许运行一个付费 Worker；维护窗口交接私网地址，不重启旧容器或重放旧回执。

### TwitterAPIs 出口

- 当前 Apify 网关仅放行 `api.apify.com:443`，不含 `api.twitterapis.com`。
- X 连接器走独立服务端 HTTPS，凭证由加密凭证库或仓外 `TWITTERAPIS_API_KEY` 提供。禁止借 Apify 代理转发 Twitter，禁止将服务端密钥注入前端。
- TwitterAPIs 搜索计费，禁止作为常规探活手段。

### 首次真实供给验收顺序

1. 离线回归保持 `SOURCE_NETWORK_ENABLED=false`。
2. 启动后先核对私网隔离、待派发队列、预算、已知 Run 与 `unknown` 回执；有积压时先处理派发门禁。
3. 获用户逐次授权后，使用限源、限额样本验证写入与费用回执；已知 Run 只续读，`unknown` 只对账不重放。

## 5. 分析模型、成本边界与离线归档

- AI 行业情报的源码、历史材料与专属数据已移出主线并存于服务器仓外离线归档，不参与构建或运行。
- R6 后续接入外部 LLM 执行结构化抽取与引用简报时，必须满足四项运行门槛：私有文本外发显式授权、执行前 token/金额估价与原子预算预扣、真实账单回执落库、后端硬引用校验拦截幻觉。模型输出永不决定权限、预算或付费采集派发。

## 6. 工程参考

- [Google SRE：Alerting on SLOs](https://sre.google/workbook/alerting-on-slos/)：按用户可感知影响定义告警与容量验证。
- [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html)：会话撤销与恢复属于认证生命周期核心能力。
- [PG16：Backup and Restore](https://www.postgresql.org/docs/16/backup.html)：按恢复点目标选择备份与演练策略。
- [Anthropic：Building Effective Agents](https://www.anthropic.com/research/building-effective-agents)：优先使用可评估的确定性工作流（如 Map-Reduce 漏斗），再决定是否引入自治循环。
