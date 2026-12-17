# Openfield

**开放的探索体验 + 全面的数据供给 + 专业的分析深度 + 高品质的视觉呈现。** [产品总纲](PRODUCT.md)把这四项落实为产品决策与验收标准。

Openfield 让用户自由浏览社媒内容、了解社区和话题全貌、比较产品与竞争对手、追踪变化。

**下一步：改造社区浏览体验。** 从广场打开社区全貌。选中一段趋势，查看对应的帖子或评论。返回时恢复阅读位置。交付顺序见[计划第 6 节](docs/plans/product.md)。生产版本和数据覆盖见[状态页](docs/status.md)。

| 要做什么 | 入口 |
|---|---|
| 理解用户、页面和产品取舍 | [产品定义](PRODUCT.md) |
| 对齐采集、分析、图表与证据 | [交付计划](docs/plans/product.md) · [现有 API](docs/contracts.md) |
| 运行、测试、发布 | [开发](docs/development.md) · [运维](docs/plans/production-readiness.md) |
| 查模块、权限和文档归属 | [文档索引](docs/README.md) |

`main` 统一维护 API、Worker、Web、PG16 迁移和契约。根目录执行 `npm ci` 与 `npm --prefix apps/web ci`，按开发手册配置主题求解器。`npm run check:release` 检查两端，`npm run build:release` 从同一提交生成 `dist` 与 `apps/web/dist`。
