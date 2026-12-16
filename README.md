# Openfield

输入一个 Subreddit，快速了解社区全貌、活跃趋势、竞争格局和未满足的需求。也可以从热点发现社区、作者和方法。

**先看[线上实测](docs/status.md)，再看[改造顺序与验收](docs/plans/product.md)。** 现阶段最影响判断的是近期讨论缺失，尤其是评论。首个交付以社区情报概览和同行对标为主，保留 xQc 专题作为发现路径的验收案例。

| 要做什么 | 入口 |
|---|---|
| 理解用户、页面和产品取舍 | [产品定义](PRODUCT.md) |
| 对齐采集、分析、图表与证据 | [交付计划](docs/plans/product.md) · [现有 API](docs/contracts.md) |
| 运行、测试、发布 | [开发](docs/development.md) · [运维](docs/plans/production-readiness.md) |
| 查模块、权限和文档归属 | [文档索引](docs/README.md) |

本分支维护 API、Worker、PG16 迁移、契约和部署配置。Web 在 `feat/r7-web:apps/web`，用 `git worktree list` 定位。根目录安装依赖后，按开发手册配置主题求解器，再运行检查。

```sh
npm ci --ignore-scripts
npm run check
```
