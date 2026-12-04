# SIFTLINE Web Design System (`DESIGN.md`)

> Single source of truth for visual craft, tokens, interaction architecture, and engineering guardrails in `apps/web`.

## 1. Aesthetic & Product Direction (Warm Editorial Paper × Curiosity-Driven Intelligence)

- **Warm Architectural Shell (`#F2EFEA`) → Floating Editorial Paper (`#FDFCFA`, `16px` radius):** Crisp contrast (>14.5:1 warm ink `#1C1917`), generous whitespace, and clear single focal hierarchy per screen.
- **4-Mode Top Navigation:** `阅读` (`/`) | `探索` (`/explore`) | `话题` (`/topics`) | `监测` (`/monitors`) with spring `layoutId` indicator, collapsible Context Navigator (`[`), and global `⌘K` Command Palette (`cmdk`).
- **Low-Friction Reading & Global Translation:** Floating active feed tiles with warm persimmon (`#C85A32`) focus dot, borderless warm-paper TL;DR lead (`#F4F1EA`), GPU scroll progress hairline, click-to-zoom `ImageLightbox`, synced global `中文 / 原文` toggle across Reading, Threads, Topics, Explore, and Monitors, and `J/K/B/O` shortcuts.
- **Curiosity Exploration & Pain-Point Studio (`/explore` & `/monitors`):** One-hop entry from Reading/Topics or direct prompt input → instant stock preview (`discovery/preview`) → live async R6.1 `DeepDiscoverySummary` dual-perspective verdict (**好奇心探索四块结论** ↔ **五大商业需求痛点与行为雷达**) → linked right-hand Vaul Evidence Focus drawer (`[主帖 + 父评 + 回复]` + Chinese translation + next-hop exploration).

## 2. Tokens & Surface Hierarchy (`src/styles/tokens.css`)

- **Shell:** `#F2EFEA` | **Alabaster Canvas:** `#F8F6F2` | **Reading Paper:** `#FDFCFA` | **Elevated Tile:** `#FFFFFF` | **Borderless Inset:** `#F4F1EA`
- **Ink:** `#1C1917` (primary) / `#2E2A27` (reading body) / `#57534E` (secondary, >=6.8:1) / `#78716C` (muted, >=4.6:1) / `#A8A29E` (subtle)
- **Actions & Signals:** Primary `#201E1C`, Editorial Persimmon `#C85A32`, Cobalt `#2557D6`, Iris `#6D4AFF`, Pine `#0F766E`
- **Craft Floor Rules:** Zero uppercase eyebrow kickers; zero nested bordered cards; zero one-sided accent stripe bars on rounded boxes; `tabular-nums` on all metrics; themed selection/caret/scrollbars.

## 3. Motion & Feedback Rules (`src/ui/MotionShell.tsx`)

- Wrapped in `<LazyMotion features={domAnimation} strict><MotionConfig reducedMotion="user">`.
- Shared physical springs (`SPRING_SNAPPY`, `SPRING_GENTLE`, 150–250ms) conveying state transitions; tactile toast feedback via `sonner`; warm stone `Skeleton` loaders instead of centered spinners.

## 4. Engineering Guardrails (Contract Truth & Zero Bloat, Never Choking Visual Craft)

- **Zero Dead Code & Exact Contract Truth:** `tsc --noEmit` (0 errors) + `knip` (0 unused files/exports/deps) + `vitest` + exact backend DTOs (`import type` from `@contracts/*`).
- **Visualization Freedom:** Modern visualization and interaction libraries (`echarts`, `motion`, `@base-ui/react`, `@tanstack/react-table`, `vaul`, `cmdk`, `sonner`) are freely usable wherever they serve clarity and exploration; build chunk telemetry is informational rather than a visual-choking cap.
- **Runtime & Data Honesty:** `HeavyQueryGate <= 2`, `AbortSignal` on filter switches, `authGeneration` cache wipe, `202` `Retry-After` polling paused when `document.hidden`, and zero silent demo fallbacks pretending to be live data (opt-in explicit sample mode only).
