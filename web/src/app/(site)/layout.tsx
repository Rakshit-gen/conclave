import { SiteHeader } from "@/components/site/SiteHeader";
import "./site.css";

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="site-light">
      <SiteHeader />
      {children}
      <footer className="site">
        <div className="wrap spread">
          <span>Conclave 0.2 · MIT licensed</span>
          <span><a href="https://github.com/Rakshit-gen/conclave">Source</a> · <a href="https://github.com/Rakshit-gen/conclave/issues">Issues</a> · <a href="https://github.com/Rakshit-gen/conclave/blob/main/docs/audit-2026-12.md">0.1 audit</a></span>
        </div>
      </footer>
    </div>
  );
}
