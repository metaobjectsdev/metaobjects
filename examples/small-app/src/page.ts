// The browser page. It is a second program: it shares no memory with the server and reads
// what the server sends. It takes the generated `Run` as a type only, so a field the model
// renames stops this file compiling, and nothing from MetaObjects or Zod reaches the
// browser. Bundle it with `bun build src/page.ts --outdir public`.
import type { Run } from "./generated/Run.js";

async function loadRuns(): Promise<Run[]> {
  const response = await fetch("/api/runs");
  if (!response.ok) throw new Error(`GET /api/runs answered ${response.status}`);
  return (await response.json()) as Run[];
}

function row(run: Run): HTMLTableRowElement {
  const tr = document.createElement("tr");
  for (const text of [run.job, run.status, run.startedAt, run.finishedAt ?? "", run.exitCode ?? ""]) {
    tr.appendChild(document.createElement("td")).textContent = String(text);
  }
  tr.dataset.status = run.status;
  return tr;
}

loadRuns().then(
  (runs) => document.querySelector("#runs tbody")?.replaceChildren(...runs.map(row)),
  (error: unknown) => {
    const note = document.querySelector("#error");
    if (note !== null) note.textContent = String(error);
  },
);
