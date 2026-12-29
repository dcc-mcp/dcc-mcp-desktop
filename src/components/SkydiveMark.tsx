interface SkydiveMarkProps {
  size?: number;
  className?: string;
  title?: string;
}

/** DCC Skydive brand mark. It is deliberately distinct from the live-call phone icon. */
export function SkydiveMark({ size = 15, className, title }: SkydiveMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
    >
      {title && <title>{title}</title>}
      <path d="M3.5 8.5c2.1-3 5-4.5 8.5-4.5s6.4 1.5 8.5 4.5" />
      <path d="M3.5 8.5h17" />
      <path d="M6.5 8.5 10 17m7.5-8.5L14 17" />
      <path d="M10 17h4l1.4 2.8h-6.8L10 17Z" />
      <circle cx="12" cy="13" r="1.35" fill="currentColor" stroke="none" />
    </svg>
  );
}
