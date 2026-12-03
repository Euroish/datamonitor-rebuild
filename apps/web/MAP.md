# SIFTLINE Web (`apps/web`) — Architectural Map

## Core Shell & Entry (`src/main.tsx`, `src/app/`)
- `src/main.tsx` — React 19 root, `MotionShell`, `QueryClientProvider`, `AuthSessionProvider`, `Toaster` (`sonner`), DEV `react-grab`
- `src/app/router.tsx` — Routes: `/` (Editorial Reading, 0 KB ECharts), `/topics` & `/topics/:slug` (lazy R Open Topics), `/monitors` (lazy Analytics + ECharts + R6 Matrix)
- `src/app/AppShell.tsx` — Unified 3-mode Dock (`阅读 | 话题 | 监测`), collapsible Context Nav (`[`), `⌘K` CommandPalette, contextual `FloatingGuide`, lazy RSS & Monitor drawers, `AuthDialog`
- `src/app/AuthSessionProvider.tsx` — Exact `/v1/auth/session` `{ user, publicRead, publicRegistration }` owner + per-action `openAuthPrompt`

## API & Shared Contracts (Zero Handwritten DTOs)
- `src/api/contracts.ts` — `import type` from `@contracts/*` (`access`, `content`, `feed`, `collection`, `intelligence`, `open-topics`, `research`)
- `src/api/client.ts` — Same-origin `/api/v1` client, `AbortSignal`, `202`/`409`/`429`, `Retry-After` poller, `HeavyQueryGate <= 2`
- `src/api/queries.ts` — Centralized TanStack Query factories & typed mutations (Reading stream + pagination + events, `/v1/content/:id`, `/thread`, `/translation`, `/translations` batch, Open Topics `/v1/open/topics*`, saved queries `/v1/workspace/queries`, RSS subscriptions, monitors preview/create/overview/posts, projectless backfill `df79752`, R6 monitor discovery & monitor mention-matrix `7161345`)
- `src/api/queryClient.ts` — Singleton QueryClient (`authGeneration` cache wipe, no blind focus refetch)

## Design System & Interactive Primitives (`src/styles/`, `src/ui/`)
- `styles/tokens.css` + `global.css` — Warm linen/paper/ink palette (`#F2EFEA`/`#FDFCFA`/`#F4F1EA`/`#1C1917`/`#C85A32`)
- `ui/MotionShell.tsx` (LazyMotion + springs) | `ui/CommandPalette.tsx` (`cmdk`) | `ui/FloatingGuide.tsx` (contextual non-blocking next-step dock) | `ui/Dialog.tsx` (Base UI) | `ui/DataTable.tsx` (TanStack Table)
- `ui/Button.tsx` | `ui/Tabs.tsx` | `ui/Badge.tsx` | `ui/Drawer.tsx` (lazy Vaul with sticky footer) | `ui/PopoverMenu.tsx` | `ui/ImageLightbox.tsx` (multi-image gallery zoom) | `ui/Skeleton.tsx` | `ui/BarList.tsx` | `ui/StateNotice.tsx`

## Extensible Visualization Engine (`src/viz/`) — Strictly Lazy-Loaded Off Reading
- `viz/theme.ts` — Sole minimalist ECharts theme harmonized to warm editorial paper
- `viz/registry.ts` — Pure builders: `charts/{trendChart,breakdownChart,matrixChart,topicDailyChart}.ts`
- `viz/EChartView.tsx` — Modular `echarts/core` Canvas wrapper (`ResizeObserver`, `dispose`)

## Modular Workspaces (`src/features/`)
- `features/auth/{AuthDialog,RegistrationForm,Turnstile}.tsx` — On-demand sign-in/MFA + email-code public/invited registration; in-memory challenges, explicit Turnstile, resend and separate login
- `features/translation/useContentTranslations.ts` — Global synced `中文/原文` preference + batched `GET /v1/content/translations` hook with bounded `pendingIds` polling across Reading, Comments, Open Topics, Monitors, R6 Evidence, and `⌘K` Search
- `features/reading/{ReadingPage,FeedListPane,ReaderPane,PostReaderDrawer,types,demoFixtures,editorialCovers}.ts(x)` — 0 KB ECharts; visual 16:9 RSS hero covers + thumbnails + `"有图"` filter + full `/v1/content/:id` & `/thread` hydration + multi-image lightbox + `/?item=<id>` deep-link
- `features/topics/{OpenTopicsPage,demoTopics}.ts(x)` — Zero-login R Open 7-day post trend, community filter, title search, batch translation, in-app `PostReaderDrawer`, shareable URL & on-demand save
- `features/subscriptions/{RssSubscriptionsDrawer,parseOpml}.ts(x)` — Lazy RSS preview, OPML batch import, quota 409 & group management
- `features/monitors/{MonitorsPage,MonitorWizardDrawer,parseMonitorPrompt,R6DiscoveryMatrixView,r6Utils,r6DemoFixtures,demoMetrics}.ts(x)` — Trend KPI tabs + 3-step monitor & backfill wizard + monitor-level R6 Discovery & Mention Matrix (dual-line heatmap + DataTable + sticky-footer review drawer)
