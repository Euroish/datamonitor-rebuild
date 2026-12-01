import { EditorialDialog } from "./Dialog";

interface ImageLightboxProps {
  src: string | null;
  caption: string;
  onClose: () => void;
}

/**
 * Click-to-zoom editorial image viewer built on the shared accessible Dialog primitive.
 */
export function ImageLightbox({ src, caption, onClose }: ImageLightboxProps) {
  return (
    <EditorialDialog
      open={src !== null}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="原图预览"
      description={caption}
      maxWidthClass="max-w-[920px]"
    >
      {src ? (
        <div className="overflow-hidden rounded-[var(--radius-panel)] bg-[var(--color-inset)] ring-1 ring-[var(--color-border-subtle)]">
          <img
            src={src}
            alt={caption}
            referrerPolicy="no-referrer"
            className="max-h-[72dvh] w-full object-contain"
          />
        </div>
      ) : null}
    </EditorialDialog>
  );
}
