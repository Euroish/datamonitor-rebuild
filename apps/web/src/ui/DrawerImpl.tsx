import { X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Drawer as VaulDrawer } from "vaul";

export interface DrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  headerMeta?: ReactNode;
  children: ReactNode;
}

function useDrawerDirection(): "right" | "bottom" {
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(min-width: 768px)").matches : true,
  );

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 768px)");
    const listener = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, []);

  return isDesktop ? "right" : "bottom";
}

export default function DrawerImpl({
  open,
  onOpenChange,
  title,
  description,
  headerMeta,
  children,
}: DrawerProps) {
  const direction = useDrawerDirection();

  return (
    <VaulDrawer.Root open={open} onOpenChange={onOpenChange} direction={direction}>
      <VaulDrawer.Portal>
        <VaulDrawer.Overlay className="fixed inset-0 z-40 bg-black/20 backdrop-blur-[1px]" />
        <VaulDrawer.Content
          data-slot="evidence-drawer"
          className={
            direction === "right"
              ? "fixed top-2 right-2 bottom-2 z-50 flex w-[min(460px,calc(100vw-16px))] flex-col rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-surface)] shadow-[var(--shadow-drawer)] outline-none"
              : "fixed right-0 bottom-0 left-0 z-50 flex max-h-[86dvh] flex-col rounded-t-[16px] border-t border-[var(--color-border)] bg-[var(--color-surface)] shadow-[var(--shadow-drawer)] outline-none"
          }
        >
          {direction === "bottom" ? (
            <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-black/15" />
          ) : null}

          <div className="flex items-start justify-between gap-3 border-b border-[var(--color-border)] px-5 py-4">
            <div className="min-w-0 flex-1 space-y-1">
              <VaulDrawer.Title className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--color-ink)]">
                {title}
              </VaulDrawer.Title>
              {description ? (
                <VaulDrawer.Description className="text-[12.5px] text-[var(--color-ink-secondary)]">
                  {description}
                </VaulDrawer.Description>
              ) : null}
              {headerMeta ? <div className="pt-1">{headerMeta}</div> : null}
            </div>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              aria-label="关闭抽屉"
              className="tactile-press inline-flex size-7.5 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-control)] text-[var(--color-ink-secondary)] hover:bg-[var(--color-surface-muted)] hover:text-[var(--color-ink)]"
            >
              <X className="size-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
        </VaulDrawer.Content>
      </VaulDrawer.Portal>
    </VaulDrawer.Root>
  );
}
