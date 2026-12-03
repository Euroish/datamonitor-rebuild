# SIFTLINE

公开数据分析产品的独立后端基座：以采集与持续监控为核心，提供资讯/社媒阅读、变化分析及原文证据，并支持前端可视化。AI 行业情报目录已移出主线；数据覆盖以实际采集样本为准，`research` 是内部分析能力名称，不是产品定位。

独立二开重构线当前默认分支为 `main`（历史称 `private`）。当前交付后端：Fastify 5、TypeBox、PostgreSQL 16，没有前端或浏览器依赖。下一阶段 [R7 · Web 产品化](docs/plans/web-productization-r7.md)与采集/监控链路的实际优化衔接：服务端优先计算，Web 承担现代交互与绘图，目标是 2–5 秒内正确可用的端到端结果及稳定并发。详见 [Web 产品设计](docs/plans/client-product-design.md)、[技术设计](docs/plans/web-desktop-architecture.md)与[参考研究](docs/plans/frontend-reference-research.md)。桌面暂缓，监测探索不要求先建项目；R7 独立工作区已有原型但尚未部署，后端仍可独立构建与验证。

```sh
npm ci --ignore-scripts
npm run check
```

继续开发先看[当前状态](docs/status.md)与[二开重构主计划](docs/plans/v2-reconstruction.md)：[R Fix](docs/plans/r-fix.md) 与 R6 首阶段后端已部署：完整授权存量统计及最多 5,000 条分层文本投影分析；项目研究已通过真实浏览器、115,045 条完整范围与实际 5,000 条文本/证据验收；监测入口真实语料、R7 客户端及并发/性能联验仍待完成。启动、PG16 集成和编译冒烟见[开发手册](docs/development.md)；现行架构、API 契约和运行手册见[文档索引](docs/README.md)。
