"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Logo } from "@/components/Logo";

const LINKS = [
  { href: "/docs", label: "Docs" },
  { href: "/docs/how-it-works", label: "How it works", opt: true },
  { href: "/benchmarks", label: "Benchmarks" },
];

export function SiteHeader() {
  const path = usePathname();
  return (
    <header className="top">
      <div className="wrap">
        <Link href="/" className="logo"><Logo /> Conclave</Link>
        <nav aria-label="Site">
          {LINKS.map((l) => (
            <Link key={l.href} href={l.href} className={l.opt ? "opt" : undefined} aria-current={path === l.href || (l.href === "/docs" && path.startsWith("/docs/") && path !== "/docs/how-it-works") ? "page" : undefined}>{l.label}</Link>
          ))}
          <a href="https://github.com/Rakshit-gen/conclave">GitHub</a>
        </nav>
        <Link href="/console" className="btn primary end">Console</Link>
      </div>
    </header>
  );
}
