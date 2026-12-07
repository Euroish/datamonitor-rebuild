# 开发与验证手册

本手册定义日常检查、隔离 PostgreSQL 16 集成测试、编译冒烟与本地运行步骤。只报告实际执行的命令与真实结果。

## 1. 日常验证层级

| 命令 | 验证范围 | 运行时机 |
|---|---|---|
| `npm run check` | 文档链接与迁移策略、ESLint、依赖无环与表所有权、TypeScript、OpenAPI 鉴权与全部单元测试 | 每次提交前必跑 |
| `npm run test:postgres -- <测试文件>` | 指定领域的真实 PG16 事务、权限交集、去重、调度与采样行为 | 修改 SQL、权限、采集或分析时 |
| `npm run test:postgres` | 全部 PG16 集成回归与历史迁移升级 | 发布前与 CI 自动执行 |
| `npm run build && npm run smoke:compiled` | 编译产物迁移空库、启动、登录、受保护接口读取与 Linux 优雅关停 | 修改构建、迁移打包或进程生命周期时 |

后端统一方案及后续 Worker 入口见 [V3 计划](plans/backend-consolidation-v3.md)。当前源码已有 API 与 Worker 两个入口。迁移执行一次后分别启动；生产切换先停止旧单进程，再启动新 Worker。

CI 流水线（[Verify backend](../.github/workflows/verify.yml)）按顺序执行：`npm run check` → `npm run test:postgres` → `npm run build && npm run smoke:compiled`。

### 写测试原则

- 按缺陷层级选择单一最有效测试层，优先扩展现有领域用例。每项新增验证覆盖代表性行为、一个真实边界及已复现缺陷。定向验证通过后交付；全量 PG16 由发布与 CI 门禁执行。
- 纯算法与协议规则用固定 fixture 单测；无数据库依赖的 HTTP 逻辑用 Fastify `inject`；权限、去重、事务与并发必须使用隔离 PG16。
- 禁止在 mock 中复刻 SQL，禁止锁定机器绝对耗时或整份 JSON 快照；性能对比使用同输入对照。

### 主题计算依赖

主题求解器使用 Python、NumPy、SciPy 和 scikit-learn。镜像按 deploy/analytics-requirements.txt 安装固定版本。本机开发先准备独立环境，再运行 check 或主题测试：

```sh
uv venv /tmp/siftline-analytics
uv pip install --python /tmp/siftline-analytics/bin/python -r deploy/analytics-requirements.txt
export ANALYTICS_PYTHON=/tmp/siftline-analytics/bin/python
```

BLAS/OpenMP 线程固定为 1。构建同时复制 nmf.py。API 与 Worker 使用同一运行镜像。

## 2. 隔离 PG16 集成验证

禁止在生产主库执行清表或夹具测试。使用跑完即删的专用 loopback PG16 容器，并显式启用 ICU locale（匹配中文短词检索所需的 Unicode 分类）。

```sh
docker run -d --rm --name pg16-dev-test -p 127.0.0.1:55432:5432 \
  -e POSTGRES_PASSWORD=ci_fixture_only -e POSTGRES_DB=source_validation_dev \
  -e 'POSTGRES_INITDB_ARGS=--locale-provider=icu --icu-locale=en-US' postgres:16-alpine
docker exec pg16-dev-test pg_isready -U postgres -d source_validation_dev
export TEST_SOURCE_DATABASE_URL=postgres://postgres:ci_fixture_only@127.0.0.1:55432/source_validation_dev

# 局部回归（可指定单个或多个文件）
npm run test:postgres -- tests/integration/r6-full-matrix-postgres.test.ts

# 全量集成与编译冒烟
npm run test:postgres
npm run build && npm run smoke:compiled

docker stop pg16-dev-test
```

PowerShell 环境变量使用 `$env:TEST_SOURCE_DATABASE_URL = 'postgres://...'`。测试结束后必须停止并清理临时容器。

### S07–S09 定向验证

```sh
npm run test:postgres -- tests/integration/s07-s09-postgres.test.ts tests/integration/feed-scope-postgres.test.ts tests/integration/rmed-m4-rss-translation-postgres.test.ts
```

该组覆盖精确窗口/作者/p90、跨 90 天脏桶间隔、统计与分析证据、只绑定存量、固定 Feed 游标、私有 monitor_only、稀疏 Hot、翻译重启/partial/撤销与 unknown。MTran HTTP 单测注入真实外部边界；测试使用隔离 PG16 与固定译文。

翻译配置使用 TRANSLATOR_PROVIDER=mtranserver、MTRAN_API_URL、MTRAN_API_TOKEN、MTRAN_TIMEOUT_MS 和 TRANSLATION_DAILY_CHAR_LIMIT。令牌仅放仓外环境文件。MTRAN_MAX_CONCURRENCY 默认 8，可设 1..8，Worker 与 HTTP 适配器共用限额；预热最多 1。生产回填、首屏 p95 和混合负载在 S10 验证。

### 迁移静态检查

`npm run lint:policy` 默认对比当前工作区与 `HEAD`。多提交分支检查设置 `MIGRATION_BASE_SHA=<基线提交>`。截至 2026-12-06 已应用迁移至 `089`，保留全部原路径和校验和；下一条从 `090` 顺延。合并前以迁移目录和台账的实际最大编号为准。

### S10 生产拟真验收

已执行的生产负载与结果见[状态页](status.md)。拟真主流程使用普通用户自己的授权范围；管理员跨所有者读取单列为权限回归。按[V3 Phase 6 与 Phase 7](plans/backend-consolidation-v3.md)先修复再验收。SQL、权限与调度回归使用临时 PG16；生产只读存量做分析对照，不写夹具。最终候选按原负载组合记录业务就绪率、已就绪延迟、队列年龄、实际续租与整机资源。生产发布按运行手册执行；每次真实付费采集单独授权。

## 3. 启动与运维入口

- **源码运行：** 参照[环境变量样例](../deploy/env/app.env.example)在仓外准备配置，`DATABASE_URL` 指向独立开发库。先运行 `node --env-file=<配置> --import tsx src/storage/schema/run-migrations.ts`，再运行 `node --env-file=<配置> --import tsx apps/api/src/server.ts`。非生产 HTTP 需显式设 `ALLOW_HTTP_DEV=true`。
- **容器与编译检查：** `npm run start:api` 与 `npm run start:worker` 分别运行编译产物；`bash scripts/verify-container-build.sh` 验证 Compose 解析与镜像构建。
- **运维与批量采集：** 备份、恢复、密钥轮换与回退见[生产运行手册](plans/production-readiness.md)。`npm run collect:batch -- <plan.json>` 默认仅预览；真实付费执行前必须核对授权与预算。
