# Openfield

从 Reddit 社区找到问题，从 X 作者串找到方法，回到原文核对步骤、反例和版本变化。

**先看[线上实测](docs/status.md)，再看[改造顺序与验收](docs/plans/product.md)。** 现阶段最影响判断的是近期讨论缺失，尤其是评论。首个交付以 xQc 的 Roblox 直播为例，贯通社区广场、教程和可追踪专题。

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
