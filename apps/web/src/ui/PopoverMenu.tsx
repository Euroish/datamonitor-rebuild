import { Popover } from "@base-ui/react/popover";
import type { ReactElement, ReactNode } from "react";

interface PopoverMenuProps {
  trigger: ReactElement;
  children: ReactNode;
  align?: "start" | "center" | "end";
}

/**
 * Accessible Base UI floating popover with crisp border & low-spread diffused shadow.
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
            className="w-72 rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3.5 text-[13px] text-[var(--color-ink)] shadow-[var(--shadow-float)] outline-none"
          >
            {children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
