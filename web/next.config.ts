import type { NextConfig } from "next";

const config: NextConfig = {
  poweredByHeader: false,
  outputFileTracingIncludes: { "/docs/[[...slug]]": ["./content/docs/**"] },
};

export default config;
