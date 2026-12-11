"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

export function LoginForm() {
  const router = useRouter();
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await fetch("/api/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }) });
    setBusy(false);
    if (r.ok) router.push("/console");
    else setError(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${r.status}`);
  }

  return (
    <form onSubmit={submit} style={{ display: "grid", gap: 10 }}>
      <label htmlFor="key">API key</label>
      <input id="key" type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} placeholder="ck_…" required />
      {error && <p className="error small" role="alert">{error}</p>}
      <button className="primary" disabled={busy || !key}>{busy ? "Checking…" : "Log in"}</button>
    </form>
  );
}
