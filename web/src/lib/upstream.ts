import { cookies } from "next/headers";

// The dashboard only ever talks to one Conclave server, fixed at deploy time.
// Taking the URL from the login form would turn this proxy into an open relay.
export const API_URL = (process.env.CONCLAVE_API_URL ?? "http://localhost:8233").replace(/\/$/, "");
export const KEY_COOKIE = "conclave_key";
export const NS_COOKIE = "conclave_ns";

export async function session() {
  const jar = await cookies();
  return { key: jar.get(KEY_COOKIE)?.value, namespace: jar.get(NS_COOKIE)?.value };
}

export function upstreamHeaders(key: string, namespace?: string): Record<string, string> {
  const h: Record<string, string> = { Authorization: `Bearer ${key}` };
  if (namespace) h["X-Conclave-Namespace"] = namespace;
  return h;
}

export type Me = { key_id: string; name: string; role: "viewer" | "operator" | "admin" | "owner"; namespace: string };

export async function whoami(key: string, namespace?: string): Promise<Me | null> {
  try {
    const r = await fetch(`${API_URL}/v1/me`, { headers: upstreamHeaders(key, namespace), cache: "no-store" });
    return r.ok ? ((await r.json()) as Me) : null;
  } catch {
    return null;
  }
}
