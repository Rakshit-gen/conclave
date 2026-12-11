"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useState } from "react";
import { Logo } from "@/components/Logo";
import { can, type Me } from "@/lib/types";
import { usePoll } from "@/lib/client";
import "./console.css";

const MeContext = createContext<Me | null>(null);
export const useMe = () => useContext(MeContext);

const NAV: { href: string; label: string; role?: "admin" }[] = [
  { href: "/console", label: "Overview" },
  { href: "/console/runs", label: "Runs" },
  { href: "/console/approvals", label: "Approvals" },
  { href: "/console/agents", label: "Agents" },
  { href: "/console/topology", label: "Topology" },
  { href: "/console/workers", label: "Workers" },
  { href: "/console/keys", label: "Keys and access", role: "admin" },
];

export function Shell({ me, server, children }: { me: Me; server: string; children: React.ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const approvals = usePoll<{ items: unknown[] }>("/v1/approvals", 10000);
  const pending = approvals.data?.items.length ?? 0;

  async function logout() {
    await fetch("/api/session", { method: "DELETE" });
    router.push("/console/login");
  }

  return (
    <MeContext.Provider value={me}>
      <div className="console">
        <aside className={open ? "side open" : "side"}>
          <div className="side-head">
            <Link href="/" className="logo"><Logo /> Conclave</Link>
            <button className="menu" aria-expanded={open} aria-controls="console-nav" onClick={() => setOpen(!open)}>
              Menu
            </button>
          </div>
          <nav id="console-nav" aria-label="Console">
            {NAV.filter((i) => !i.role || can(me, i.role)).map((i) => {
              const active = i.href === "/console" ? path === i.href : path.startsWith(i.href);
              return (
                <Link key={i.href} href={i.href} aria-current={active ? "page" : undefined} onClick={() => setOpen(false)}>
                  {i.label}
                  {i.href === "/console/approvals" && pending > 0 && <span className="count">{pending}</span>}
                </Link>
              );
            })}
          </nav>
          <div className="side-foot small">
            {me.role === "owner" ? <NamespacePicker current={me.namespace} /> : <div>Namespace <b>{me.namespace}</b></div>}
            <div className="muted" title={server}>{me.name} · {me.role}</div>
            <button onClick={logout}>Log out</button>
          </div>
        </aside>
        <main className="main">{children}</main>
      </div>
    </MeContext.Provider>
  );
}

function NamespacePicker({ current }: { current: string }) {
  const { data } = usePoll<{ items: { name: string }[] }>("/v1/namespaces", 0);
  const names = data?.items.map((n) => n.name) ?? [current];
  if (!names.includes(current)) names.push(current);
  async function pick(namespace: string) {
    await fetch("/api/session", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ namespace }) });
    window.location.reload();
  }
  return (
    <label className="ns">
      Namespace{" "}
      <select value={current} onChange={(e) => pick(e.target.value)}>
        {names.map((n) => <option key={n}>{n}</option>)}
      </select>
    </label>
  );
}
