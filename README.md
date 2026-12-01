# SIFTLINE

公开数据分析产品的独立后端基座：以采集与持续监控为核心，提供资讯/社媒阅读、变化分析、可视化与原文证据，以及 AI 发布目录。数据覆盖以实际采集样本为准，`research` 是内部分析能力名称，不是产品定位。

独立二开重构线当前默认分支为 `main`（历史称 `private`）。当前交付后端：Fastify 5、TypeBox、PostgreSQL 16，没有前端或浏览器依赖。下一阶段 [R7 · Web 产品化](docs/plans/web-productization-r7.md)与采集/监控链路的实际优化衔接：服务端优先计算，Web 承担现代交互与绘图，目标是 2–5 秒内正确可用的端到端结果及稳定并发。详见 [Web 产品设计](docs/plans/client-product-design.md)、[技术设计](docs/plans/web-desktop-architecture.md)与[参考研究](docs/plans/frontend-reference-research.md)。桌面暂缓，不先建项目、不反复登录；规格尚未实施，后端仍可独立构建与验证。

```sh
npm ci --ignore-scripts
npm run check
```

继续开发先看[当前状态](docs/status.md)与[二开重构主计划](docs/plans/v2-reconstruction.md)：R1/R4、R5.A/B/C 与分析证据增强已有实现，现转入 R6 深度分析 / R7 Web；[R1–R5 后端收尾](docs/plans/backend-followups-r1-r5.md)按实际消费风险补齐，不整轮返工。启动、PG16 集成和编译冒烟见[开发手册](docs/development.md)；现行架构、API 契约和运行手册见[文档索引](docs/README.md)。
