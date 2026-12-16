# Openfield

Openfield 是以采集与持续监测为核心的公开数据分析平台。系统提供信息流阅读、开放话题浏览、监测变化追踪、深层文本分析与原文证据溯源。

## 仓库定位与边界

- 当前分支 `main` 交付独立后端（Fastify 5、TypeBox、PostgreSQL 16）。后端不包含前端构建或浏览器测试依赖。
- Web 客户端位于独立工作树分支 `feat/r7-web`。客户端通过同源 `/api/v1` 消费已发布的后端契约。
- `research` 是后端内部分析模块名称，不作为前端主导航。
- AI 行业情报（目录、同步、发现、审核）已移出主线并归档至仓外。系统保留已应用的数据库迁移历史。

## 快速验证

```sh
npm ci --ignore-scripts
npm run check
```

隔离 PG16 集成回归与编译产物冒烟命令见[开发手册](docs/development.md)。

## 文档入口

| 文档 | 用途 |
|---|---|
| [当前状态](docs/status.md) | 生产运行基线、已交付能力与当前缺口 |
| [主开发路线](docs/plans/v2-reconstruction.md) | 阶段状态、模块所有权与总体推进顺序 |
| [R6 底座治本与深层分析](docs/plans/deep-analysis-r6.md) | 底座瓶颈根治（R6.0）与极简深层分析（R6.1–R6.2） |
| [R7 Web 产品化计划](docs/plans/web-productization-r7.md) | `feat/r7-web` 现状、视觉与技术规范、上线切片 |
| [文档总索引](docs/README.md) | 架构、契约、不变量、运维手册与历史归档 |
