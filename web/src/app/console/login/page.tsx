import type { Metadata } from "next";
import { LoginForm } from "./LoginForm";
import { API_URL } from "@/lib/upstream";

export const metadata: Metadata = { title: "Log in" };

export default async function Login({ searchParams }: { searchParams: Promise<{ expired?: string }> }) {
  const { expired } = await searchParams;
  return (
    <main className="wrap" style={{ maxWidth: 460, paddingTop: "12vh" }}>
      <h1 style={{ fontSize: "1.5rem" }}>Log in to the console</h1>
      <p className="muted small">
        Paste an API key for the Conclave server at <code>{API_URL}</code>. Create one with{" "}
        <code>conclave keys create --name you --role admin</code>. The key is kept in an httpOnly cookie
        and sent only to that server.
      </p>
      {expired && <p className="error small">Your key was rejected. It may have been revoked.</p>}
      <LoginForm />
    </main>
  );
}
