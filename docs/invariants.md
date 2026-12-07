# 核心不变量

以下不变量保护账号安全、数据一致性、付费边界与迁移完整性。规则独立于前端实现与代码命名。历史链路修复记录见[R Fix 归档](archive/r5-r6-prep/r-fix.md)。

| 编号 | 必须保持的行为 | 对应验证 |
|---|---|---|
| **INV-001** | 所有路由声明式鉴权、默认拒绝。浏览器会话与 Machine Key 权限隔离；Machine Key 不得调用账户、后台、工作区、配额、凭证管理及 `browserOnly` 接口。内容只读限定 `GET/HEAD` 的 `read` scope，导出使用 `export` scope。所有查询取对象权限与来源约束交集。 | `check:openapi`、`platform-security*`、`content-visibility-postgres.test.ts` |
| **INV-002** | 内容写入唯一入口为 `commitContentBatch`。重复或乱序摄入不得复制记录或覆盖较新证据；已删除内容不得被旧记录或 raw 重映射复活。 | `content-batch.test.ts`、`kernel-postgres.test.ts`、`collection-project-transaction-postgres.test.ts` |
| **INV-003** | 付费请求结果 `unknown` 或无 Run ID 的未决启动禁止自动重放或换源重购。已有 Run ID 仅续读原 Run；失效租约不得提交进度。 | `kaix-content.connector.test.ts`、`collection-postgres.test.ts` |
| **INV-004** | 用户配额与供给预算在派发前原子预扣；并发请求不得超发。外部模型调用同样遵守先预扣后执行。 | `credentials-access-postgres.test.ts` |
| **INV-005** | 已应用迁移保留原路径与校验和；新迁移从实际最大编号顺延（2026-12-06 基线为 `089`，下一条 `090`）。单轮迁移失败时 DDL 与 `schema_migration` 台账一并回滚。 | `lint:policy`、`migration-assets-postgres.test.ts` |
| **INV-007** | 模块依赖无环；跨模块必须通过公开 `index.ts` 进入。基础层与连接器不直接依赖业务写实现。 | `lint:arch` |
| **INV-008** | 每张业务表仅有一个写所有者模块。凭证与会话表仅所有者可读；其余业务表允许在权限受控的 SQL 中跨域 JOIN。 | `lint:arch`、表归属与凭证回归 |
| **INV-009** | 外置采集使用限来源、限 scope 的摄入接口。网络抓取、响应体大小、raw 保留期（30 天到期硬拒）与 CPU/SQL 计算均在有界资源内运行。 | `collection-postgres.test.ts`、`r6-full-matrix-postgres.test.ts` |
