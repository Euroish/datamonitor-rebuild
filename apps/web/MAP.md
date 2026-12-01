# SIFTLINE Web Map (`apps/web/MAP.md` — keep <= 40 lines)

## Entry & App Shell
- `src/main.tsx` — React 19 root, QueryClientProvider, DEV-only `react-grab`
- `src/app/router.tsx` — Routes: `/` (Editorial Reading), `/monitors` (lazy Dub+Evidence Analytics)
- `src/app/AppShell.tsx` — 2-tier Editorial Dock (`62px` Mode Rail + `204px` Context Navigator) + floating warm-paper sheet
- `src/app/AuthSessionProvider.tsx` — Single `/v1/auth/session` owner + `authGeneration` cache wipe

## Warm Editorial Design Tokens
- `src/styles/tokens.css` — Warm linen/paper/ink palette (`#F2EFEA`/`#FDFCFA`/`#F4F1EA`/`#1C1917`/`#C85A32`) + data accents
- `src/styles/global.css` — Browser surfaces (warm selection, scrollbars, focus ring, tabular-nums)

## API & Shared Contracts (Zero Handwritten DTOs)
- `src/api/contracts.ts` — `import type` re-exports from `packages/contracts/src/*` (synced with R med `36d3d5b`)
- `src/api/client.ts` — Same-origin `/api/v1` client, `AbortSignal`, `202`/`409`/`429` handling, `Retry-After` poller, heavy-query gate
- `src/api/queryClient.ts` — Singleton TanStack QueryClient (`retry: false` mutations, generation-aware clear)

## Editorial UI Primitives (`src/ui/`)
- `Button.tsx` (Base UI `useRender` + soft tonal elevation) | `Tabs.tsx` (Base UI Tabs pill & underline)
- `Badge.tsx` | `Drawer.tsx` + lazy `DrawerImpl.tsx` (Vaul) | `PopoverMenu.tsx` (Base UI Popover)
- `BarList.tsx` (Dub proportional breakdown rows) | `Sparkline.tsx` (SVG) | `StateNotice.tsx`

## Extensible Visualization Engine (`src/viz/`) — Lazy-loaded off Reading
- `theme.ts` — Sole Evidence.dev minimalist ECharts theme harmonized to warm paper
- `registry.ts` — Pure builders: `charts/trendChart.ts`, `charts/breakdownChart.ts`
- `EChartView.tsx` — Modular `echarts/core` Canvas wrapper (`ResizeObserver`, `dispose`)

## Workspaces
- `src/features/reading/ReadingPage.tsx` — Warm alabaster floating tiles + borderless editorial reader + bilingual toggle (0 KB ECharts)
- `src/features/monitors/MonitorsPage.tsx` — Dub.co KPI-Tabbed Evidence.dev Chart + Dual BarLists + Vaul Evidence Drawer
