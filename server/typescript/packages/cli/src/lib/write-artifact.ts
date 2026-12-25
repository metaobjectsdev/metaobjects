import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { log } from "./log.js";

/**
 * Put a command's whole document in the file `out` names, or on stdout without one.
 *
 * The stdout write is awaited because the binary calls `process.exit` when the command
 * returns, and that drops what a pipe has not taken yet: a document larger than the pipe's
 * buffer arrived cut off, with exit code 0.
 */
export async function writeArtifact(command: string, text: string, cwd: string, out: string | undefined): Promise<void> {
  if (out === undefined) {
    await new Promise<void>((done, fail) => {
      process.stdout.write(text, (err) => (err ? fail(err) : done()));
    });
    return;
  }
  const outPath = resolve(cwd, out);
  await writeFile(outPath, text, "utf8");
  log.info(`meta ${command} — wrote ${outPath} (${Buffer.byteLength(text, "utf8")} bytes)`);
}
