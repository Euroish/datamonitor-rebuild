# 前端参考标杆与技术选型证据（SIFTLINE · R7）

> **更新日期：2026-12-01。** 本页沉淀 R7 锁定产品形态、视觉基线、可视化引擎与 AI 协作防腐工具链的直接参考证据与采用边界。**产品已明确优先 Web、排除“过度软的装饰玩具风”与“过度硬的学术/运维终端风”两个极端**；早期关于桌面宿主（Tauri/Electron）的调研仅作历史背景保留，不再作为当前选型前提。具体规格见[产品设计](client-product-design.md)、[技术架构](web-desktop-architecture.md)与[R7 开发计划](web-productization-r7.md)。

---

## 1. 锁定的四家核心产品与视觉标杆（借机制与质感，不照搬定位）

> **目标成品形态：** Folo / Readwise 的阅读质感 ＋ Coss UI / Base UI 的精密控件 ＋ Evidence.dev 的极简 ECharts 主题 ＋ OpenStatus / Dub.co 的「主图 → 贡献拆解 → 右侧证据」联动体验。

| 标杆产品 / 开源参考 | 核心可核对优势 | SIFTLINE 采用部分 | 明确不照搬部分 |
|---|---|---|---|
| **Folo (`RSSNext/Folo`) & Readwise Reader** | 多形态阅读条目（图文/短帖/长文）、TanStack Virtual 连续流畅阅读、干净阅读器与过滤视图、返回不丢锚点 | 连续阅读节奏、真实媒体比例呈现、虚拟列表边界、阅读锚点恢复 | 不复制 Folo 的本地 `wa-sqlite`/IndexedDB 业务库与 AGPL 源码；不要求用户学过滤 DSL |
| **Base UI (`@base-ui/react`) & Coss UI (`cal.com`)** | 由原 Radix/Floating UI 核心作者打造的现代无头原语，原生覆盖 Combobox/Popover/Dialog/Tabs/Tooltip，搭配 Tailwind v4 OKLCH 呈现极高控件精度 | 无障碍键盘导航、Portal 弹层逃逸、柔和色面层次、精密输入与标签建议控件 | 不引入重皮肤后台组件库（AntD/MUI 样式层），不堆叠多余组件目录 |
| **Evidence.dev（基于 Apache ECharts）** | 证明 Apache ECharts 剥离默认皮肤后可达到顶级现代极简清晰度：淡虚线网格、清晰字阶、`tabular-nums`、图表与数据表无缝融合 | 按需模块化 `echarts/core` Canvas 引擎 + 全站唯一 `viz/theme.ts` 主题工厂，兼顾清晰度、性能与未来无限扩展新图种 | 不照搬其静态 Markdown+SQL BI 构建模型，保留完整动态交互 |
| **OpenStatus Data Table & Dub.co Analytics** | React + Tailwind + 无头原语 + TanStack Query/Table 的顶级实战：顶部统一范围条 + 1 张主趋势图 + 可点击贡献拆解表 + 右侧滑出证据抽屉 | 一屏围绕单一问题、点击拆解行即时联动主图与证据、零多余卡片堆叠 | 不在前端用单页缓存做假全量重算；严格服从后端窗口与分母契约 |
| **Vaul（Emil Kowalski）& Motion (`LazyMotion`)** | 物理阻尼软抽屉、克制在 `150–240ms` 内的功能性弹簧反馈（按钮微缩、胶囊 Tab 滑块） | 详情/证据抽屉顺滑交互与清晰点击触感，同时尊重 `prefers-reduced-motion` | 不做全页加载交错弹跳、不叠加多套动画引擎（GSAP/Lottie）、不用大面积模糊 |

---

## 2. 关键工程库与 AI 协作防腐选型依据

| 选型 | 解决的具体工程痛点 | 采用边界 |
|---|---|---|
| **Tailwind CSS v4 + OKLCH CSS Tokens** | 消除多层 CSS 覆盖与亮暗对比度漂移，所有视觉微调收口到单一 `tokens.css` | 禁止组件内散落魔法色值与内联样式覆盖 |
| **TanStack Query v5（消费 `AbortSignal`）** | 单一服务端状态真源，彻底替代 Redux/Zustand 业务实体副本；原生取消过时请求、`maxPages` 限制长会话内存 | 必须按资源配置 `staleTime`/`retry`，写操作关闭自动重试，Query Key 绑定 `authGeneration` |
| **按需模块化 Apache ECharts (`echarts/core`) + 原生 SVG** | 微图火花线 0 KB 依赖；复杂交互图走 Canvas 渲染器 60fps 且支持未来持续加图种（折线/柱条/热力矩阵/散点/关系/分歧条） | 严禁全量 `import * as echarts`；严格路由级懒加载，绝不打进阅读首屏 |
| **直引 `packages/contracts` TypeBox 类型** | 后端契约变更前端 `tsc` 立刻报红，彻底消灭手写重复 DTO 漂移 | 前端仅做 `import type` 只读类型消费，不把后端运行依赖拉进浏览器 |
| **Knip（静态死代码清零）** | 根治 AI 开发中不断新增替代文件/死导出导致的僵尸代码膨胀与上下文污染 | 纳入每次切片提交硬门禁（0 unused files / exports / deps） |
| **`react-grab` (DEV) + `data-slot` + `MAP.md`** | 打通“浏览器像素 → 源码文件:行号”直达通道，消灭 AI 改细节时盲搜文件狂烧 Token | `react-grab` 与 `/__dev/sandbox` 仅在 `import.meta.env.DEV` 启用，生产构建 0 字节 |
| **Playwright 多视口截图 + `axe-core` + 网络断言** | 解决 AI 盲写 UI 问题，自动闭环检查布局、中文长标题、缺测状态、WCAG 2.2 AA 及首屏零 N+1 请求 | 独立在 `apps/web` 运行，不侵入后端 `npm run check` |

---

## 3. 性能与需求校准边界

- **端到端 2–5 秒目标**：来自用户原话校准（覆盖数据准备/排队、API 处理、网络传输、解析与前端绘制），不能用 `202` 响应、骨架屏或单接口毫秒数冒充结果完成。方法与预算见[技术架构 §10](web-desktop-architecture.md#10-测量预算与取舍实验)。
- **RSS/Web 字段前置补齐依据**：直接审计仓内 `src/connectors/web/sources.ts` 发现普通 RSS/Atom 仅对 YouTube 提图、时间仅读 `isoDate`、Bilibili 漏封面图；因此将该项前置纳入 R7.1 切片，确保信息流开箱即有真实时间与插图，不靠前端越权抓取。
- **未实测项诚实留白**：本页所有包体与延迟数字均为起始验收目标，实际性能结论以 R7 落地后在真实设备与隔离 PG16 固定数据上的实测报告为准。
