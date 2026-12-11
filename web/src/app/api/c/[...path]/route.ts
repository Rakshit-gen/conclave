import { NextResponse } from "next/server";
import { API_URL, session, upstreamHeaders } from "@/lib/upstream";

// Forwards /api/c/v1/... to the Conclave server with the session's key. The
// key stays in an httpOnly cookie and never reaches browser JavaScript.
async function forward(req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  if (path[0] !== "v1") return NextResponse.json({ detail: "not found" }, { status: 404 });
  const { key, namespace } = await session();
  if (!key) return NextResponse.json({ detail: "not logged in" }, { status: 401 });

  const url = new URL(req.url);
  const target = `${API_URL}/${path.map(encodeURIComponent).join("/")}${url.search}`;
  const headers = upstreamHeaders(key, namespace);
  const ct = req.headers.get("content-type");
  if (ct) headers["Content-Type"] = ct;
  const accept = req.headers.get("accept");
  if (accept) headers["Accept"] = accept;

  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method: req.method,
      headers,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : await req.text(),
      cache: "no-store",
      signal: req.signal,
    });
  } catch {
    return NextResponse.json({ detail: `Conclave server at ${API_URL} is unreachable` }, { status: 502 });
  }
  const out = new Headers();
  for (const h of ["content-type", "retry-after", "cache-control"]) {
    const v = upstream.headers.get(h);
    if (v) out.set(h, v);
  }
  if (out.get("content-type")?.startsWith("text/event-stream")) out.set("X-Accel-Buffering", "no");
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

export const GET = forward;
export const POST = forward;
export const DELETE = forward;
export const dynamic = "force-dynamic";
