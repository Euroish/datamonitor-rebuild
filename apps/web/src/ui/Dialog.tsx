import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";

interface EditorialDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  maxWidthClass?: string;
  children: ReactNode;
}

/**
 * Accessible `@base-ui/react/dialog` modal for protected-focus flows only
 * (on-demand sign-in, MFA challenge, image lightbox). Never use for routine info.
 */
export function EditorialDialog({
  open,
  onOpenChange,
  title,
  description,
  maxWidthClass = "max-w-[420px]",
  children,
}: EditorialDialogProps) {
  return (
    <BaseDialog.Root open={open} onOpenChange={onOpenChange}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="fixed inset-0 z-50 bg-[#1C1917]/28 backdrop-blur-[2px] transition-opacity duration-200 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <BaseDialog.Popup
            data-slot="editorial-dialog"
            className={`w-full ${maxWidthClass} rounded-[var(--radius-sheet)] bg-[var(--color-paper)] p-6 text-[var(--color-ink)] shadow-[var(--shadow-float)] ring-1 ring-[var(--color-border)] transition-all duration-200 ease-[var(--sift-ease-out)] outline-none data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0 data-[starting-style]:scale-[0.97] data-[starting-style]:opacity-0`}
          >
            <div className="mb-4 flex items-start justify-between gap-3">
              <div className="space-y-1">
                <BaseDialog.Title className="text-[16px] font-semibold tracking-[-0.02em] text-[var(--color-ink)]">
                  {title}
                </BaseDialog.Title>
                {description ? (
                  <BaseDialog.Description className="text-[12.5px] leading-relaxed text-[var(--color-ink-muted)]">
                    {description}
                  </BaseDialog.Description>
                ) : null}
              </div>
              <BaseDialog.Close
                aria-label="关闭窗口"
                className="tactile-press inline-flex size-7.5 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--color-ink-secondary)] hover:bg-[var(--color-inset)] hover:text-[var(--color-ink)]"
              >
                <X className="size-4" />
              </BaseDialog.Close>
            </div>

            {children}
          </BaseDialog.Popup>
        </div>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}
