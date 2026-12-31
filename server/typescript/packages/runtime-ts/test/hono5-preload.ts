// Preload for the runs on Hono 5 (`hono5` is an npm alias in this package's devDependencies):
// every `import … from "hono"` in the run gets version 5. `src/` imports only types from Hono,
// so the app the tests build decides which version answers.
import { mock } from "bun:test";
import * as hono5 from "hono5";

// The working directory's own copy too: another package's tests can run with this preload.
for (const id of ["hono", Bun.resolveSync("hono", process.cwd())]) {
  mock.module(id, () => ({ ...hono5 }));
  const { Hono } = (await import(id)) as { Hono: unknown };
  if (Hono !== hono5.Hono) throw new Error(`hono5-preload: ${id} is still Hono 4`);
}
