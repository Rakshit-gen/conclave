// The raven: Odin's Muninn ("memory") flies out and comes back with what it
// saw. Here it carries the orange event dot, the call it will never forget.
const BODY = "M4.5 32c.2-5.6 1-10.4 2.8-14.4C9.4 12.6 12.6 8 17.4 7c2.6-.5 4.6.3 6 1.6 2.6.6 4.9 1.9 6.3 4 .4.6.1 1.2-.5 1.2-2.4 0-4.6.4-6.4 1.3-1 .5-1.6 1.2-1.8 2.2l-.3 1.6 2 1.1-2.6.9 1.4 1.5-2.6.6.8 2.2c.6 2.5.7 5 .4 7.8z";

export function Raven({ size = 20, eye = "var(--paper)" }: { size?: number; eye?: string }) {
  return (
    <svg width={size} height={size} viewBox="3 5 29 27" aria-hidden="true">
      <path d={BODY} fill="currentColor" />
      <circle cx="18.2" cy="11" r="1.5" fill={eye} />
      <circle cx="18.5" cy="10.9" r=".75" fill="currentColor" />
      <circle cx="27.6" cy="15.8" r="2.5" fill="var(--accent)" />
    </svg>
  );
}

export const Logo = Raven;
export { BODY as RAVEN_PATH };
