import { X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Drawer as VaulDrawer } from "vaul";

export interface DrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  headerMeta?: ReactNode;
  footer?: ReactNode;
  size?: "default" | "wide";
  children: ReactNode;
}

function useDrawerDirection(): "right" | "bottom" {
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1024 : true,
  );

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const listener = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    setIsDesktop(mq.matches);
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
  footer,
  size = "default",
  children,
}: DrawerProps) {
  const direction = useDrawerDirection();
  const widthClass =
    size === "wide"
      ? "w-[min(548px,calc(100vw-20px))]"
      : "w-[min(488px,calc(100vw-20px))]";

  return (
    <VaulDrawer.Root open={open} onOpenChange={onOpenChange} direction={direction}>
      <VaulDrawer.Portal>
        <VaulDrawer.Overlay className="fixed inset-0 z-40 bg-[#1C1917]/24 backdrop-blur-[2px]" />
        <VaulDrawer.Content
          data-slot="evidence-drawer"
          className={
            direction === "right"
              ? `fixed top-2.5 right-2.5 bottom-2.5 z-50 flex ${widthClass} flex-col overflow-hidden rounded-[var(--radius-sheet)] bg-[var(--color-paper)] shadow-[var(--shadow-drawer)] ring-1 ring-[var(--color-border-strong)] outline-none`
              : "fixed right-0 bottom-0 left-0 z-50 flex max-h-[90dvh] flex-col overflow-hidden rounded-t-[22px] bg-[var(--color-paper)] shadow-[var(--shadow-drawer)] ring-1 ring-[var(--color-border-strong)] outline-none"
          }
        >
          {direction === "bottom" ? (
            <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-[#1C1917]/15" />
          ) : null}

          <div className="shrink-0 border-b border-[var(--color-border-subtle)] bg-[var(--color-canvas)]/75 px-6 pt-5 pb-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1 space-y-1">
                <VaulDrawer.Title className="text-[16px] font-semibold tracking-[-0.02em] text-[var(--color-ink)]">
                  {title}
                </VaulDrawer.Title>
                {description ? (
                  <VaulDrawer.Description className="text-[12.5px] leading-[1.55] text-[var(--color-ink-secondary)]">
                    {description}
                  </VaulDrawer.Description>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => onOpenChange(false)}
                aria-label="关闭抽屉"
                className="tactile-press inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--color-paper)] text-[var(--color-ink-secondary)] ring-1 ring-[var(--color-border)] hover:bg-[var(--color-inset)] hover:text-[var(--color-ink)]"
              >
                <X className="size-4" />
              </button>
            </div>
            {headerMeta ? <div className="mt-3">{headerMeta}</div> : null}
          </div>

          <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>

          {footer ? (
            <div className="shrink-0 border-t border-[var(--color-border-subtle)] bg-[var(--color-canvas)]/85 px-6 py-3.5">
              {footer}
            </div>
          ) : null}
        </VaulDrawer.Content>
      </VaulDrawer.Portal>
    </VaulDrawer.Root>
  );
}
