import type { Point } from "./community";

export const crossWindow = {
  from: "2025-04-01T18:00:00.000Z", to: "2025-04-02T06:00:00.000Z",
  posts: 112, replies: [50, 34, 24, ...Array<number>(10).fill(7), 6, 6],
};
export const sparseDays: Point[] = [
  { day: "2025-04-01", coverage: "partial", postCount: 3, commentCount: 0, sumComments: 0, lateCount: 1 },
  { day: "2025-04-02", coverage: "unobserved", postCount: 0, commentCount: 0, sumComments: null, lateCount: 0 },
];
