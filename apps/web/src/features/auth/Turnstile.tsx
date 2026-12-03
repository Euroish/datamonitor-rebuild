import { useEffect, useRef, useState } from "react";

interface TurnstileApi {
  render: (container: HTMLElement, options: {
    sitekey: string;
    action: string;
    theme: string;
    size: string;
    callback: (token: string) => void;
    "expired-callback": () => void;
    "error-callback": () => boolean;
  }) => string;
  remove: (id: string) => void;
}

declare global {
  interface Window { turnstile?: TurnstileApi }
}

export function Turnstile({ siteKey, onProof }: { siteKey: string; onProof: (token: string) => void }) {
  const container = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let widget: string | undefined;
    const render = () => {
      widget = window.turnstile!.render(container.current!, {
        sitekey: siteKey, action: "register", theme: "light", size: "flexible",
        callback: token => { setFailed(false); onProof(token); },
        "expired-callback": () => onProof(""),
        "error-callback": () => { onProof(""); setFailed(true); return true; },
      });
    };
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.onload = render;
    script.onerror = () => setFailed(true);
    if (window.turnstile) render();
    else document.head.append(script);
    return () => {
      script.onload = null;
      script.onerror = null;
      script.remove();
      if (widget) window.turnstile?.remove(widget);
    };
  }, [siteKey, onProof]);

  return <div data-slot="registration-verification">
    <div ref={container} />
    {failed ? <p role="alert" className="text-[13px] text-[var(--color-ink-secondary)]">安全验证加载失败，请返回后重试。</p> : null}
  </div>;
}
