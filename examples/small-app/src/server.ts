// The server: reads the event log and sends the runs to the page as JSON. `Run` is the
// generated type, so the JSON this sends and the JSON the page reads are one declaration.
import { existsSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import type { Run } from "./generated/Run.js";
import { foldRuns, readEvents } from "./store.js";

const STATIC: Record<string, [file: string, type: string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/page.js": ["page.js", "text/javascript; charset=utf-8"],
};

export function runLogServer(root: string): Server {
  const log = join(root, "data", "events.jsonl");
  return createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    if (path === "/api/runs") {
      const runs: Run[] = foldRuns(readEvents(log));
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(runs));
      return;
    }
    const asset = STATIC[path];
    const file = asset === undefined ? undefined : join(root, "public", asset[0]);
    if (asset === undefined || file === undefined || !existsSync(file)) {
      res.writeHead(404, { "content-type": "text/plain" }).end("not found");
      return;
    }
    res.writeHead(200, { "content-type": asset[1] }).end(readFileSync(file));
  });
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 4310);
  runLogServer(process.cwd()).listen(port, () => console.log(`run log on http://localhost:${port}`));
}
