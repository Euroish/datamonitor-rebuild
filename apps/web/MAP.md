# SIFTLINE Web (`apps/web`) — Architectural Map

## Core Shell & Entry (`src/main.tsx`, `src/app/`)
- `src/main.tsx` — React 19 root, `MotionShell`, `QueryClientProvider`, `AuthSessionProvider`, `Toaster` (`sonner`), DEV `react-grab`
- `src/app/router.tsx` — 4-mode router: `/` (Reading), `/explore` (lazy R6.1 Curiosity & Pain-Point Studio), `/topics` & `/topics/:slug` (lazy Open Topics), `/monitors` (lazy Monitors & Matrix)
- `src/app/AppShell.tsx` + `AppContextSidebar.tsx` — 4-mode Dock (`阅读 | 探索 | 话题 | 监测`), live sidebar navigator (zero fake items), `⌘K` CommandPalette, `FloatingGuide`, lazy RSS/Monitor drawers, `AuthDialog`
- `src/app/AuthSessionProvider.tsx` — Sole `/v1/auth/session` `{ user, publicRead, publicRegistration }` owner + on-demand `openAuthPrompt`

## API & Shared Contracts (Zero Handwritten DTOs)
- `src/api/contracts.ts` — `import type` from `@contracts/*` (`access`, `content`, `feed`, `collection`, `intelligence`, `open-topics`, `research`, `research-findings`)
- `src/api/client.ts` — Same-origin `/api/v1` client, `AbortSignal`, `202`/`409`/`429`, `Retry-After` poller, `HeavyQueryGate <= 2`
- `src/api/queries.ts` — Feed, content/thread, Open Topics, workspace queries, RSS subscriptions, monitors, collection plans, legacy monitor matrix/discovery
- `src/api/researchApi.ts` — R6.1 unified ad-hoc (`/v1/research/*`) & monitor (`/v1/intelligence/monitors/:id/research/*`) preview, async tasks, results, evidence, cancel/retry
- `src/api/queryClient.ts` — Singleton QueryClient (`authGeneration` cache wipe)

## Design System & Visualization (`src/styles/`, `src/ui/`, `src/viz/`)
- `styles/tokens.css` + `global.css` — Warm linen/paper/ink palette (`#F2EFEA`/`#FDFCFA`/`#F4F1EA`/`#1C1917`/`#C85A32`)
- `ui/` — `MotionShell`, `CommandPalette`, `FloatingGuide`, `Dialog`, `Drawer`/`DrawerImpl`, `DataTable`, `Button`, `Tabs`, `Badge`, `PopoverMenu`, `ImageLightbox`, `Skeleton`, `BarList`, `StateNotice`
- `viz/` — `theme.ts`, `EChartView.tsx`, `registry.ts`, `charts/{trendChart,breakdownChart,matrixChart,topicDailyChart,discoveryCharts}.ts`

## Modular Workspaces (`src/features/`)
- `features/auth/{AuthDialog,RegistrationForm,Turnstile}.tsx` — Sign-in, 202 MFA, email-code public & invited registration
- `features/translation/{useContentTranslations,useResearchTranslations,useTranslationPage,ContentBodyTranslation}.ts(x)` — Global synced `中文/原文` across content, threads, and research results/tasks
- `features/reading/{ReadingPage,FeedListPane,ReaderPane,PostReaderDrawer,types,demoFixtures,editorialCovers}.ts(x)` — Editorial feed, rich media, one-hop `深挖话题` → `/explore`, thread reader
- `features/explore/{ExplorePage,ExploreVerdictCards,ExplorePainPointsView,ExploreEvidenceDrawer,exploreModel}.ts(x)` — R6.1 Curiosity 4-block verdict + 5 commercial need buckets + Monroe terms + behavioral radar + Evidence Focus drawer + opt-in sample report
- `features/topics/{OpenTopicsPage,demoTopics}.ts(x)` — Zero-login R Open 7-day trend, honest empty state + opt-in sample preview
- `features/subscriptions/{RssSubscriptionsDrawer,parseOpml}.ts(x)` — Authenticated RSS sniffing, OPML batch import, quota 409
- `features/monitors/{MonitorsPage,MonitorWizardDrawer,parseMonitorPrompt,R6DiscoveryMatrixView,r6Utils,r6DemoFixtures,demoMetrics}.ts(x)` — Live monitors overview, honest onboarding empty state, `/explore?monitorId=` handoff, R6 mention matrix
