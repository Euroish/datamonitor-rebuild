# Openfield 开发与协作规则

本文件定义 Agent 在本仓库执行任务时的硬约束。2026-12-06 核查：后端 `main@e3b6f5f`，Web 独立工作树 `feat/r7-web@b9e8e7c`；生产 API 镜像 `rbug-live2`，已应用 89 条迁移，Web 已接入代理。运行基线统一维护在状态页。不向 `main` 回迁旧分支前端、夹具或过期状态文档。

## 1. 开工顺序

1. 检查当前分支与 `git status`。确认是否存在并行线程修改共享文件。
2. 阅读[当前状态](docs/status.md)与[后端 V3](docs/plans/backend-consolidation-v3.md)；前端及原 S11 工作读 [RFrontend](docs/plans/rfrontend.md)。
3. 按任务范围阅读[后端架构](docs/architecture.md)、[API 契约](docs/contracts.md)与[开发手册](docs/development.md)。
4. 仅在追溯历史决策时阅读[历史归档](docs/archive/README.md)。不把归档内容当作当前待办。

## 2. 必须遵守的硬约束

- **核心不变量：** 严格保留[核心不变量](docs/invariants.md)（鉴权与隔离、唯一内容写入口 `commitContentBatch`、原子配额预扣、付费 `unknown` 不自动重放、已应用迁移不可修改）。
- **已移出能力：** 不恢复 AI 行业情报模块、专属 API、专属前端或 ZST 离线历史导入工具。保留已应用迁移链。
- **单套部署：** 生产只保留唯一持续部署 `siftline-production`。禁止在主库执行清表或夹具测试。SQL 回归使用跑完即删的隔离 PG16 实例。
- **模块边界：** 模块按表所有权划分，跨模块通过公开 `index.ts` 调用。替换实现时同步删除旧分支和死代码。不新增无消费者的抽象层或机械行数限制。
- **文档规范：** 维护活跃文档采用受控技术写作原则（ASD-STE100）：先结论后细节、单句单意、主动语态、一词一义、零修饰废话。禁止将拟议设计写成已发布能力。

## 3. 凭据与付费授权红线

- **Machine Key：** 用户已授权 Agent 使用仓外 `/etc/siftline-production/agent-machine.key`（专用 Admin、6 项机器 scope、显式绑定 193 个来源，有效期至 `2027-03-03`）。新增来源不自动扩权；到期轮换，不设为永不过期。
- **浏览器验收凭据：** 仅浏览器可调用接口（`browserOnly`）使用 `/etc/siftline-production/agent/operator-credentials.json` 正常登录。禁止将 Machine Key 伪装为浏览器会话，禁止修改 MFA 策略。
- **凭据保密：** 凭据仅由执行进程直接读取。禁止打印、读取展示或写入命令行参数、日志、聊天与仓库。
- **付费采集：** 任何真实付费采集必须逐次获得用户明确授权。禁止自动解封、重试或重放未决收费任务。

## 4. 验证门禁

1. 常规改动执行 `npm run check`（文档与迁移策略、ESLint、依赖与表归属、TypeScript、OpenAPI 与单测）。
2. 修改 SQL、权限、调度或事务时，按[开发手册](docs/development.md)在隔离 PG16 运行对应集成测试。
3. 修改构建、迁移打包或进程生命周期时，运行 `npm run build && npm run smoke:compiled`。
4. 源码修改或隔离验证不等于生产部署。只报告实际执行的命令与结果。

完整文档分类见[文档总索引](docs/README.md)。
