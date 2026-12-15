import Link from "next/link";
import { BenchBars } from "@/components/site/BenchBars";
import { CopyLine } from "@/components/site/CopyLine";
import { HeroRun } from "@/components/site/HeroRun";
import { FeatureTabs } from "@/components/site/FeatureTabs";
import { InstallTabs } from "@/components/site/InstallTabs";
import { RunReel } from "@/components/site/RunReel";
import { HeroThreads } from "@/components/site/HeroThreads";
import { loadBench } from "@/lib/bench";

const INSTALL = 'curl -fsSL https://raw.githubusercontent.com/Rakshit-gen/conclave/main/install.sh | sh';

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

const FIT: [string, string][] = [
  ["Calls that cost money or minutes.", "Model calls, tool calls and other agents. A crash or redeploy shouldn't pay for them twice."],
  ["Flows that wait on people.", "Sign-off before sending, publishing or refunding, for minutes or for days, with an inbox to answer from."],
  ["Teams that already run Postgres.", "No new cluster to operate, back up or page on. Runs are rows you can query."],
  ["Agents from different teams.", "Anything that speaks A2A over REST, JSON-RPC or gRPC can be delegated to and is deduplicated on retry."],
];

const NOT_YET: [string, string][] = [
  ["TypeScript, Go or Java workflows.", "The SDK is Python only. Other languages can start runs and answer approvals over HTTP."],
  ["Millions of steps per second.", "Each step is one Postgres transaction, so plan on thousands per second on one primary."],
  ["Runs with 100k+ steps.", "Replay reads a run's history from the top. Split long work into child workflows."],
  ["SSO for the console.", "Login is by API key. There are no user accounts yet."],
];

const COMPARE: [string, string, string, string][] = [
  ["Conclave", "Postgres", "approval() + console inbox", "Python"],
  ["Temporal", "Temporal cluster + its database", "signals, updates", "Go, Java, TypeScript, Python, .NET"],
  ["DBOS", "Postgres", "send / recv", "Python, TypeScript, Go"],
  ["Restate", "Restate server", "awakeables", "TypeScript, Java, Kotlin, Python, Go, Rust"],
  ["LangGraph", "a checkpointer database", "interrupt()", "Python, JavaScript"],
];

export default function Home() {
  const bench = loadBench();
  const best = Math.max(...bench.filter((r) => r.engine.startsWith("Conclave")).map((r) => r.steady));
  return (
    <main>
      <section className="hero">
        <HeroThreads />
        <div className="wrap hero-inner hero-grid">
          <div>
          <h1>Durable agent workflows on&nbsp;Postgres</h1>
          <p className="lede">Plain async Python. Crash it, redeploy it, or wait a week for sign-off: the run resumes at the last recorded step and no agent does the work twice.</p>
          <div className="row hero-cta">
            <Link className="btn primary" href="/docs">Quickstart</Link>
            <Link className="btn ghost" href="/console">Open the console</Link>
            <a className="btn ghost" href="https://github.com/Rakshit-gen/conclave">GitHub</a>
          </div>
          </div>
          <HeroRun />
          <div className="hero-install"><CopyLine text={INSTALL} /></div>
          <dl className="facts">
            <div><dt>{Math.round(best).toLocaleString("en-US")}</dt><dd>steps/s, one laptop Postgres (<Link href="/benchmarks">method</Link>)</dd></div>
            <div><dt>0</dt><dd>duplicate steps with workers SIGKILLed every 100ms</dd></div>
            <div><dt>1</dt><dd>dependency: the Postgres you already run</dd></div>
            <div><dt>3</dt><dd>A2A bindings: REST, JSON-RPC, gRPC</dd></div>
          </dl>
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
          <div className="calls-explained">
            <h2>Every await is a checkpoint</h2>
            <p><code>delegate()</code> sends an A2A message whose id is the run and the call, <code>run-42:0</code>. Resend it after a crash and the agent hands back the task it already has.</p>
            <p><code>gather()</code> gives each branch its own call id, so branches can finish in any order and replay still lines up.</p>
            <p><code>approval()</code> writes a wait and lets go of the worker. The run costs nothing while a person thinks about it.</p>
            <p><code>step()</code> records what the function returned. On replay the function is not called; the recorded value comes back.</p>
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
        <div className="wrap bench-wrap">
          <div>
            <h2>Engine overhead vs DBOS</h2>
            <p className="muted small">Same M4, same Postgres 14, no-op steps, median of 3. Every run completed all workflows.</p>
            <BenchBars rows={bench} />
            <p className="small"><Link href="/benchmarks">Full table, method and caveats →</Link></p>
          </div>
        </div>
      </section>

      <section className="band">
        <div className="wrap">
          <div className="band-head">
            <h2>Is it a fit?</h2>
            <p className="muted">Where Conclave earns its keep today, and where it doesn&apos;t yet.</p>
          </div>
          <div className="fit">
            <div>
              <h3>Good fit</h3>
              <ul>
                {FIT.map(([a, b]) => <li key={a}><b>{a}</b> {b}</li>)}
              </ul>
            </div>
            <div>
              <h3>Not yet</h3>
              <ul className="not">
                {NOT_YET.map(([a, b]) => <li key={a}><b>{a}</b> {b}</li>)}
              </ul>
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
          <p className="small muted">Conclave also ships an A2A client and server, an agent registry and the operator console.</p>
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
