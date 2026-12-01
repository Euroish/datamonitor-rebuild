# SIFTLINE Web Map (`apps/web/MAP.md` — keep <= 40 lines)

## Entry & App Shell
- `src/main.tsx` — React 19 root, QueryClientProvider, DEV-only `react-grab`
- `src/app/router.tsx` — Routes: `/` (Folo Reading), `/monitors` (lazy Dub+Evidence Analytics)
- `src/app/AppShell.tsx` — Unified 232px neutral left rail (`阅读 | 监测 | 订阅源`) + mobile Vaul nav + ErrorBoundary
- `src/app/AuthSessionProvider.tsx` — Single `/v1/auth/session` owner + `authGeneration` cache wipe

## Coss UI Design Tokens
- `src/styles/tokens.css` — Sole achromatic neutral palette (`#FAFAFA`/`#FFFFFF`/`#1F1F23`) + Evidence/Dub data accents
- `src/styles/global.css` — Browser surfaces (selection, scrollbars, focus ring, tabular-nums)

## API & Shared Contracts (Zero Handwritten DTOs)
- `src/api/contracts.ts` — `import type` re-exports from `packages/contracts/src/*`
- `src/api/client.ts` — Same-origin `/api/v1` client, `AbortSignal`, `202`/`409`/`429` handling, `Retry-After` poller, heavy-query gate
- `src/api/queryClient.ts` — Singleton TanStack QueryClient (`retry: false` mutations, generation-aware clear)

## Coss UI / Base UI / Dub Primitives (`src/ui/`)
- `Button.tsx` (Base UI `useRender` + Coss elevation) | `Tabs.tsx` (Base UI Tabs pill & underline)
- `Badge.tsx` | `Drawer.tsx` (Vaul) | `PopoverMenu.tsx` (Base UI Popover)
- `BarList.tsx` (Dub proportional breakdown rows) | `Sparkline.tsx` (SVG) | `StateNotice.tsx`

## Extensible Visualization Engine (`src/viz/`) — Lazy-loaded off Reading
- `theme.ts` — Sole Evidence.dev minimalist ECharts theme
- `registry.ts` — Pure builders: `charts/trendChart.ts`, `charts/breakdownChart.ts`
- `EChartView.tsx` — Modular `echarts/core` Canvas wrapper (`ResizeObserver`, `dispose`)

## Prototype Workspaces
- `src/features/reading/ReadingPage.tsx` — Folo / Readwise 2-pane Feed + Editorial Reader (0 KB ECharts)
- `src/features/monitors/MonitorsPage.tsx` — Dub.co KPI-Tabbed Evidence.dev Chart + Dual BarLists + Vaul Evidence Drawer
