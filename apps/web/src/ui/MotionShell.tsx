import { LazyMotion, MotionConfig } from "motion/react";
import type { ReactNode } from "react";

/**
 * Shared physical spring presets (single source of motion feel across SIFTLINE).
 * Strictly animates GPU-composited properties (transform / opacity).
 */
const loadFeatures = () => import("./motionFeatures").then(m => m.default);
export const SPRING_SNAPPY = {
  type: "spring",
  stiffness: 460,
  damping: 36,
  mass: 0.78,
} as const;

export const EASE_EDITORIAL = [0.22, 1, 0.36, 1] as const;

/**
 * Application-wide Motion provider with automatic `prefers-reduced-motion` support
 * and tree-shaken `domAnimation` feature set.
 */
export function MotionShell({ children }: { children: ReactNode }) {
  return (
    <LazyMotion features={loadFeatures} strict>
      <MotionConfig reducedMotion="user">{children}</MotionConfig>
    </LazyMotion>
  );
}
