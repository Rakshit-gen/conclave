"""Draw bench/chart.svg from bench/results.jsonl.

    python bench/chart.py

Bars are the median of the runs for each engine and workload; the small
marks on each bar are the individual runs. No dependencies.
"""

import json
import statistics
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).parent
ENGINES = [("conclave", "Conclave"), ("dbos", "DBOS")]

W, LEFT, BAR_W, BAR_H = 860, 24, 560, 22
SCALE = 12000  # steps/s at the end of the bar track


def groups(path):
    g = defaultdict(list)
    for line in path.read_text().splitlines():
        r = json.loads(line)
        if r["completed"] != r["workflows"]:
            raise SystemExit(f"incomplete run in results: {r}")
        if r.get("step_ms", 0):
            continue  # the chart is the no-op grid; timed steps are in the README table
        key = (r["workflows"], r["steps_per_workflow"], r["concurrency"])
        g[key, r["engine"]].append(r)
    return g


def svg(g):
    workloads = sorted({k for k, _ in g}, key=lambda k: (k[1], k[2]))
    out, y = [], 96
    for runs, steps, conc in workloads:
        out.append(
            f'<text x="{LEFT}" y="{y}" class="lbl">{runs:,} runs × {steps} steps'
            f'<tspan class="dim">  ·  4 workers × {conc} in flight</tspan></text>'
        )
        y += 12
        base = statistics.median(r["steady_steps_per_s"] for r in g[(runs, steps, conc), "dbos"])
        for eng, name in ENGINES:
            rs = g[(runs, steps, conc), eng]
            med = statistics.median(r["steady_steps_per_s"] for r in rs)
            p99 = statistics.median(r["completion_p99_s"] for r in rs)
            x0 = LEFT + 84
            w = BAR_W * med / SCALE
            out.append(f'<text x="{LEFT}" y="{y + 16}" class="eng">{name}</text>')
            out.append(f'<rect x="{x0}" y="{y}" width="{BAR_W}" height="{BAR_H}" class="track"/>')
            out.append(f'<rect x="{x0}" y="{y}" width="{w:.1f}" height="{BAR_H}" class="{eng}"/>')
            for r in rs:
                rx = x0 + BAR_W * r["steady_steps_per_s"] / SCALE
                out.append(
                    f'<rect x="{rx - 1:.1f}" y="{y - 3}" width="2" '
                    f'height="{BAR_H + 6}" class="run"/>'
                )
            lx = x0 + BAR_W * max(r["steady_steps_per_s"] for r in rs) / SCALE + 10
            ratio = f'<tspan class="dim">  {med / base:.1f}×</tspan>' if eng != "dbos" else ""
            out.append(f'<text x="{lx:.1f}" y="{y + 16}" class="num">{med:,.0f}{ratio}</text>')
            out.append(f'<text x="{W - LEFT}" y="{y + 16}" class="num end">{p99:.1f}s</text>')
            y += BAR_H + 8
        y += 26
    head = (
        f'<text x="{LEFT}" y="34" class="title">Steady steps per second</text>'
        f'<text x="{LEFT}" y="54" class="dim">higher is better</text>'
        f'<text x="{W - LEFT}" y="34" class="title end">p99 run time</text>'
        f'<text x="{W - LEFT}" y="54" class="dim end">lower is better</text>'
    )
    foot = (
        f'<text x="{LEFT}" y="{y - 4}" class="dim">Bar: median of 3 runs. '
        "Tick: one run. Same Postgres 14 on an Apple M4, no-op steps. "
        "Data: bench/results.jsonl</text>"
    )
    h = y + 12
    style = """
  <style>
    text { font: 13px -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; fill: #1f2328; }
    .title { font-weight: 600; font-size: 15px; }
    .lbl { font-weight: 600; }
    .dim { fill: #59636e; font-weight: 400; }
    .eng { fill: #59636e; }
    .num { font: 600 13px ui-monospace, SFMono-Regular, Menlo, monospace; fill: #1f2328; }
    .end { text-anchor: end; }
    .bg { fill: #ffffff; }
    .track { fill: #f0f1f3; }
    .conclave { fill: #a6864f; }
    .dbos { fill: #9aa3ad; }
    .run { fill: #1f2328; opacity: .55; }
    @media (prefers-color-scheme: dark) {
      text, .num { fill: #e6edf3; }
      .dim, .eng { fill: #9198a1; }
      .bg { fill: #0d1117; }
      .track { fill: #161b22; }
      .conclave { fill: #c4a77d; }
      .dbos { fill: #656d76; }
      .run { fill: #e6edf3; }
    }
  </style>"""
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {h}" width="{W}" height="{h}" '
        f'role="img" aria-label="Conclave versus DBOS steady steps per second on three workloads">'
        f'{style}\n<rect width="{W}" height="{h}" rx="8" class="bg"/>\n'
        + head
        + "\n"
        + "\n".join(out)
        + "\n"
        + foot
        + "\n</svg>\n"
    )


if __name__ == "__main__":
    g = groups(HERE / "results.jsonl")
    top = max(r["steady_steps_per_s"] for rs in g.values() for r in rs)
    assert top <= SCALE, f"raise SCALE above {top:.0f} so the bars fit"
    (HERE / "chart.svg").write_text(svg(g))
    print("wrote", HERE / "chart.svg")
