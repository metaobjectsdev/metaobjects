// A machine with the hash manifest and no snapshot body, offered a rebuilt merge base.

import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { decideAndWrite, lacksMergeBase, previewWriteStatus } from "../../src/overwrite-policy.js";
import { makeScratchDir, removeTree } from "../../src/scratch-dir.js";

const V1 = "a\nb\nc\nd\n";
const EDITED = "a\nmine\nb\nc\nd\n";
const V2 = "a\nb\nc\nd\ne\n";

let tmp: string;
let state: string;
let path: string;
const opts = (rebuiltBase?: string) => ({
  genStateDir: state,
  outputRelPath: "f.txt",
  ...(rebuiltBase !== undefined && { rebuiltBase }),
});

beforeEach(() => {
  tmp = makeScratchDir("codegen-rebuilt-");
  state = makeScratchDir("codegen-state-");
  path = join(tmp, "f.txt");
  decideAndWrite(path, V1, opts());
  unlinkSync(join(state, "f.txt"));
  writeFileSync(path, EDITED);
});
afterEach(() => {
  removeTree(tmp);
  removeTree(state);
});

describe("a rebuilt merge base", () => {
  test("merges when it hashes to the recorded hash", () => {
    expect(lacksMergeBase(path, V2, opts())).toBe(true);
    expect(previewWriteStatus(path, V2, opts(V1))).toBe("overwrite");
    expect(decideAndWrite(path, V2, opts(V1)).status).toBe("merged");
    expect(readFileSync(path, "utf8")).toBe("a\nmine\nb\nc\nd\ne\n");
  });

  test("is ignored when it does not, and the file is refused as without one", () => {
    const without = decideAndWrite(path, V2, opts());
    expect(without.status).toBe("refused");
    expect(decideAndWrite(path, V2, opts("a\nb\n"))).toEqual(without);
    expect(readFileSync(path, "utf8")).toBe(EDITED);
  });

  test("is never asked for when the file has no record", () => {
    const other = join(tmp, "g.txt");
    writeFileSync(other, "mine\n");
    expect(lacksMergeBase(other, V2, { genStateDir: state, outputRelPath: "g.txt" })).toBe(false);
  });

  test("never overrides handEdits: overwrite", () => {
    decideAndWrite(path, V2, { ...opts(V1), handEdits: "overwrite" });
    expect(readFileSync(path, "utf8")).toBe(V2);
  });
});
