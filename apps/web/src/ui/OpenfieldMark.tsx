export function OpenfieldMark() {
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-7 items-center justify-center rounded-[9px] bg-[var(--color-primary)] text-[var(--color-primary-foreground)] shadow-[var(--shadow-xs)]"
    >
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
        <path
          d="M2.5 4.25H13.5M4.5 8H11.5M6.75 11.75H9.25"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}
