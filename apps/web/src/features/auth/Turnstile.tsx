import { CheckCircle2, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/ui/Button";

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      action: string;
      theme: string;
      size: string;
      callback: (token: string) => void;
      "expired-callback": () => void;
      "error-callback": () => boolean;
    },
  ) => string;
  remove: (id: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

export function Turnstile({
  siteKey,
  action = "register",
  onProof,
}: {
  siteKey: string;
  action?: "register" | "reset" | "verify";
  onProof: (token: string) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "verified" | "failed">("loading");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let widget: string | undefined;
    let cancelled = false;
    setStatus("loading");

    const renderWidget = () => {
      if (cancelled || !container.current || !window.turnstile) return;
      container.current.innerHTML = "";
      setStatus("ready");
      widget = window.turnstile.render(container.current, {
        sitekey: siteKey,
        action,
        theme: "light",
        size: "flexible",
        callback: (token) => {
          if (cancelled) return;
          setStatus("verified");
          onProof(token);
        },
        "expired-callback": () => {
          if (cancelled) return;
          setStatus("ready");
          onProof("");
        },
        "error-callback": () => {
          if (cancelled) return true;
          onProof("");
          setStatus("failed");
          return true;
        },
      });
    };

    if (window.turnstile) {
      renderWidget();
      return () => {
        cancelled = true;
        if (widget) window.turnstile?.remove(widget);
      };
    }

    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.onload = renderWidget;
    script.onerror = () => {
      if (!cancelled) setStatus("failed");
    };
    document.head.append(script);

    return () => {
      cancelled = true;
      script.onload = null;
      script.onerror = null;
      script.remove();
      if (widget) window.turnstile?.remove(widget);
    };
  }, [siteKey, onProof, attempt, action]);

  return (
    <div data-slot="registration-verification" className="space-y-2">
      <div ref={container} className="min-h-[65px]" />
      {status === "loading" ? (
        <p className="text-[12px] text-[var(--color-ink-muted)]">正在加载安全验证组件…</p>
      ) : null}
      {status === "verified" ? (
        <p className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--color-positive)]">
          <CheckCircle2 className="size-3.5" />
          <span>安全验证已通过</span>
        </p>
      ) : null}
      {status === "failed" ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] bg-[var(--color-inset)] px-3 py-2 text-[12.5px] text-[var(--color-ink-secondary)]"
        >
          <span>安全验证加载失败，请重试。</span>
          <Button
            size="xs"
            variant="secondary"
            onClick={() => {
              onProof("");
              setAttempt((n) => n + 1);
            }}
            icon={<RefreshCw className="size-3" />}
          >
            重新加载
          </Button>
        </div>
      ) : null}
    </div>
  );
}
