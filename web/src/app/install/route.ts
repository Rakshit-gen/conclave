import { SCRIPT_URL } from "@/lib/site";

// `curl -fsSL <site>/install | sh`: -L follows this to the script on GitHub,
// so there is one copy of it, in the repo.
export function GET() {
  return Response.redirect(SCRIPT_URL, 302);
}
