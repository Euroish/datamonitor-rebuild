# SIFTLINE Web Map (`apps/web/MAP.md` — keep <= 40 lines)

## Entry & App Shell
- `src/main.tsx` — React 19 root, `MotionShell`, `QueryClientProvider`, `AuthSessionProvider`, `Toaster` (`sonner`), DEV `react-grab`
- `src/app/router.tsx` — Routes: `/` (Editorial Reading), `/monitors` (lazy Analytics + ECharts + R6 Matrix)
- `src/app/AppShell.tsx` — Streamlined 2-mode Dock (`阅读 | 监测`), collapsible Context Nav (`[`), `⌘K` CommandPalette, lazy RSS & Monitor drawers, `AuthDialog`
- `src/app/AuthSessionProvider.tsx` — Exact `/v1/auth/session` `{ user, publicRead, publicRegistration }` owner + per-action `openAuthPrompt`

## API & Shared Contracts (Zero Handwritten DTOs)
- `src/api/contracts.ts` — `import type` from `@contracts/*` (`access`, `content`, `feed`, `collection`, `intelligence`, `research`)
- `src/api/client.ts` — Same-origin `/api/v1` client, `AbortSignal`, `202`/`409`/`429`, `Retry-After` poller, `HeavyQueryGate <= 2`
- `src/api/queries.ts` — Centralized TanStack Query factories & typed mutations (RSS subscriptions, monitors preview/create, projectless backfill `df79752`, R6 discovery & mention-matrix)
- `src/api/queryClient.ts` — Singleton QueryClient (`authGeneration` cache wipe, no blind focus refetch)

## Design System & Interactive Primitives (`src/styles/`, `src/ui/`)
- `styles/tokens.css` + `global.css` — Warm linen/paper/ink palette (`#F2EFEA`/`#FDFCFA`/`#F4F1EA`/`#1C1917`/`#C85A32`)
- `ui/MotionShell.tsx` (LazyMotion + springs) | `ui/CommandPalette.tsx` (`cmdk`) | `ui/Dialog.tsx` (Base UI) | `ui/DataTable.tsx` (TanStack Table)
- `ui/Button.tsx` | `ui/Tabs.tsx` | `ui/Badge.tsx` | `ui/Drawer.tsx` (lazy Vaul) | `ui/PopoverMenu.tsx` | `ui/ImageLightbox.tsx` | `ui/Skeleton.tsx` | `ui/BarList.tsx` | `ui/Sparkline.tsx` | `ui/StateNotice.tsx`

## Extensible Visualization Engine (`src/viz/`) — Strictly Lazy-Loaded Off Reading
- `viz/theme.ts` — Sole Evidence.dev minimalist ECharts theme harmonized to warm paper
- `viz/registry.ts` — Pure builders: `charts/{trendChart,breakdownChart,matrixChart}.ts`
- `viz/EChartView.tsx` — Modular `echarts/core` Canvas wrapper (`ResizeObserver`, `dispose`)

## Modular Workspaces (`src/features/`)
- `features/auth/AuthDialog.tsx` — On-demand sign-in + `202` MFA challenge preserving scroll position
- `features/reading/{ReadingPage,FeedListPane,ReaderPane,types,demoFixtures,editorialCovers}.ts(x)` — 0 KB ECharts
- `features/subscriptions/{RssSubscriptionsDrawer,parseOpml}.ts(x)` — Lazy RSS sniffer (`fetched`/`validated`), OPML batch import, quota 409 & group management
- `features/monitors/{MonitorsPage,MonitorWizardDrawer,parseMonitorPrompt,R6DiscoveryMatrixView,r6Utils,r6DemoFixtures,demoMetrics}.ts(x)` — Dub KPI tabs + single-input monitor & projectless backfill wizard + R6 Discovery & Mention Matrix (heatmap + DataTable + Vaul annotation drawer)
