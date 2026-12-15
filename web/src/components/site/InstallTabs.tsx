"use client";
import { useState } from "react";
import { INSTALL } from "@/lib/site";

const SETUPS: [string, string][] = [
  ["Try it", `${INSTALL}
conclave dev    # API, a worker and a demo workflow; then: conclave start greet`],
  ["Console", `${INSTALL} -s web
conclave-web    # localhost:3000/console, log in with the key conclave dev printed`],
  ["Postgres", `createdb conclave
export CONCLAVE_DATABASE_URL=postgresql://localhost/conclave
conclave server & conclave worker app.flows:engine &`],
  ["From source", `git clone https://github.com/Rakshit-gen/conclave && cd conclave
pip install -e ".[postgres,dev]" && pytest -q`],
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
