import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.join(process.cwd(), "content", "docs");

export type Doc = { slug: string; title: string; order: number; body: string };

export function allDocs(): Doc[] {
  return readdirSync(DIR).filter((f) => f.endsWith(".md")).map((f) => {
    const raw = readFileSync(path.join(DIR, f), "utf8");
    const m = raw.match(/^---\n([\s\S]*?)\n---\n/);
    const meta = Object.fromEntries((m?.[1] ?? "").split("\n").map((l) => l.split(/:\s*/, 2)));
    return { slug: f === "index.md" ? "" : f.replace(/\.md$/, ""), title: meta.title ?? f, order: Number(meta.order ?? 99), body: m ? raw.slice(m[0].length) : raw };
  }).sort((a, b) => a.order - b.order);
}
