import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { marked } from "marked";
import { allDocs } from "@/lib/docs";

export const dynamicParams = false;

export function generateStaticParams() {
  return allDocs().map((d) => ({ slug: d.slug ? [d.slug] : [] }));
}

type Props = { params: Promise<{ slug?: string[] }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const slug = (await params).slug?.join("/") ?? "";
  return { title: allDocs().find((d) => d.slug === slug)?.title ?? "Docs" };
}

export default async function DocPage({ params }: Props) {
  const slug = (await params).slug?.join("/") ?? "";
  const docs = allDocs();
  const doc = docs.find((d) => d.slug === slug);
  if (!doc) notFound();
  // Our own markdown from content/docs, rendered at build time.
  const html = await marked.parse(doc.body);
  return (
    <main className="wrap docs">
      <nav aria-label="Docs" className="docs-nav">
        {docs.map((d) => (
          <Link key={d.slug} href={`/docs${d.slug ? `/${d.slug}` : ""}`} aria-current={d.slug === slug ? "page" : undefined}>{d.title}</Link>
        ))}
        <a href="https://github.com/Rakshit-gen/conclave">Source</a>
      </nav>
      <article className="prose" dangerouslySetInnerHTML={{ __html: html }} />
    </main>
  );
}
