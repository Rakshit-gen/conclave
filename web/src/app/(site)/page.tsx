import Link from "next/link";
import { BenchBars } from "@/components/site/BenchBars";
import { CopyLine } from "@/components/site/CopyLine";
import { DurableDemo } from "@/components/site/DurableDemo";
import { FeatureTabs } from "@/components/site/FeatureTabs";
import { InstallTabs } from "@/components/site/InstallTabs";
import { RunReel } from "@/components/site/RunReel";
import { HeroThreads } from "@/components/site/HeroThreads";
import { loadBench } from "@/lib/bench";

const INSTALL = 'pip install "conclave[postgres] @ git+https://github.com/Rakshit-gen/conclave"';

const EXAMPLE = `@engine.workflow()
async def launch_post(topic: str) -> dict:
    notes = text_of(await delegate(skill="research", message=topic))
    draft, image = await gather(
        delegate(skill="writing", message=notes),
        step(render_cover_image, topic),
    )
    decision = await approval("publish", prompt="Publish this post?",
                              timeout=86400)
    if decision.approved:
        await step(publish, text_of(draft), image)
    return {"published": decision.approved, "by": decision.by}`;

const GUARANTEES: [string, string, string][] = [
  ["Crash, deploy, restart", "Resumes at the last recorded call", "replay + event log"],
  ["Two workers, one run", "Stale owner can't write", "SKIP LOCKED + fence token"],
  ["Agent called twice", "Agent returns the existing task", "messageId = run:call"],
  ["Approval in 3 days", "Holds no worker while waiting", "buffered signals + timers"],
  ["Flaky model API", "Backoff with jitter, every attempt kept", "RetryPolicy"],
  ["Parallel branches", "Any finish order replays correctly", "call ids, not positions"],
  ["Code changed mid-run", "Run blocks, history kept, retry after fix", "status: blocked"],
  ["Run canceled", "Reaches steps, agent tasks and children", "cascade"],
];

const COMPARE: [string, string, string, string][] = [
  ["Conclave", "Postgres", "approval() + console inbox", "Python"],
  ["Temporal", "Temporal cluster + its database", "signals, updates", "Go, Java, TypeScript, Python, .NET"],
  ["DBOS", "Postgres", "send / recv", "Python, TypeScript, Go"],
  ["Restate", "Restate server", "awakeables", "TypeScript, Java, Kotlin, Python, Go, Rust"],
  ["LangGraph", "a checkpointer database", "interrupt()", "Python, JavaScript"],
];

const ARCH = `services · CLI · console ──HTTP + API keys──▶ conclave server ×N (stateless)
                                                   │
        ┌──────────────────────── Postgres ────────┴───────────────────────┐
        │  workflows · events · signals · waits · a2a_calls · keys         │
        └────────┬──────────────────────┬──────────────────────┬───────────┘
                 │ claim: SKIP LOCKED, lease, fence token        │
             worker 1               worker 2               worker N
                 └──────── A2A: REST · JSON-RPC · gRPC ────────┘
                        researcher · writer · reviewer · …`;

export default function Home() {
  const bench = loadBench();
  const best = Math.max(...bench.filter((r) => r.engine.startsWith("Conclave")).map((r) => r.steady));
  return (
    <main>
      <section className="hero">
        <HeroThreads />
        <div className="wrap hero-inner">
          <h1>Durable agent workflows on&nbsp;Postgres</h1>
          <p className="lede">Plain async Python. Crash it, redeploy it, or wait a week for sign-off: the run resumes at the last recorded step and no agent does the work twice.</p>
          <div className="row hero-cta">
            <Link className="btn primary" href="/docs">Quickstart</Link>
            <Link className="btn ghost" href="/console">Open the console</Link>
            <a className="btn ghost" href="https://github.com/Rakshit-gen/conclave">GitHub</a>
          </div>
          <CopyLine text={INSTALL} />
          <dl className="facts">
            <div><dt>{Math.round(best).toLocaleString("en-US")}</dt><dd>steps/s, one laptop Postgres (<Link href="/benchmarks">method</Link>)</dd></div>
            <div><dt>0</dt><dd>duplicate steps with workers SIGKILLed every 100ms</dd></div>
            <div><dt>1</dt><dd>dependency: the Postgres you already run</dd></div>
            <div><dt>3</dt><dd>A2A bindings: REST, JSON-RPC, gRPC</dd></div>
          </dl>
          <p className="hero-hint mono">click to crash the workers. the log keeps every tick.</p>
        </div>
      </section>

      <section className="band">
        <div className="wrap">
          <div className="band-head">
            <h2>A stalled worker, a stale write and a three-day approval</h2>
            <p className="muted">Twenty seconds of one run. Click a chapter to jump to it.</p>
          </div>
          <RunReel />
        </div>
      </section>

      <section className="band">
        <div className="wrap split">
          <div>
            <h2>Write a normal async function</h2>
            <pre className="code">{EXAMPLE}</pre>
          </div>
          <div>
            <h2>Now crash it yourself</h2>
            <DurableDemo />
          </div>
        </div>
      </section>

      <section className="band">
        <div className="wrap">
          <div className="band-head">
            <h2>Durable calls</h2>
            <p className="muted">Each call is recorded once and read back on replay. Below each example are the rows it leaves in the events table.</p>
          </div>
          <FeatureTabs />
        </div>
      </section>

      <section className="band">
        <div className="wrap">
          <h2>What breaks, and what happens</h2>
          <div className="gtable">
            {GUARANTEES.map(([when, then, how]) => (
              <div key={when} className="grow">
                <span className="g-when">{when}</span>
                <span className="g-then">{then}</span>
                <code className="g-how">{how}</code>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="band">
        <div className="wrap split">
          <div>
            <h2>Engine overhead vs DBOS</h2>
            <p className="muted small">Same M4, same Postgres 14, no-op steps, median of 3. Every run completed all workflows.</p>
            <BenchBars rows={bench} />
            <p className="small"><Link href="/benchmarks">Full table, method and caveats →</Link></p>
          </div>
          <div>
            <h2>Architecture</h2>
            <pre className="arch">{ARCH}</pre>
            <div className="chips mono small">
              <span>/v1 HTTP API</span><span>SSE per run</span><span>Prometheus /metrics</span><span>CLI</span><span>namespaces + roles</span><span>Docker · Render</span>
            </div>
          </div>
        </div>
      </section>

      <section className="band">
        <div className="wrap">
          <h2>Compared</h2>
          <div className="table-scroll">
            <table className="compare">
              <thead><tr><th /><th>You run</th><th>Waiting on a person</th><th>SDKs</th></tr></thead>
              <tbody>{COMPARE.map(([name, ...cells]) => (
                <tr key={name} className={name === "Conclave" ? "us" : undefined}><td>{name}</td>{cells.map((c, i) => <td key={i}>{c}</td>)}</tr>
              ))}</tbody>
            </table>
          </div>
          <p className="small muted">Conclave also ships an A2A client and server, agent registry and operator console. It&apos;s young: Python only, API-key login, one Postgres primary as the ceiling.</p>
        </div>
      </section>

      <section className="band end-cta">
        <div className="wrap">
          <h2>Running in two minutes</h2>
          <InstallTabs />
          <div className="row"><Link className="btn primary" href="/docs">Read the quickstart</Link><Link className="btn ghost" href="/docs/how-it-works">How it works</Link></div>
        </div>
      </section>
    </main>
  );
}
