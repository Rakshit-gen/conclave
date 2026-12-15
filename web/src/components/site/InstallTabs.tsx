"use client";
import { useState } from "react";

const SETUPS: [string, string][] = [
  ["Postgres", `pip install "conclave[postgres] @ git+https://github.com/Rakshit-gen/conclave"
createdb conclave && export CONCLAVE_DATABASE_URL=postgresql://localhost/conclave
export CONCLAVE_API_KEY=$(conclave keys create --name me --role owner)
conclave server & conclave worker examples.quickstart:engine &
conclave start greet --input '"Ada"' && conclave approvals`],
  ["SQLite, no setup", `pip install "conclave @ git+https://github.com/Rakshit-gen/conclave"
export CONCLAVE_DATABASE_URL=conclave.db
export CONCLAVE_API_KEY=$(conclave keys create --name me --role owner)
conclave server & conclave worker examples.quickstart:engine &
conclave start greet --input '"Ada"' && conclave approvals`],
  ["From source", `git clone https://github.com/Rakshit-gen/conclave && cd conclave
pip install -e ".[postgres,dev]"
pytest -q   # SQLite by default; CONCLAVE_TEST_POSTGRES=... runs the Postgres half`],
];

export function InstallTabs() {
  const [i, setI] = useState(0);
  const [copied, setCopied] = useState(false);
  const text = SETUPS[i][1];
  return (
    <div className="itabs">
      <div className="itabs-head">
        <div role="tablist" aria-label="Install">
          {SETUPS.map(([name], j) => (
            <button key={name} role="tab" aria-selected={j === i} onClick={() => { setI(j); setCopied(false); }}>{name}</button>
          ))}
        </div>
        <button className="itabs-copy" onClick={() => navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>{copied ? "Copied" : "Copy"}</button>
      </div>
      <pre className="code" role="tabpanel">{text}</pre>
    </div>
  );
}
