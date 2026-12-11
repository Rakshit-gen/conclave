import { NextResponse } from "next/server";
import { API_URL, KEY_COOKIE, NS_COOKIE, whoami } from "@/lib/upstream";

const cookie = {
  httpOnly: true,
  sameSite: "strict" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
  maxAge: 60 * 60 * 24 * 14,
};

// Log in: check the key against the server before storing it.
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { key?: string; namespace?: string };
  const key = body.key?.trim() ?? "";
  if (!/^ck_[A-Za-z0-9]+_[A-Za-z0-9_-]+$/.test(key)) {
    return NextResponse.json({ error: "That doesn't look like a Conclave key (ck_<id>_<secret>)." }, { status: 400 });
  }
  const me = await whoami(key);
  if (!me) {
    return NextResponse.json({ error: `The server at ${API_URL} rejected this key, or isn't reachable.` }, { status: 401 });
  }
  const res = NextResponse.json(me);
  res.cookies.set(KEY_COOKIE, key, cookie);
  res.cookies.delete(NS_COOKIE);
  return res;
}

// Switch namespace (owner keys only; the server ignores the header otherwise).
export async function PATCH(req: Request) {
  const { namespace } = (await req.json().catch(() => ({}))) as { namespace?: string };
  const res = NextResponse.json({ ok: true });
  if (namespace && /^[a-z0-9][a-z0-9-]{0,62}$/.test(namespace)) res.cookies.set(NS_COOKIE, namespace, cookie);
  else res.cookies.delete(NS_COOKIE);
  return res;
}

export async function DELETE() {
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(KEY_COOKIE);
  res.cookies.delete(NS_COOKIE);
  return res;
}
