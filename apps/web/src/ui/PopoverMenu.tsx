import { Popover } from "@base-ui/react/popover";
import type { ReactElement, ReactNode } from "react";

interface PopoverMenuProps {
  trigger: ReactElement;
  children: ReactNode;
  align?: "start" | "center" | "end";
}

/**
 * Accessible Base UI floating popover with warm diffused elevation.
 * Passes the native button element directly via `render` to preserve button semantics.
 */
export function PopoverMenu({ trigger, children, align = "end" }: PopoverMenuProps) {
  return (
    <Popover.Root>
      <Popover.Trigger render={trigger} />
      <Popover.Portal>
        <Popover.Positioner align={align} sideOffset={8} className="z-50">
          <Popover.Popup
            data-slot="popover-panel"
            className="w-76 rounded-[var(--radius-panel)] bg-[var(--color-paper)] p-4 text-[13px] text-[var(--color-ink)] shadow-[var(--shadow-float)] ring-1 ring-[var(--color-border)] outline-none"
          >
            {children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
