# SIFTLINE Web Design System (`apps/web/DESIGN.md`)

> Single source of visual truth for human & AI contributors. Every color, radius, shadow, and spring lives in `src/styles/tokens.css`, `src/styles/motion.ts`, and `src/viz/theme.ts`. Never invent one-off hex colors, ad-hoc shadows, or extra animation libraries.

## 1. Aesthetic Calibration: Balanced Precision

We explicitly reject **two extremes**:
- **Rejected extreme A (Hard / Academic / Terminal):** cold 1px black grid walls, harsh right-angle tables, zero tactile feedback, admin-console clutter.
- **Rejected extreme B (Overly Soft / Toy Consumer):** 24px jelly bubbles, rainbow gradients, neon glows, heavy full-screen blur, decorative motion that slows reading.

**Locked target synthesis:**
- **Reading feel (Folo / Readwise):** calm 640–760px reading measure, real editorial thumbnails with safe `aspect-ratio` (`10–12px` radius), graceful compact no-image layout, honest `publishedAt` vs `fetchedAt` timestamps, snappy bookmark/useful tactile feedback.
- **Controls (Coss UI / Base UI):** crisp borders (`rgba(15, 23, 42, 0.08)`), subtle tonal elevation, accessible keyboard focus rings, clear 8-state control feedback (`default / hover / focus-visible / active / selected / disabled / pending / error`).
- **Data Visualization (Evidence.dev minimalist ECharts):** zero heavy axis boxes, faint horizontal dashed gridlines only, moderately smooth curves (`smooth: 0.28`), low-opacity vertical area fade, rounded bar caps `[6, 6, 0, 0]`, floating soft-shadow tooltip with `tabular-nums`, honest missing-bucket line breaks (`connectNulls: false`), partial-bucket dashed styling.
- **Linked Analysis UX (OpenStatus / Dub.co):** 1 scoped headline conclusion + 1 primary chart (with Chart ↔ Data Table toggle) → compact clickable breakdown bars → smooth Vaul Evidence Drawer synced via **Evidence Focus** (`scopeGeneration` guarded).

## 2. Tokens & Surface Hierarchy (`src/styles/tokens.css`)

- **Canvas:** `#F6F7F9` (`oklch(0.974 0.004 250)`)
- **Primary Surface:** `#FFFFFF` (`oklch(1 0 0)`)
- **Subtle Tonal Surface:** `#F1F3F6` (`oklch(0.958 0.006 250)`)
- **Primary Ink:** `#161E29` (`oklch(0.228 0.018 250)`) — contrast > 15:1 on white
- **Secondary Ink:** `#526071` (`oklch(0.478 0.022 250)`) — contrast > 5.8:1 on white (WCAG AA)
- **Muted Ink:** `#64748B` (`oklch(0.554 0.024 250)`) — >= 4.5:1 on white
- **Soft Border:** `rgba(15, 23, 42, 0.08)` / Hover `rgba(15, 23, 42, 0.14)`
- **Primary Accent:** `#2558D4` (`oklch(0.515 0.195 262)`) — restrained editorial cobalt
- **Radii:** Panels `12–14px`, Controls `8–10px`, Pills/Segmented controls `9999px`
- **Shadows:** Prefer tonal elevation + soft border; floating layers use diffused low-spread shadow `0 8px 24px -8px rgba(15, 23, 42, 0.10)`.

## 3. Typography & Browser Surfaces

- **Font stack:** `"Inter Variable", -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif` (zero CJK webfont payload).
- **Scale:** Page title `22–26px`, Article title `18–20px`, Section heading `15–16px`, Reading body `16px` (`line-height: 1.7`), UI/Data `14px`, Meta `12–13px`.
- **Tabular figures:** Every number, delta, count, timestamp, and chart axis uses `font-variant-numeric: tabular-nums`.
- **No eyebrow kickers:** Never place uppercase micro-eyebrow labels above headings; headings carry their own weight. Never nest cards inside cards. Never put colored accent stripes on one side of a rounded box.

## 4. Motion Rules (`src/styles/motion.ts`)

- Animate ONLY `transform` and `opacity`.
- Button tactile press: `120–150ms`, `scale(0.975)` on active.
- Segmented tab indicator: spring `{ type: "spring", stiffness: 460, damping: 36, mass: 0.8 }` via `LazyMotion`.
- Evidence & Detail drawers: `180–240ms` damped Vaul slide.
- Respect `prefers-reduced-motion: reduce` globally. Zero per-row stagger entrances.

## 5. Anti-Rot Gates

- `npm run check` MUST pass (`tsc --noEmit` + `knip` 0 issues + `vitest` + `vite build` + bundle budget).
- Reading entry JS <= 200 KiB gzip (0 KB ECharts).
- Monitor/Analysis lazy chunk <= 350 KiB gzip.
- Every UI slice requires Playwright verification across `1440×900`, `1366×768`, and `390×844`.
