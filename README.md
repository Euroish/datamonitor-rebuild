# Openfield

Openfield 提供多平台阅读、社区监测和专业数据分析。用户可自定义存量范围，并单独调用或组合分析模块。

**当前阶段：[RFrontend 前端重构](docs/plans/rfrontend.md)。** 公开入口、阅读和分析工作台承接原 S11 消费验收；后端门禁见 [V3](docs/plans/backend-consolidation-v3.md)。

## 运行基线

以下为 2026-12-06 核查记录。

| 对象 | 基线 |
|---|---|
| 后端 | `/opt/datamonitor-rebuild`，main@e3b6f5f |
| Web | `/opt/datamonitor-rebuild-web`，feat/r7-web@b9e8e7c |
| 技术 | Fastify 5、TypeBox、PostgreSQL 16 |
| 部署 | 唯一 siftline-production；API rbug-live2；89 条迁移；Web 已切流 |

当前数据与交付状态见 [状态页](docs/status.md)。

## V3 目标

1. 预计算层直接提供 30 社区和全部授权社区的常规图表。
2. Scope 支持全库、社区、monitor、平台、关键词、作者和过滤组合。
3. 即时聚合支持多维分面。
4. 深度分析引擎支持趋势、分面、主题、情绪、痛点、对比和证据七类模块。
5. 用户可单选或组合模块，并设置支持的参数。
6. 所有套餐开放最多 90 天的存量窗口。
7. Free/Pro/Owner 采集日额度统一为 5,000/10,000/null。
8. API 与 Worker 分离。复用现有任务、结果和证据表。构建与部署同步接入 Worker。
9. Feed 分开 RSS 与社媒。翻译使用持久任务、专用 NMT 和逐片段进度。

分析采用现有 TypeScript 统计算法。实施顺序为可靠性、统一数据契约、七模块、预计算、阅读与翻译。

上述内容属于目标设计。当前三类研究任务和证据能力继续保留。前端设计与实际部署状态分别维护。

## 开发入口

```sh
npm ci --ignore-scripts
npm run check
```

- [产品定义](PRODUCT.md)：完整能力与用户选择权。
- [文档索引](docs/README.md)：事实、契约、计划和归档。
- [开发手册](docs/development.md)：隔离 PG16 与验证门禁。
- [核心不变量](docs/invariants.md)：鉴权、唯一写入口、原子预扣和未决费用。

后端验证独立于 Web。AI 行业情报专属模块与离线导入保持退役。已应用迁移链永久保留。
