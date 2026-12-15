import { readFileSync } from "node:fs";
import path from "node:path";

// Read at build time from the repo's own bench output, so the site can't drift
// from bench/results.jsonl.
export type BenchRun = {
  engine: "conclave" | "dbos"; workflows: number; steps_per_workflow: number; workers: number; concurrency: number;
  completed: number; seconds: number; steps_per_s: number; steady_steps_per_s: number; enqueue_per_s: number;
  completion_p50_s: number; completion_p99_s: number; step_ms?: number;
};

export type BenchRow = {
  config: string; engine: string; runs: number; completedAll: boolean;
  steady: number; overall: number; p50: number; p99: number; enqueue: number; steadyRuns: number[];
};

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

export function loadBench(): BenchRow[] {
  const file = path.join(process.cwd(), "..", "bench", "results.jsonl");
  const runs = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as BenchRun);
  const groups = new Map<string, BenchRun[]>();
  for (const r of runs) {
    if (r.step_ms) continue; // timed-step runs are a separate comparison, in the README
    const key = `${r.workflows} runs × ${r.steps_per_workflow} steps, ${r.workers} workers × ${r.concurrency}|${r.engine}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.entries()].map(([key, rs]) => {
    const [config, engine] = key.split("|");
    return {
      config, engine: engine === "dbos" ? "DBOS 3.7.0" : "Conclave 0.2", runs: rs.length,
      completedAll: rs.every((r) => r.completed === r.workflows),
      steady: median(rs.map((r) => r.steady_steps_per_s)), overall: median(rs.map((r) => r.steps_per_s)),
      p50: median(rs.map((r) => r.completion_p50_s)), p99: median(rs.map((r) => r.completion_p99_s)),
      enqueue: median(rs.map((r) => r.enqueue_per_s)), steadyRuns: rs.map((r) => r.steady_steps_per_s),
    };
  });
}
