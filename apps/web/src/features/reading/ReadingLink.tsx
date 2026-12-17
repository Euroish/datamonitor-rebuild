import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Link, useLocation } from "react-router";

// The library scrolls inside <main>, outside the router's window restoration.
let bookmark: { entry: string; href: string; section: string; top: number } | undefined;

export function ReadingLink({ to, children, className }: {
  to: string;
  children: ReactNode;
  className: string;
}) {
  const { key, pathname } = useLocation();
  const ref = useRef<HTMLAnchorElement>(null);
  const plaza = pathname === "/topics" || pathname === "/communities";
  const section = (link: HTMLAnchorElement) =>
    link.closest("details")?.querySelector("summary")?.textContent ??
    link.closest("section[id]")?.id ?? "";

  useLayoutEffect(() => {
    const link = ref.current!;
    if (bookmark?.entry !== key || bookmark.href !== to || bookmark.section !== section(link)) return;
    for (let panel = link.closest("details"); panel; panel = panel.parentElement?.closest("details") ?? null) {
      panel.open = true;
    }
    link.focus({ preventScroll: true });
    link.closest("main")!.scrollTop += link.getBoundingClientRect().top - bookmark.top;
    bookmark = undefined;
  }, [key, to]);

  return (
    <Link ref={ref} to={to} className={className}
      state={{ readingOrigin: plaza ? "社区广场" : "社区全貌" }}
      onClick={e => {
        if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        bookmark = {
          entry: key, href: to, section: section(e.currentTarget),
          top: e.currentTarget.getBoundingClientRect().top,
        };
      }}>
      {children}
    </Link>
  );
}
