# SIFTLINE Web Design System (`DESIGN.md`)

> Single source of truth for visual craft, tokens, interaction architecture, and real engineering guardrails in `apps/web`.

## 1. Aesthetic & Ergonomic Direction (Warm Editorial Paper × Low-Friction Intelligence)

- **Warm Architectural Shell (`#F2EFEA`) → Floating Editorial Paper (`#FDFCFA`, `16px` radius):** Eliminates harsh full-bleed `1px` wireframe grids and mechanical boxes while keeping crisp contrast (>14.5:1 warm ink `#1C1917`).
- **Streamlined Navigation:** Top-level rail carries strictly **2 unmistakable modes (`阅读` / `监测`)** with spring `layoutId` indicator, collapsible Context Navigator (`[` shortcut for focus reading), and global `⌘K` Command Palette (`cmdk`).
- **Low-Friction Reading (Folo × Readwise Reader):** Floating active feed tiles with warm persimmon (`#C85A32`) focus dot, borderless warm-paper TL;DR lead (`#F4F1EA`), GPU scroll progress hairline, click-to-zoom `ImageLightbox`, tactile `sonner` toasts with undo, and `J/K/B/O` shortcuts.
- **Linked Analytics (Evidence.dev × Dub.co):** Unified 3-KPI spring-tabbed chart sheet → Evidence.dev Canvas ECharts (`connectNulls: false`, partial-bucket dashed marker) ↔ sortable TanStack `DataTable` → dual proportional `BarList` cards → right-hand Vaul Evidence Drawer synced via `scopeGeneration`.

## 2. Tokens & Surface Hierarchy (`src/styles/tokens.css`)

- **Shell:** `#F2EFEA` | **Alabaster Canvas:** `#F8F6F2` | **Reading Paper:** `#FDFCFA` | **Elevated Tile:** `#FFFFFF` | **Borderless Inset:** `#F4F1EA`
- **Ink:** `#1C1917` (primary) / `#2E2A27` (reading body) / `#57534E` (secondary, >=6.8:1) / `#78716C` (muted, >=4.6:1) / `#A8A29E` (subtle)
- **Actions & Signals:** Primary `#201E1C`, Editorial Persimmon `#C85A32`, Cobalt `#2557D6`, Iris `#6D4AFF`, Pine `#0F766E`
- **Craft Floor Rules:** Zero uppercase eyebrow kickers; zero nested bordered cards; zero one-sided accent stripe bars on rounded boxes; tabular figures everywhere (`tabular-nums`); themed selection/caret/scrollbars.

## 3. Motion & Feedback Rules (`src/ui/MotionShell.tsx`)

- Wrapped in `<LazyMotion features={domAnimation} strict><MotionConfig reducedMotion="user">`.
- Shared physical springs (`SPRING_SNAPPY`, `SPRING_GENTLE`) strictly on GPU properties (`transform`/`opacity`) for `layoutId` active pills, reader crossfade, and KPI indicator.
- Tactile toast feedback via `sonner`; loading uses warm stone `Skeleton` blocks instead of centered spinners.

## 4. Real Engineering Guardrails (Quality Over Vanity Limits)

- **Zero Dead Code & Contract Truth:** `tsc --noEmit` (0 errors) + `knip` (0 unused files/exports/deps) + `vitest` + exact backend DTOs (`import type` from `@contracts/*`).
- **Route Isolation Over Artificial KB Caps:** `check-bundle-budget.mjs` enforces that ECharts / heavy analytics NEVER leak into the Reading initial entry chunk, with generous sanity ceilings (`<= 450 KiB` / `<= 650 KiB` gzip) so rich UX libraries (`motion`, `cmdk`, `sonner`, `@tanstack/react-table`) are never choked.
- **Runtime & Server Protection:** Reading landing <= 2 parallel API requests, `HeavyQueryGate <= 2`, `AbortSignal` on filter switches, `authGeneration` cache wipe, `202` `Retry-After` polling paused when `document.hidden`, virtualized long lists, and explicit `演示预览` vs real error/empty states.
