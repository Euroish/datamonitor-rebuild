# Openfield 协作

先看 `git status -sb` 和 `git worktree list`，保留并行改动。主线负责后端与跨端契约，Web 在 `feat/r7-web` 独立提交后合入 `main`，两端从同一主线提交构建发布。按任务从[索引](docs/README.md)选读；部署事实只更新[状态页](docs/status.md)，提案只更新[交付计划](docs/plans/product.md)。

- 按[不变量](docs/invariants.md)维护授权、表所有权、内容写入、费用和迁移。已退役的行业情报专用模块和 ZST 导入工具留在历史中。
- 生产仅 `siftline-production` 一套。夹具和 SQL 回归用临时 PG16。每次真实付费采集单独取得明确授权；未决费用只对账。
- 仅执行进程读取仓外凭据。Machine Key 依实际 scope 和绑定来源调用；`browserOnly` 走操作员正常登录和 MFA。路径、轮换与回退见[运维手册](docs/plans/production-readiness.md)。凭据远离参数、输出、日志和仓库。
- 按[开发手册](docs/development.md)选最小有效验证，定向通过即停。避免堆叠防御性测试、重复模拟构建和临时环境；同一候选复用产物。保留权限、费用、迁移及正式发布门禁。交付时分别说明提交、验证与发布。
