# 开发与验证手册

本手册定义日常检查、隔离 PostgreSQL 16 集成测试、编译冒烟与本地运行步骤。只报告实际执行的命令与真实结果。

## 1. 日常验证层级

**按风险选择验证，按候选版本构建。** 下表按改动范围选用。可逆的小改动只跑最能暴露问题的一项检查；定向通过后，只有相关代码、依赖或运行环境变化，或出现新失败时才重测。避免为假设场景堆叠防御性测试、模拟工程、重复镜像或虚拟构建。文档修改只跑策略检查。

- 同一候选提交、相同构建输入下，复用已通过的验证结果和产物。合并兼容改动后统一发布，避免每个中间提交都触发联合构建、生产切换和全库备份。
- 权限、费用、并发和迁移保留真实边界验证；正式发布保留 CI 门禁、必要备份与回滚点。隔离环境按需创建，结束时释放本次专用容器、匿名卷和临时构建产物。

| 命令 | 验证范围 | 运行时机 |
|---|---|---|
| `npm run lint:policy` | 文档链接、路径和迁移策略 | 仅修改文档时 |
| `npm run check` | 策略、ESLint、模块依赖、表所有权、TypeScript、OpenAPI 鉴权和后端单元测试 | 修改后端时 |
| `npm --prefix apps/web run check` | Web 类型、未使用代码、测试、构建和资源大小 | 修改 Web 时 |
| `npm run check:release`、`npm run build:release` | 依次检查两端。从同一提交生成 `dist` 和 `apps/web/dist` | 修改共享契约或准备联合发布时 |
| `npm run test:postgres -- <测试文件>` | 指定领域的真实 PG16 事务、权限交集、去重、调度与采样行为 | 修改 SQL、权限、采集或分析时 |
| `npm run test:postgres` | 全部 PG16 集成回归与历史迁移升级 | 发布前与 CI 自动执行 |
| `npm run build && npm run smoke:compiled` | 编译产物迁移空库、启动、登录、受保护接口读取与 Linux 优雅关停 | 修改构建、迁移打包或进程生命周期时 |

API 和 Worker 使用同一套迁移。先执行一次迁移，再启动两个入口。进程职责见[架构](architecture.md)。

[Verify release](../.github/workflows/verify.yml) 分开检查 Web 和后端。Web 在 `apps/web` 执行 `npm run check`。后端依次执行 `npm run check`、`npm run test:postgres`、`npm run build` 和 `npm run smoke:compiled`。

### 写测试原则

- 按缺陷层级选择单一最有效测试层，优先扩展现有领域用例。每项新增验证覆盖代表性行为、一个真实边界及已复现缺陷。定向验证通过后交付；全量 PG16 由发布与 CI 门禁执行。
- 纯算法与协议规则用固定 fixture 单测；无数据库依赖的 HTTP 逻辑用 Fastify `inject`；权限、去重、事务与并发必须使用隔离 PG16。
- 禁止在 mock 中复刻 SQL，禁止锁定机器绝对耗时或整份 JSON 快照；性能对比使用同输入对照。

### 主题计算与可选语义合并

主题求解器使用 Python、NumPy、SciPy 和 scikit-learn。镜像按 deploy/analytics-requirements.txt 安装固定版本。本机开发先准备独立环境，再运行 check 或主题测试：

```sh
uv venv /tmp/siftline-analytics
uv pip install --python /tmp/siftline-analytics/bin/python -r deploy/analytics-requirements.txt
export ANALYTICS_PYTHON=/tmp/siftline-analytics/bin/python
```

BLAS/OpenMP 线程固定为 1。构建同时复制 `nmf.py`、`semantic.py` 和 `analytics_owner.py`。API 与 Worker 使用同一运行镜像。

镜像通过 [模型安装脚本](../deploy/install-semantic.py) 安装本地 MiniLM。要在开发环境验证跨语言痛点合并，将 `ANALYTICS_SEMANTIC_DIR` 指向校验过的模型目录，运行 `node_modules/.bin/tsx --test tests/unit/analytics-modules.test.ts`。不配置该变量时，同一用例验证 disabled 分支。词项模式与模型模式按不同方法版本缓存，内存不足、超时和模型不可用时保留词项结果，降级结果不作为完整语义结果复用。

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

### 预计算、阅读和翻译验证

```sh
npm run test:postgres -- tests/integration/s07-s09-postgres.test.ts tests/integration/feed-scope-postgres.test.ts tests/integration/rmed-m4-rss-translation-postgres.test.ts
```

该组覆盖精确窗口/作者/p90、跨 90 天脏桶间隔、统计与分析证据、只绑定存量、固定 Feed 游标、私有 monitor_only、稀疏 Hot、翻译重启/partial/撤销与 unknown。MTran HTTP 单测注入真实外部边界；测试使用隔离 PG16 与固定译文。

翻译配置使用 TRANSLATOR_PROVIDER=mtranserver、MTRAN_API_URL、MTRAN_API_TOKEN、MTRAN_TIMEOUT_MS 和 TRANSLATION_DAILY_CHAR_LIMIT。令牌仅放仓外环境文件。MTRAN_MAX_CONCURRENCY 默认 8，可设 1..8，Worker 与 HTTP 适配器共用限额；预热最多 1。

### 迁移静态检查

`npm run lint:policy` 默认对比当前工作区与 `HEAD`。多提交分支检查设置 `MIGRATION_BASE_SHA=<基线提交>`。保留已应用迁移的原路径和校验和。合并前以迁移目录和台账的实际最大编号为准。

### 混合负载验收

在临时 PG16 使用普通用户的授权范围验证[交付目标](plans/product.md)，管理员权限回归单列。记录就绪率、可读延迟、队列年龄、续租与整机资源。生产仅按运行手册和具体授权操作。

## 3. 启动与运维入口

- **源码运行：** 参照[环境变量样例](../deploy/env/app.env.example)在仓外准备配置，`DATABASE_URL` 指向独立开发库。先运行 `node --env-file=<配置> --import tsx src/storage/schema/run-migrations.ts`，再运行 `node --env-file=<配置> --import tsx apps/api/src/server.ts` 和 `node --env-file=<配置> --import tsx apps/worker/src/main.ts`。非生产 HTTP 需显式设 `ALLOW_HTTP_DEV=true`。
- **容器与编译检查：** `npm run start:api` 与 `npm run start:worker` 分别运行编译产物；`bash scripts/verify-container-build.sh` 验证 Compose 解析与镜像构建。
- **运维与批量采集：** 备份、恢复、密钥轮换与回退见[生产运行手册](plans/production-readiness.md)。`npm run collect:batch -- <plan.json>` 默认仅预览；真实付费执行前必须核对授权与预算。
