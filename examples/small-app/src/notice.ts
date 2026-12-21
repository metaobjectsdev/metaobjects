// The text a finished run is announced with. The words live in
// templates/notices/run-finished.mustache and the values in a declared payload, so
// `meta verify` fails when the template names a field the payload does not have.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Provider } from "@metaobjectsdev/render";
import type { Run } from "./generated/Run.js";
import { renderRunFinishedNotice } from "./generated/RunFinishedNotice.render.js";

const templates = (root: string): Provider => ({
  resolve: (ref) => {
    try {
      return readFileSync(join(root, "templates", `${ref}.mustache`), "utf8");
    } catch {
      return undefined;
    }
  },
});

export function finishedNotice(run: Run, root: string): string {
  const seconds = Math.round((Date.parse(run.finishedAt ?? run.startedAt) - Date.parse(run.startedAt)) / 1000);
  return renderRunFinishedNotice(
    { job: run.job, status: run.status, exitCode: run.exitCode ?? 0, seconds },
    templates(root),
  ).trimEnd();
}
