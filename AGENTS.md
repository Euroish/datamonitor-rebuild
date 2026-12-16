# Openfield Web 协作

这里维护 Web。先看 `git status -sb` 与 `git worktree list`，保留并行改动。按[源码地图](apps/web/MAP.md)定位入口，界面任务读[设计规范](apps/web/DESIGN.md)。

- 产品、API、运行状态和后端规则由主线维护。用 `git show main:docs/README.md` 找到所需文档。跨端修改核对主线真实响应和 Web 消费字段，各分支独立提交。
- 公共页面只使用授权公开投影。浏览器用正常会话和 MFA。凭据留在仓外，真实付费采集逐次取得明确授权，未决任务只对账。生产只运行 `siftline-production`；夹具和 SQL 验证使用隔离 PG16。
- 在 `apps/web` 执行 `npm run check`。页面变更验证受影响路径、窄屏与实际数据状态。提交和发布分开报告。
