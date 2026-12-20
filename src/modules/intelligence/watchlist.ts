import type { RawBucketStats } from "./queries";

// The list uses UTC calendar days, across platforms. A never-read monitor's
// seven-day total has no upper bound, while its sparkline ends today.
export interface WatchlistCounts {
  day: string;
  version: string;
  previous: number;
  current: number;
  sparkline: number[];
}

export function watchlistCounts(
  buckets: Pick<RawBucketStats, "bucketAt" | "postCount">[],
  asOf: Date, version: string, laterToday: number, future: number,
): WatchlistCounts {
  const day = asOf.toISOString().slice(0, 10);
  const midnight = Date.parse(day);
  const sparkline = [0, 0, 0, 0, 0, 0, laterToday];
  let previous = 0;
  for (const b of buckets) {
    const age = (midnight - Date.parse(b.bucketAt)) / 86_400_000;
    if (age >= 0 && age <= 6) sparkline[6 - age] += b.postCount;
    else if (age >= 7 && age <= 13) previous += b.postCount;
  }
  return { day, version, previous, current: sparkline.reduce((sum, n) => sum + n, future), sparkline };
}
