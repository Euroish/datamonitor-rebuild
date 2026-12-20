import { PanelLeft, PanelRight } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import {
  Group,
  Panel,
  Separator,
  useDefaultLayout,
  usePanelRef,
} from "react-resizable-panels";
import { Drawer } from "./Drawer";

interface WorkspaceTerminalFrameProps {
  storageId: string;
  header?: ReactNode;
  leftRail?: ReactNode;
  leftRailTitle?: string;
  leftDefaultSize?: number | string;
  leftMinSize?: number | string;
  leftMaxSize?: number | string;
  defaultLeftCollapsed?: boolean;
  children: ReactNode;
  evidenceRail?: ReactNode;
  evidenceTitle?: string;
  evidenceOpen?: boolean;
  onEvidenceOpenChange?: (open: boolean) => void;
  evidenceDefaultSize?: number | string;
  evidenceMinSize?: number | string;
  evidenceMaxSize?: number | string;
  evidenceCount?: number | null;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

/**
 * TradingView-style 3-Zone Resizable Terminal Frame:
 * - Left collapsible Watchlist / Symbol / Directory rail (`[` shortcut)
 * - Center high-density Multi-Chart & Structural Analytics canvas
 * - Right collapsible Evidence & Inspector rail (`]` shortcut, Drawer fallback on <1024px)
 */
export function WorkspaceTerminalFrame({
  storageId,
  header,
  leftRail,
  leftRailTitle = "导航列表",
  leftDefaultSize = 264,
  leftMinSize = 212,
  leftMaxSize = "32%",
  defaultLeftCollapsed = false,
  children,
  evidenceRail,
  evidenceTitle = "证据核验",
  evidenceOpen = false,
  onEvidenceOpenChange,
  evidenceDefaultSize = "31%",
  evidenceMinSize = 300,
  evidenceMaxSize = "48%",
  evidenceCount,
}: WorkspaceTerminalFrameProps) {
  const [isDesktop, setIsDesktop] = useState(
    () => typeof window === "undefined" || window.matchMedia("(min-width: 1024px)").matches,
  );
  const [mobileLeftOpen, setMobileLeftOpen] = useState(false);
  const [leftCollapsed, setLeftCollapsed] = useState(defaultLeftCollapsed);

  const leftRef = usePanelRef();
  const showDesktopEvidence = Boolean(evidenceRail && evidenceOpen);

  const panelIds = [
    ...(leftRail ? ["left"] : []),
    "canvas",
    ...(showDesktopEvidence ? ["evidence"] : []),
  ];
  const layoutKey = panelIds.join(":");
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: `openfield-terminal:${storageId}:${layoutKey}`,
    panelIds,
    onlySaveAfterUserInteractions: true,
    storage: typeof window !== "undefined" ? window.localStorage : undefined,
  });

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const onChange = () => setIsDesktop(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (!isDesktop || !leftRail || !defaultLeftCollapsed) return;
    const raf = requestAnimationFrame(() => leftRef.current?.collapse());
    return () => cancelAnimationFrame(raf);
  }, [defaultLeftCollapsed, isDesktop, leftRail, leftRef]);

  const toggleLeft = () => {
    if (!leftRail) return;
    if (!isDesktop) {
      setMobileLeftOpen((v) => !v);
      return;
    }
    const handle = leftRef.current;
    if (!handle) return;
    if (handle.isCollapsed()) {
      handle.expand();
      setLeftCollapsed(false);
    } else {
      handle.collapse();
      setLeftCollapsed(true);
    }
  };

  const toggleRight = () => {
    if (!evidenceRail) return;
    onEvidenceOpenChange?.(!evidenceOpen);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isEditableElement(e.target)) return;
      if (e.key === "[" && leftRail) {
        e.preventDefault();
        toggleLeft();
      } else if (e.key === "]" && evidenceRail) {
        e.preventDefault();
        toggleRight();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  return (
    <div
      data-slot="terminal-frame"
      className="canvas-ambient flex h-full min-h-0 w-full min-w-0 flex-col"
    >
      {header ? (
        <div
          data-slot="terminal-header"
          className="surface-glass z-10 flex shrink-0 items-center justify-between gap-2 border-b border-[var(--color-border)] px-3 py-2 shadow-[0_1px_0_rgba(255,255,255,0.85)] sm:px-4"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {leftRail ? (
              <button
                type="button"
                onClick={toggleLeft}
                title={leftCollapsed ? "展开左侧栏 ([)" : "收起左侧栏 ([)"}
                aria-label={leftCollapsed ? `展开${leftRailTitle}` : `收起${leftRailTitle}`}
                className="tactile-press inline-flex size-7.5 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-control)] text-[var(--color-ink-secondary)] transition-colors hover:bg-[var(--color-inset)] hover:text-[var(--color-ink)]"
              >
                <PanelLeft className="size-4" />
              </button>
            ) : null}
            <div className="min-w-0 flex-1">{header}</div>
          </div>

          {evidenceRail ? (
            <button
              type="button"
              onClick={toggleRight}
              aria-pressed={evidenceOpen}
              title={evidenceOpen ? "收起右侧证据栏 (])" : "展开右侧证据栏 (])"}
              className={`tactile-press inline-flex h-7.5 shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] px-2.5 text-[12px] font-medium tabular-nums transition-colors ${
                evidenceOpen
                  ? "bg-[var(--color-accent-soft)] text-[var(--color-primary)] ring-1 ring-[var(--color-accent)]/25"
                  : "bg-[var(--color-inset)] text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
              }`}
            >
              <PanelRight className="size-3.5" />
              <span className="hidden sm:inline">{evidenceTitle}</span>
              {typeof evidenceCount === "number" ? (
                <span className="rounded-full bg-[var(--color-paper)] px-1.5 py-0.2 text-[11px] font-semibold text-[var(--color-ink)]">
                  {evidenceCount.toLocaleString("zh-CN")}
                </span>
              ) : null}
            </button>
          ) : null}
        </div>
      ) : null}

      {isDesktop ? (
        <div className="min-h-0 min-w-0 flex-1">
          <Group
            key={layoutKey}
            orientation="horizontal"
            defaultLayout={defaultLayout}
            onLayoutChanged={onLayoutChanged}
            className="h-full w-full"
          >
            {leftRail ? (
              <>
                <Panel
                  panelRef={leftRef}
                  id="left"
                  defaultSize={defaultLeftCollapsed ? 0 : leftDefaultSize}
                  minSize={leftMinSize}
                  maxSize={leftMaxSize}
                  collapsible
                  collapsedSize={0}
                  onResize={(size) => setLeftCollapsed(size.inPixels < 24)}
                  className="h-full min-h-0 overflow-hidden bg-[var(--color-paper)]"
                >
                  <aside
                    aria-label={leftRailTitle}
                    className="flex h-full min-h-0 flex-col overflow-y-auto"
                  >
                    {leftRail}
                  </aside>
                </Panel>
                <Separator
                  aria-label={`调整${leftRailTitle}宽度`}
                  className="group relative w-[5px] shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-[var(--color-accent)]/20 focus-visible:bg-[var(--color-accent)]/35 data-[separator=active]:bg-[var(--color-accent)]/35"
                >
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-[var(--color-border-strong)] group-hover:bg-[var(--color-accent)]"
                  />
                </Separator>
              </>
            ) : null}

            <Panel
              id="canvas"
              minSize="38%"
              className="h-full min-h-0 min-w-0 overflow-y-auto bg-[var(--color-canvas)]"
            >
              {children}
            </Panel>

            {showDesktopEvidence ? (
              <>
                <Separator
                  aria-label={`调整${evidenceTitle}宽度`}
                  className="group relative w-[5px] shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-[var(--color-accent)]/20 focus-visible:bg-[var(--color-accent)]/35 data-[separator=active]:bg-[var(--color-accent)]/35"
                >
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-[var(--color-border-strong)] group-hover:bg-[var(--color-accent)]"
                  />
                </Separator>
                <Panel
                  id="evidence"
                  defaultSize={evidenceDefaultSize}
                  minSize={evidenceMinSize}
                  maxSize={evidenceMaxSize}
                  className="h-full min-h-0 overflow-hidden bg-[var(--color-paper)]"
                >
                  <aside
                    aria-label={evidenceTitle}
                    className="flex h-full min-h-0 flex-col overflow-hidden"
                  >
                    {evidenceRail}
                  </aside>
                </Panel>
              </>
            ) : null}
          </Group>
        </div>
      ) : (
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          {children}

          {leftRail ? (
            <Drawer
              open={mobileLeftOpen}
              onOpenChange={setMobileLeftOpen}
              title={leftRailTitle}
            >
              <div className="max-h-[75dvh] overflow-y-auto">{leftRail}</div>
            </Drawer>
          ) : null}

          {evidenceRail ? (
            <Drawer
              open={evidenceOpen}
              onOpenChange={(next) => onEvidenceOpenChange?.(next)}
              size="wide"
              title={evidenceTitle}
            >
              <div className="h-[78dvh] overflow-hidden">{evidenceRail}</div>
            </Drawer>
          ) : null}
        </div>
      )}
    </div>
  );
}
