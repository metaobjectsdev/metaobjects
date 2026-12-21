// The command line. `runs` prints the same `Run` JSON the server sends, for a script to
// read; `notice <run-id>` prints the finished-run text; `record` appends an event from
// TypeScript, through the same check the reader applies.
//
//   bun src/cli.ts runs
//   bun src/cli.ts notice <run-id>
//   bun src/cli.ts record <run-id> <job> started|finished [exit-code]
import { join } from "node:path";
import { RunEventKindEnum } from "./generated/RunEvent.js";
import { finishedNotice } from "./notice.js";
import { appendEvent, foldRuns, readEvents } from "./store.js";

const root = process.cwd();
const log = join(root, "data", "events.jsonl");
const [command, ...args] = process.argv.slice(2);

if (command === "runs") {
  console.log(JSON.stringify(foldRuns(readEvents(log)), null, 2));
} else if (command === "notice") {
  const run = foldRuns(readEvents(log)).find((r) => r.id === args[0]);
  if (run === undefined) throw new Error(`no run ${args[0]}`);
  console.log(finishedNotice(run, root));
} else if (command === "record") {
  const [runId = "", job = "", kind, exitCode] = args;
  appendEvent(log, {
    runId,
    job,
    kind: RunEventKindEnum.parse(kind),
    at: new Date().toISOString(),
    ...(exitCode === undefined ? {} : { exitCode: Number(exitCode) }),
  });
} else {
  console.error("usage: cli.ts runs | notice <run-id> | record <run-id> <job> started|finished [exit-code]");
  process.exitCode = 2;
}
