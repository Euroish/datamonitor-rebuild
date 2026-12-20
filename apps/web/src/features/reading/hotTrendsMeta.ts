interface BrandMeta {
  short: string;
  accent: string;
  softBg: string;
  barGradient: string;
}

const PLATFORM_BRAND: Record<string, BrandMeta> = {
  hn: {
    short: "HN",
    accent: "#ea580c",
    softBg: "rgba(234, 88, 12, 0.11)",
    barGradient: "linear-gradient(90deg, #fb923c, #ea580c)",
  },
  github: {
    short: "GH",
    accent: "#24292f",
    softBg: "rgba(36, 41, 47, 0.09)",
    barGradient: "linear-gradient(90deg, #64748b, #1e293b)",
  },
  bilibili: {
    short: "B站",
    accent: "#ec4899",
    softBg: "rgba(236, 72, 153, 0.11)",
    barGradient: "linear-gradient(90deg, #f472b6, #db2777)",
  },
  lobsters: {
    short: "LB",
    accent: "#b91c1c",
    softBg: "rgba(185, 28, 28, 0.1)",
    barGradient: "linear-gradient(90deg, #f87171, #b91c1c)",
  },
  dev: {
    short: "DEV",
    accent: "#4f46e5",
    softBg: "rgba(79, 70, 229, 0.11)",
    barGradient: "linear-gradient(90deg, #818cf8, #4f46e5)",
  },
  "google-us": {
    short: "G",
    accent: "#2563eb",
    softBg: "rgba(37, 99, 235, 0.11)",
    barGradient: "linear-gradient(90deg, #60a5fa, #2563eb)",
  },
};

export function brandFor(id: string, platform: string): BrandMeta {
  return (
    PLATFORM_BRAND[id] ?? {
      short: platform.slice(0, 2).toUpperCase(),
      accent: "#5b48c2",
      softBg: "rgba(91, 72, 194, 0.11)",
      barGradient: "linear-gradient(90deg, #818cf8, #5b48c2)",
    }
  );
}

export function rankBadgeClass(rank: number) {
  if (rank === 1) return "bg-gradient-to-br from-[#f59e0b] to-[#ea580c] text-white shadow-[0_2px_8px_-2px_rgba(234,88,12,0.5)]";
  if (rank === 2) return "bg-gradient-to-br from-[#7c65e6] to-[#5643be] text-white shadow-[0_2px_8px_-2px_rgba(91,72,194,0.45)]";
  if (rank === 3) return "bg-gradient-to-br from-[#14b8a6] to-[#0f766e] text-white shadow-[0_2px_8px_-2px_rgba(13,148,136,0.45)]";
  return "bg-[var(--color-inset)] text-[var(--color-ink-secondary)]";
}

export function parseHeatScore(heat?: number | string | null): number {
  if (typeof heat === "number") return Number.isFinite(heat) ? heat : 0;
  if (!heat) return 0;
  const clean = heat.replace(/,/g, "");
  const m = clean.match(/(\d+(?:\.\d+)?)\s*([kKwWmM万亿])?/);
  if (!m) return 0;
  const num = Number(m[1]);
  const unit = (m[2] ?? "").toLowerCase();
  if (unit === "k") return num * 1_000;
  if (unit === "w" || unit === "万") return num * 10_000;
  if (unit === "m") return num * 1_000_000;
  if (unit === "亿") return num * 100_000_000;
  return num;
}
