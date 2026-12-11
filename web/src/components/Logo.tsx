// Three nodes converging on one: the mark is the delegation graph itself.
export function Logo({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true">
      <path d="M3 4 L10 16 M10 3 L10 16 M17 4 L10 16" stroke="currentColor" strokeWidth="1.6" fill="none" />
      <circle cx="3" cy="4" r="2" fill="currentColor" />
      <circle cx="10" cy="3" r="2" fill="currentColor" />
      <circle cx="17" cy="4" r="2" fill="currentColor" />
      <circle cx="10" cy="16" r="2.6" fill="var(--accent)" />
    </svg>
  );
}
