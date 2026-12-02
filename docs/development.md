# 独立后端开发手册

当前 `main` 是独立重构线（历史称 `private`），当前只交付后端。后端验证不依赖其他分支、浏览器或 UI 产物；后续新前端进入本分支时独立维护客户端构建与测试。当前 CI 不触发发布或部署。服务器只保留一套持续部署；不保留独立开发、预览或长期测试实例，数据库回归使用跑完即删的隔离 PG16，不在现用主库清表。先确认 `git branch --show-current` 和 `git status --short`；保留同一工作区已有改动。目标结构、减法清单与开发顺序从[二开重构主计划](plans/v2-reconstruction.md)进入，现行契约从[文档索引](README.md)进入。

## 1. 两个验证入口

Node 24+、npm；不需要前端、供应商账号或真实凭证。

```sh
npm ci --ignore-scripts
npm run check
```

| 验证 | 回答的问题 | 何时跑 |
|---|---|---|
| `npm run check` | 文档路径、已应用迁移、依赖和表归属、类型是否成立；路由是否声明预期授权；纯函数/连接器协议/可注入 HTTP 行为是否回归 | 本地迭代的快速入口，不连数据库 |
| `npm run test:postgres` | 真实 SQL 的权限交集、结果口径、行锁、幂等、恢复和迁移是否正确 | 改 API 业务语义、SQL、权限、采集或事务时本地跑相关文件；CI 跑全量 |
| `npm run build` 与 `npm run smoke:compiled` | 编译产物能否迁移空库、启动、登录、读保护接口；Linux 上能否正常退出 | CI；动构建、迁移打包、启动/关闭时本地验证 |
| 按需验真 | 同一镜像经过代理是否可用，备份能否恢复，混合负载是否达标，真实 Actor/模型值不值得用 | 由相关切片或独立运行验收触发；不进入日常 CI |

[Verify backend](../.github/workflows/verify.yml) 对 `main` 推送、目标为 `main` 的 PR 和手动派发执行同一条流水线：快速检查 → PG16 全量 → 编译冒烟。没有路径分类、重复流水线、自动发布或定时付费探测。远端分支保护由托管平台设置；仓内文件不修改它。

**写测试的默认做法：** 一个行为选一个能暴露回归的层，优先扩充已有的领域用例。纯规则用固定输入输出；无数据库依赖的 HTTP 行为用 Fastify `inject`；涉及权限交集、去重、事务与并发的行为用真实 PG16，供应商仅用固定 fixture。新增分析重点验证授权范围、样本与分母、未知值和证据是否一致；新增采集重点验证重复请求、预算、恢复和事务结果。DB 用例不再在 mock 中重算同一份 SQL；不锁定机器耗时、整个响应 JSON 或无契约价值的内部调用次数。性能比较用同输入对照。

`npm test` 只跑单元测试，不要求数据库；改动中可先跑单文件，如 `node --import tsx --test tests/unit/research-l1.test.ts`。提交前跑 `npm run check`，按风险加相关 PG 文件。

## 2. 隔离数据库验证

使用**专用 loopback PG16 实例**，角色有建库权。`test:postgres` 每轮在随机模板库上执行一次当前迁移；普通场景从模板复制独立库，最多同时跑两个测试文件。历史迁移场景和编译冒烟仍从空库开始。模板和场景库在结束后清理；URL 仅标识测试实例，不读 `DATABASE_URL`，不改 URL 中命名的库。CI 初始化 ICU，以匹配中文短词检索所需的 Unicode 字符分类；本地不要用 `libc/C` 初始化。以下为 Bash：

```sh
docker run -d --rm --name pg16-dev-test -p 127.0.0.1:55432:5432 \
  -e POSTGRES_PASSWORD=ci_fixture_only -e POSTGRES_DB=source_validation_dev \
  -e 'POSTGRES_INITDB_ARGS=--locale-provider=icu --icu-locale=en-US' postgres:16-alpine
docker exec pg16-dev-test pg_isready -U postgres -d source_validation_dev
export TEST_SOURCE_DATABASE_URL=postgres://postgres:ci_fixture_only@127.0.0.1:55432/source_validation_dev
# 局部回归，可指定一个或多个测试文件
npm run test:postgres -- tests/integration/project-analysis-postgres.test.ts
# 全量与产物
npm run test:postgres
npm run build && npm run smoke:compiled
docker stop pg16-dev-test
```

先确认 PG 已就绪。使用本机已有端口时，先核对目标确属本轮隔离实例；不要复用其他工作区的测试容器。结束后删除本轮容器、卷和网络。PowerShell 环境变量写作 `$env:TEST_SOURCE_DATABASE_URL = 'postgres://…'`。本机能启动 PG16 的方式不止 Docker；仍须用独立实例和 Unicode 字符分类。冒烟进程只接收 fixture 配置；Windows 验证启动和 HTTP，不声称验证信号触发的优雅关闭。

迁移静态检查默认比对工作区与本地 `HEAD`；多提交改动设 `MIGRATION_BASE_SHA` 为改动前的本支线提交。CI 对推送/PR 用事件基线。新迁移顺延，已应用文件不改路径/内容；涉及大表或不可逆数据变更时在隔离副本上验证锁等待、升级和兼容性。未改迁移且开发环境卡住时，只重建可丢弃库。

## 3. 启动与操作入口

- **源码运行**：参考[环境变量样例](../deploy/env/app.env.example)在仓外准备配置，`DATABASE_URL` 指向独立应用开发库，填入实际的应用 origin。`node --env-file=<配置路径> --import tsx src/storage/schema/run-migrations.ts` 后，用同样的参数启动 `apps/api/src/server.ts`。HTTP 仅在非生产环境显式启用 `ALLOW_HTTP_DEV=true`；`/readyz` 只证明数据库能响应。启用网络前先用 fixture 验证采集。
- **编译/容器**：已导出环境变量时可 `npm run start:api`；Compose 入口见[服务定义](../docker-compose.yml)。`bash scripts/verify-container-build.sh` 只验证 Compose 配置解析、runtime/proxy 构建与产物存在，不证明整栈可运行。
- **运维**：账号、密钥轮换、停派发、回退和恢复按[运行手册](plans/production-readiness.md)；批量提交 `npm run collect:batch -- <plan.json>` 默认预览，实际提交须授权。未核对额度、供给和环境前，不执行 live Run 以替代集成测试。
