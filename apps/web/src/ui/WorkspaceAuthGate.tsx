import { ArrowRight, LogIn, Sparkles, type LucideIcon } from "lucide-react";
import { Button } from "./Button";
import { MotionReveal } from "./MotionPrimitives";

interface AuthGateFeature {
  icon: LucideIcon;
  title: string;
  desc: string;
}

/**
 * Dimensional empty/unauthenticated workspace gate with feature preview cards and primary login CTA.
 */
export function WorkspaceAuthGate({
  badge,
  title,
  description,
  features,
  onSignIn,
  ctaLabel = "立即登录以继续",
  secondaryAction,
}: {
  badge: string;
  title: string;
  description: string;
  features: readonly AuthGateFeature[];
  onSignIn: () => void;
  ctaLabel?: string;
  secondaryAction?: React.ReactNode;
}) {
  return (
    <div className="canvas-ambient flex h-full min-h-0 flex-1 items-center justify-center overflow-y-auto p-5 sm:p-8">
      <MotionReveal className="surface-card relative w-full max-w-[780px] overflow-hidden p-6 sm:p-8">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 -right-24 size-72 rounded-full opacity-60 blur-3xl"
          style={{
            background: "radial-gradient(circle, rgba(99,81,204,0.22) 0%, rgba(37,99,235,0.08) 55%, transparent 72%)",
          }}
        />
        <div className="relative z-10 space-y-6">
          <div className="space-y-2.5">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--color-accent-soft)] px-3 py-1 text-[11.5px] font-semibold text-[var(--color-accent-ink)]">
              <Sparkles className="size-3.5" />
              {badge}
            </span>
            <h1 className="text-[22px] font-bold tracking-[-0.025em] text-[var(--color-ink)] sm:text-[25px]">
              {title}
            </h1>
            <p className="max-w-[60ch] text-[13.5px] leading-relaxed text-[var(--color-ink-secondary)]">
              {description}
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            {features.map((feat, idx) => {
              const Icon = feat.icon;
              return (
                <MotionReveal
                  key={feat.title}
                  index={idx + 1}
                  className="rounded-[14px] border border-[var(--color-border)] bg-[var(--color-canvas)]/80 p-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.9)]"
                >
                  <div className="mb-2 inline-flex size-8 items-center justify-center rounded-[10px] bg-[var(--color-paper)] text-[var(--color-accent)] shadow-[var(--shadow-xs)]">
                    <Icon className="size-4" />
                  </div>
                  <div className="text-[13px] font-semibold text-[var(--color-ink)]">{feat.title}</div>
                  <p className="mt-1 text-[12px] leading-relaxed text-[var(--color-ink-secondary)]">{feat.desc}</p>
                </MotionReveal>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button
              variant="primary"
              onClick={onSignIn}
              icon={<LogIn className="size-4" />}
              className="h-10 rounded-[11px] px-5 text-[13.5px]"
            >
              {ctaLabel}
              <ArrowRight className="ml-0.5 size-3.5" />
            </Button>
            {secondaryAction}
          </div>
        </div>
      </MotionReveal>
    </div>
  );
}
