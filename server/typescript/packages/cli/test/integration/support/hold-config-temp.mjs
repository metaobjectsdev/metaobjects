// Loaded with `node --import` into a `meta` process. With HOLD_DIR set, a command takes its turn:
// it starts loading the config only once the command before it has written its temporary copy,
// and no command goes on to read its copy until all HOLD_COUNT have written theirs. So every
// sweep but the first runs while another command's copy is waiting to be read.
import fs from "node:fs";
import fsp from "node:fs/promises";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";

const dir = process.env.HOLD_DIR;
if (dir !== undefined) {
  const count = Number(process.env.HOLD_COUNT);
  const pause = new Int32Array(new SharedArrayBuffer(4));
  const until = (ready) => {
    const deadline = Date.now() + 60_000;
    while (!ready()) {
      if (Date.now() > deadline) throw new Error("hold-config-temp: the other commands never came");
      Atomics.wait(pause, 0, 0, 20);
    }
  };
  const written = () => fs.readdirSync(dir).filter((f) => f.startsWith("written-")).length;

  // This command's place in the queue: the first free number.
  let turn = 0;
  for (;; turn++) {
    try { fs.writeFileSync(join(dir, `turn-${turn}`), "", { flag: "wx" }); break; } catch { /* taken */ }
  }
  until(() => written() >= turn);

  const writeFile = fsp.writeFile;
  fsp.writeFile = async (path, ...rest) => {
    await writeFile(path, ...rest);
    if (!String(path).includes(".metaobjects-config-proc-")) return;
    const mark = join(dir, `written-${turn}`);
    if (fs.existsSync(mark)) return;
    fs.writeFileSync(mark, "");
    until(() => written() >= count);
  };
  syncBuiltinESMExports();
}
