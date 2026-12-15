"use client";
import { useState } from "react";

const SETUPS: [string, string][] = [
  ["Server and CLI", `curl -fsSL https://raw.githubusercontent.com/Rakshit-gen/conclave/main/install.sh | sh
conclave keys create --name me --role owner   # prints ck_..., shown once
conclave server & conclave worker examples.quickstart:engine &`],
  ["Console", `curl -fsSL https://raw.githubusercontent.com/Rakshit-gen/conclave/main/install.sh | sh -s web
CONCLAVE_API_URL=http://localhost:8233 conclave-web   # open localhost:3000/console`],
  ["Postgres", `createdb conclave
export CONCLAVE_DATABASE_URL=postgresql://localhost/conclave
conclave server   # tables are created on first start`],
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
