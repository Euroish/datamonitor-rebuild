# SIFTLINE Web Design System (`DESIGN.md`)

> Single source of truth for visual craft, tokens, layout architecture, and anti-rot guardrails in `apps/web`.

## 1. Aesthetic Direction (Warm Editorial Paper × Precision Intelligence)

We deliberately avoid both visual extremes:
- **No cold wireframe / academic terminal UI** (no harsh edge-to-edge 1px black grids, no heavy bordered boxes around every callout, no generic AI-agent chat sidebar).
- **No overly soft / candy consumer UI** (no thick pastel blobs, no neon gradients, no slow bounce choreography).

Benchmarks:
- **Editorial Shell & Reading (Folo × Readwise Reader × Craft):** Warm linen architectural shell (`#F2EFEA`) with a distinctive 2-tier Editorial Dock (`62px` Visual Workspace Rail + `204px` Contextual Library Navigator) framing a floating warm-paper workspace sheet (`#FDFCFA`, `16px` radius, soft diffused elevation). Borderless warm tonal TL;DR inset (`#F4F1EA`) and floating rounded feed tiles eliminate mechanical box-in-box framing.
- **Linked Analytics (Evidence.dev × Dub.co):** Unified 3-KPI tabbed chart sheet → Evidence.dev minimalist Canvas ECharts (warm `#EFECE5` horizontal hairlines, honest missing-bucket line breaks `connectNulls: false`, partial-bucket dashed marker) → Dual proportional `BarList` cards → Right-hand Vaul Evidence Drawer synced via `scopeGeneration`.

## 2. Tokens & Surface Hierarchy (`src/styles/tokens.css`)

- **Outer Architectural Shell:** `#F2EFEA` (`--color-shell`)
- **Warm Alabaster Canvas (Feed List / Monitor Backdrop):** `#F8F6F2` (`--color-canvas`)
- **Editorial Reading Paper:** `#FDFCFA` (`--color-paper`) — contrast > 14.5:1 with warm ink
- **Elevated Surface / Active Tile:** `#FFFFFF` (`--color-surface`)
- **Borderless Tonal Inset (TL;DR Lead, Pills, Badges):** `#F4F1EA` (`--color-inset`)
- **Ink Hierarchy:** Warm ink `#1C1917` → Reading body `#2E2A27` → Secondary `#57534E` (AA >= 6.8:1) → Muted `#78716C` (AA >= 4.6:1) → Subtle `#A8A29E`
- **Primary Action:** `#201E1C` warm espresso-charcoal CTA; **Editorial Signal Accent:** `#C85A32` restrained warm persimmon (active dot, bookmark fill, reading focus)
- **Data Accents:** Editorial Cobalt `#2557D6`, Refined Iris `#6D4AFF`, Editorial Pine `#0F766E`
- **Hairlines & Shadows:** Whisper-soft warm hairlines `rgba(28, 25, 23, 0.065)` / subtle `0.042`; diffused floating sheet shadow `0 1px 2px rgba(28, 25, 23, 0.035), 0 10px 28px -14px rgba(28, 25, 23, 0.09)`.

## 3. Typography & Browser Surfaces

- **Font stack:** `"Inter Variable", -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif` (zero CJK webfont payload).
- **Scale:** Editorial headline `24–27px` (`line-height: 1.38`), Page title `21px`, Feed item title `14px`, Long-form body `16px` (`line-height: 1.88`, `max-w-[660px]`), TL;DR lead `14.5px` (`line-height: 1.78`), Meta `11.5–12.5px`.
- **Tabular figures:** All numbers, deltas, counts, timestamps, and chart axes use `font-variant-numeric: tabular-nums`.
- **Craft Floor Bans:** No uppercase eyebrow kickers above headings; no nested bordered cards; no one-sided accent stripe bars on rounded boxes; themed selection (`rgba(200, 90, 50, 0.14)`), caret, and warm subtle scrollbars.

## 4. Motion Rules

- Base UI native CSS-variable Tabs indicator (`200ms cubic-bezier(0.22, 1, 0.36, 1)`) + CSS tactile press (`130ms`, `scale(0.975)`) + Vaul damped drawer physics.
- Respect `prefers-reduced-motion: reduce` globally. Zero per-row stagger entrances.

## 5. Anti-Rot Gates

- `npm run check` MUST pass (`tsc --noEmit` + `knip` 0 issues + `vitest` + `vite build` + bundle budget).
- Reading entry JS <= 200 KiB gzip (0 KB ECharts).
- Monitor/Analysis lazy chunk <= 350 KiB gzip.
- Every UI slice requires Playwright verification across `1440×900`, `1366×768`, and `390×844`.
