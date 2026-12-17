import { Suspense, lazy } from "react";
import type { DrawerProps } from "./DrawerImpl";

const LazyDrawerImpl = lazy(() => import("./DrawerImpl"));

/**
 * Lazy-loaded Vaul Drawer wrapper: keeps initial Reading entry JS lean when closed.
 */
export function Drawer(props: DrawerProps) {
  if (!props.open) return null;
  return (
    <Suspense fallback={null}>
      <LazyDrawerImpl {...props} />
    </Suspense>
  );
}
