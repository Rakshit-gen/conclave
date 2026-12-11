import { redirect } from "next/navigation";
import { Shell } from "@/components/console/Shell";
import { API_URL, session, whoami } from "@/lib/upstream";

export const dynamic = "force-dynamic";

export default async function GatedLayout({ children }: { children: React.ReactNode }) {
  const { key, namespace } = await session();
  if (!key) redirect("/console/login");
  const me = await whoami(key, namespace);
  if (!me) redirect("/console/login?expired=1");
  return <Shell me={me} server={API_URL}>{children}</Shell>;
}
