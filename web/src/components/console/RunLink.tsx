import Link from "next/link";

export const runHref = (id: string) => `/console/runs/${id.split("/").map(encodeURIComponent).join("/")}`;

export function RunLink({ id }: { id: string }) {
  return <Link href={runHref(id)} className="mono small">{id}</Link>;
}
