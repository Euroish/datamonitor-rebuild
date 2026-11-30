export interface PeriodDelta {
  current: number;
  previous: number | null;
  delta: number | null;
  deltaPct: number | null;
  status: "up" | "down" | "flat" | "new" | "unknown";
}

export function computePeriodDelta(current: number, previous: number | null): PeriodDelta {
  if (previous === null) {
    return { current, previous: null, delta: null, deltaPct: null, status: "unknown" };
  }
  if (previous === 0) {
    return current > 0
      ? { current, previous: 0, delta: current, deltaPct: null, status: "new" }
      : { current: 0, previous: 0, delta: 0, deltaPct: 0, status: "flat" };
  }
  const delta = Number((current - previous).toFixed(4));
  const deltaPct = Number(((current - previous) / Math.abs(previous)).toFixed(4));
  const status = delta > 0 ? "up" : delta < 0 ? "down" : "flat";
  return { current, previous, delta, deltaPct, status };
}
