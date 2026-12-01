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
    typeof window !== "undefined" ? window.innerWidth >= 768 : true,
  );

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 768px)");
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
  children,
}: DrawerProps) {
  const direction = useDrawerDirection();

  return (
    <VaulDrawer.Root open={open} onOpenChange={onOpenChange} direction={direction}>
      <VaulDrawer.Portal>
        <VaulDrawer.Overlay className="fixed inset-0 z-40 bg-[#1C1917]/20 backdrop-blur-[1.5px]" />
        <VaulDrawer.Content
          data-slot="evidence-drawer"
          className={
            direction === "right"
              ? "fixed top-2.5 right-2.5 bottom-2.5 z-50 flex w-[min(468px,calc(100vw-20px))] flex-col rounded-[var(--radius-sheet)] bg-[var(--color-paper)] shadow-[var(--shadow-drawer)] ring-1 ring-[var(--color-border)] outline-none"
              : "fixed right-0 bottom-0 left-0 z-50 flex max-h-[88dvh] flex-col rounded-t-[20px] bg-[var(--color-paper)] shadow-[var(--shadow-drawer)] ring-1 ring-[var(--color-border)] outline-none"
          }
        >
          {direction === "bottom" ? (
            <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-[#1C1917]/15" />
          ) : null}

          <div className="flex items-start justify-between gap-3 border-b border-[var(--color-border-subtle)] px-6 py-4">
            <div className="min-w-0 flex-1 space-y-1">
              <VaulDrawer.Title className="text-[15.5px] font-semibold tracking-[-0.018em] text-[var(--color-ink)]">
                {title}
              </VaulDrawer.Title>
              {description ? (
                <VaulDrawer.Description className="text-[12.5px] text-[var(--color-ink-muted)]">
                  {description}
                </VaulDrawer.Description>
              ) : null}
              {headerMeta ? <div className="pt-1.5">{headerMeta}</div> : null}
            </div>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              aria-label="关闭抽屉"
              className="tactile-press inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--color-ink-secondary)] hover:bg-[var(--color-inset)] hover:text-[var(--color-ink)]"
            >
              <X className="size-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
        </VaulDrawer.Content>
      </VaulDrawer.Portal>
    </VaulDrawer.Root>
  );
}
