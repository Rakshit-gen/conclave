"use client";
import { useState } from "react";

// Each tab: what you write, and the rows it leaves in the events table.
const TABS: { name: string; blurb: string; code: string; rows: [string, string][] }[] = [
  {
    name: "Approvals",
    blurb: "Wait for a person for as long as it takes. The run holds no worker while it waits. Decide from the console inbox, the CLI or one HTTP call.",
    code: `decision = await approval(
    "refund", prompt=f"Refund {amount} to {customer}?",
    assignees=["finance"], timeout=timedelta(days=3),
)
if decision.timed_out:
    await step(escalate, order)
elif decision.approved:
    await step(refund, order, amount)`,
    rows: [["WAIT_STARTED", 'approval "refund", assignees finance'], ["SIGNAL_RECEIVED", "approved: true, by: priya"], ["STEP_COMPLETED", "refund"]],
  },
  {
    name: "Agents over A2A",
    blurb: "Call any A2A agent by URL, or by skill from the registry. The message id is derived from the run and call, so a resend after a crash gets the same task back.",
    code: `task = await delegate("https://agents.internal/researcher",
                      message=topic)
notes = text_of(task)

review = await delegate(skill="review", message=notes,
                        timeout=900)`,
    rows: [["STEP_COMPLETED", "delegate researcher, task 7f3c, message run-42:0"], ["STEP_COMPLETED", "delegate review, task 91aa, message run-42:1"]],
  },
  {
    name: "Fan-out",
    blurb: "Run branches at the same time. They can finish in any order and replay still lines up, because results are keyed by call id.",
    code: `summaries = await gather(*(
    delegate(skill="summarize", message=doc) for doc in docs
))
report = await step(merge, summaries)`,
    rows: [["STEP_COMPLETED", "call 0.2/0, finished first"], ["STEP_COMPLETED", "call 0.0/0"], ["STEP_COMPLETED", "call 0.1/0"], ["STEP_COMPLETED", "call 1, merge"]],
  },
  {
    name: "Retries",
    blurb: "Model APIs time out and rate limit. Steps retry with exponential backoff and jitter, and every failed attempt is kept for the timeline.",
    code: `policy = RetryPolicy(max_attempts=5, initial_interval=1.0,
                     backoff=2.0, max_interval=60.0,
                     non_retryable=(ValueError,))
summary = await step(call_model, prompt, retry=policy)`,
    rows: [["STEP_ATTEMPT_FAILED", "attempt 1, RateLimitError"], ["STEP_ATTEMPT_FAILED", "attempt 2, ReadTimeout"], ["STEP_COMPLETED", "attempt 3"]],
  },
  {
    name: "Timers and signals",
    blurb: "Sleep for a day or wait a week for an outside event. Timers are rows in Postgres, so they survive restarts and deploys.",
    code: `await sleep(timedelta(hours=24))

docs = await wait_for_signal("documents_uploaded",
                             timeout=timedelta(days=7))`,
    rows: [["WAIT_STARTED", "timer, due in 24 h"], ["WAIT_TIMED_OUT", "timer ran down"], ["WAIT_STARTED", 'signal "documents_uploaded"'], ["SIGNAL_RECEIVED", "{count: 3}"]],
  },
  {
    name: "Child runs",
    blurb: "Start another workflow and wait for its result. Canceling the parent reaches the child, and the console draws the tree.",
    code: `report = await child("research.deep", {"topic": topic},
                     id=f"deep-{slug(topic)}")`,
    rows: [["STEP_COMPLETED", "started child deep-durable-agents"], ["WAIT_STARTED", "child result"], ["SIGNAL_RECEIVED", "child completed"]],
  },
  {
    name: "Changing code",
    blurb: "Ship new code while runs are in flight. Old runs keep the path they recorded; a run that can't replay is blocked with its history intact, not failed.",
    code: `if await get_version("add-review", max_supported=2) >= 2:
    draft = text_of(await delegate(skill="review", message=draft))`,
    rows: [["STEP_COMPLETED", "__version__:add-review = 2"], ["STEP_COMPLETED", "delegate review"]],
  },
];

export function FeatureTabs() {
  const [i, setI] = useState(0);
  const tab = TABS[i];
  return (
    <div className="ftabs">
      <div className="ftabs-list" role="tablist" aria-label="Durable calls">
        {TABS.map((x, j) => (
          <button key={x.name} role="tab" id={`ft-${j}`} aria-selected={j === i} aria-controls="ft-panel" onClick={() => setI(j)}>{x.name}</button>
        ))}
      </div>
      <div className="ftabs-panel" role="tabpanel" id="ft-panel" aria-labelledby={`ft-${i}`} key={i}>
        <p className="ftabs-blurb">{tab.blurb}</p>
        <pre className="code">{tab.code}</pre>
        <table className="ftabs-rows mono">
          <tbody>{tab.rows.map(([type, note], k) => (
            <tr key={k} style={{ animationDelay: `${k * 90}ms` }}><td>{type}</td><td className="muted">{note}</td></tr>
          ))}</tbody>
        </table>
      </div>
    </div>
  );
}
