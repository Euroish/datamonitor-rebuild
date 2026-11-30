# SIFTLINE

面向研究者和产品团队的独立后端：消费资讯与社媒讨论，监测关键词和社区，检索、对比并追溯证据。提供信息流、热榜、内容线程、监测项目、研究任务和 AI 发布目录。数据覆盖以实际采集样本为准。

`private` 是独立二开重构线。当前交付纯后端基座：Fastify 5、TypeBox、PostgreSQL 16。未来可在本分支新建界面和图表，作为 API 消费者独立构建与验证；当前没有前端或浏览器依赖。Web 与 Windows/macOS 的[产品和可视化设计](docs/plans/client-product-design.md)、[技术实现方案](docs/plans/web-desktop-architecture.md)及[参考研究](docs/plans/frontend-reference-research.md)已补充为待实施规格：双路径并重、本机重渲染/分析、无本地数据库；不表示已交付客户端。

```sh
npm ci --ignore-scripts
npm run check
```

继续开发从[二开重构主计划](docs/plans/v2-reconstruction.md)进入：研究职责与执行收敛、持久分析与扩展证明、监测讨论证据闭环，信息流独立推进；每轮明确旧实现如何退出。启动、PG16 集成和编译冒烟见[开发手册](docs/development.md)；现行架构、API 契约和运行手册见[文档索引](docs/README.md)。
