import Link from "next/link";
import { BenchBars } from "@/components/site/BenchBars";
import { CopyLine } from "@/components/site/CopyLine";
import { CodeWalk } from "@/components/site/CodeWalk";
import { CountUp } from "@/components/site/CountUp";
import { HeroThread } from "@/components/site/HeroThread";
import { InstallTabs } from "@/components/site/InstallTabs";
import { HeroField } from "@/components/site/HeroField";
import { HeroThreads } from "@/components/site/HeroThreads";
import { loadBench } from "@/lib/bench";
import { INSTALL } from "@/lib/site";

const BREAKS: [string, string][] = [
  ["The server crashes", "Another worker picks up from the last saved step."],
  ["You redeploy mid-run", "Runs carry on after the deploy."],
  ["A model API is flaky", "The call is retried with backoff."],
  ["Someone takes 3 days to approve", "The run waits. No worker is tied up."],
];

const GOOD = ["Agents that call paid models or tools", "Flows that wait on a person", "Teams that already run Postgres"];
const NOT_YET = ["TypeScript, Go or Java workflows", "Millions of steps per second", "SSO for the console"];

export default function Home() {
  const bench = loadBench();
  const best = Math.max(...bench.filter((r) => r.engine.startsWith("Conclave")).map((r) => r.steady));
  // Conclave / DBOS per workload, from the same rows the bars use
  const ratios = [...new Set(bench.map((r) => r.config))].map((c) => {
    const of = (e: string) => bench.find((r) => r.config === c && r.engine.startsWith(e))?.steady ?? NaN;
    return of("Conclave") / of("DBOS");
  }).filter(Number.isFinite);
  const lo = Math.min(...ratios), hi = Math.max(...ratios);
  return (
    <main>
      <section className="hero">
        <HeroField />
        <div className="wrap hero-inner hero-center">
          <h1>Durable agent workflows on&nbsp;Postgres</h1>
          <p className="lede">Write plain async Python. If a worker crashes, the run picks up where it stopped and no finished step runs again.</p>
          <div className="row hero-cta">
            <Link className="btn primary" href="/docs">Quickstart</Link>
            <a className="btn ghost" href="https://github.com/Rakshit-gen/conclave">GitHub</a>
          </div>
          <div className="hero-install"><CopyLine text={INSTALL} /></div>
          <dl className="facts facts-3">
            <div><dt><CountUp to={Math.round(best)} /></dt><dd>steps per second on a laptop (<Link href="/benchmarks">method</Link>)</dd></div>
            <div><dt>0</dt><dd>duplicate steps with workers killed every 100ms</dd></div>
            <div><dt>1</dt><dd>thing to run: your Postgres</dd></div>
          </dl>
        </div>
      </section>

      <section className="band">
        <CodeWalk />
      </section>

      <section className="band crash">
        <div className="wrap"><h2>When something breaks</h2></div>
        <div className="crash-stage">
          <HeroThreads />
          <div className="wrap"><HeroThread /></div>
        </div>
        <div className="wrap">
          <div className="gtable">
            {BREAKS.map(([when, then]) => (
              <div key={when} className="grow grow-2">
                <span className="g-when">{when}</span>
                <span className="g-then">{then}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="band">
        <div className="wrap side">
          <div>
            <h2>Fast enough</h2>
            <p className="big-stat">{lo.toFixed(1)}× to {hi.toFixed(1)}×</p>
            <p className="muted">the throughput of DBOS on the same laptop and Postgres, with every run completed.</p>
            <p className="small"><Link href="/benchmarks">Full numbers and method →</Link></p>
          </div>
          <BenchBars rows={bench} />
        </div>
      </section>

      <section className="band">
        <div className="wrap">
          <div className="fit">
            <div>
              <h3>Good for</h3>
              <ul>{GOOD.map((a) => <li key={a}><b>{a}</b></li>)}</ul>
            </div>
            <div>
              <h3>Not yet</h3>
              <ul className="not">{NOT_YET.map((a) => <li key={a}><b>{a}</b></li>)}</ul>
            </div>
          </div>
        </div>
      </section>

      <section className="band end-cta">
        <div className="wrap side">
          <div>
            <h2>Running in two minutes</h2>
            <p className="muted">Install, then <code>conclave dev</code> starts the API, a worker and a demo workflow.</p>
            <div className="row"><Link className="btn primary" href="/docs">Read the quickstart</Link><Link className="btn ghost" href="/docs/how-it-works">How it works</Link></div>
          </div>
          <InstallTabs />
        </div>
      </section>
    </main>
  );
}
