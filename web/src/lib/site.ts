// The site's public address: set NEXT_PUBLIC_SITE_URL, or Vercel fills in the
// production domain at build time. Null in local builds.
export const SITE_URL: string | null =
  process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") ??
  (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : null);

export const SCRIPT_URL = "https://raw.githubusercontent.com/Rakshit-gen/conclave/main/install.sh";

// `curl -fsSL <site>/install | sh` once deployed; the GitHub URL until then.
export const INSTALL = `curl -fsSL ${SITE_URL ? `${SITE_URL}/install` : SCRIPT_URL} | sh`;
